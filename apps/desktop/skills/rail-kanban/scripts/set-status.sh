#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Move an issue on a Rail board: set its Status and/or Priority in one read and one write.

Usage:
  set-status.sh --owner <login> --project-number <N> --issue <url> [--status <name>] [--priority <name>]

Adds the issue to the board when it is not there yet. Costs 2 GraphQL points (3 when it has to
add the card), whatever the size of the board. Names match the board's options, ignoring case.
EOF
}

OWNER=""
PROJECT_NUMBER=""
ISSUE_URL=""
STATUS=""
PRIORITY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --owner|--project-number|--issue|--status|--priority)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "Error: $1 needs a value." >&2
        exit 1
      fi
      case "$1" in
        --owner) OWNER="$2" ;;
        --project-number) PROJECT_NUMBER="$2" ;;
        --issue) ISSUE_URL="$2" ;;
        --status) STATUS="$2" ;;
        --priority) PRIORITY="$2" ;;
      esac
      shift 2
      ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [[ -z "$OWNER" || -z "$PROJECT_NUMBER" || -z "$ISSUE_URL" || -z "$STATUS$PRIORITY" ]]; then
  usage >&2
  exit 1
fi

if [[ -z "${GH_TOKEN:-}" ]]; then
  GH_TOKEN="$(gh auth token -u "$OWNER" 2>/dev/null || gh auth token)"
  export GH_TOKEN
fi

BOARD="$(gh api graphql -f owner="$OWNER" -F number="$PROJECT_NUMBER" -f url="$ISSUE_URL" -f query='
  query RailCardLookup($owner: String!, $number: Int!, $url: URI!) {
    repositoryOwner(login: $owner) {
      ... on ProjectV2Owner {
        projectV2(number: $number) {
          id
          fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
        }
      }
    }
    resource(url: $url) {
      ... on Issue { id projectItems(first: 50) { nodes { id project { id } } } }
    }
  }')"

# Prints "<project id>|<issue id>|<card id, empty when not on the board>|<mutation body>".
PLAN="$(python3 - "$BOARD" "$STATUS" "$PRIORITY" <<'PY'
import json, sys

data = json.loads(sys.argv[1])["data"]
project = (data.get("repositoryOwner") or {}).get("projectV2")
issue = data.get("resource") or {}
if not project:
    sys.exit("Error: project not found.")
if not issue.get("id"):
    sys.exit("Error: the URL is not an issue.")

updates = []
for field_name, wanted in (("status", sys.argv[2]), ("priority", sys.argv[3])):
    if not wanted:
        continue
    field = next((f for f in project["fields"]["nodes"] if f and (f.get("name") or "").lower() == field_name), None)
    if not field:
        sys.exit(f"Error: the project has no {field_name.title()} field.")
    option = next((o for o in field["options"] if o["name"].strip().lower() == wanted.strip().lower()), None)
    if not option:
        names = ", ".join(o["name"] for o in field["options"])
        sys.exit(f"Error: no {field_name.title()} option named '{wanted}'. Available: {names}")
    updates.append(
        f'{field_name}: updateProjectV2ItemFieldValue(input: {{ projectId: $project, itemId: $item, '
        f'fieldId: {json.dumps(field["id"])}, value: {{ singleSelectOptionId: {json.dumps(option["id"])} }} }}) '
        '{ projectV2Item { id } }'
    )

card = next((i["id"] for i in issue["projectItems"]["nodes"] if i and i["project"]["id"] == project["id"]), "")
print("|".join([project["id"], issue["id"], card, " ".join(updates)]))
PY
)"

PROJECT_ID="${PLAN%%|*}"; PLAN="${PLAN#*|}"
ISSUE_ID="${PLAN%%|*}"; PLAN="${PLAN#*|}"
ITEM_ID="${PLAN%%|*}"; UPDATES="${PLAN#*|}"

if [[ -z "$ITEM_ID" ]]; then
  ITEM_ID="$(gh api graphql -f project="$PROJECT_ID" -f content="$ISSUE_ID" -f query='
    mutation RailCard($project: ID!, $content: ID!) {
      addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
    }' --jq '.data.addProjectV2ItemById.item.id')"
fi

gh api graphql -f project="$PROJECT_ID" -f item="$ITEM_ID" \
  -f query="mutation RailSetFields(\$project: ID!, \$item: ID!) { $UPDATES }" >/dev/null

echo "Updated ${ISSUE_URL}:${STATUS:+ Status=$STATUS}${PRIORITY:+ Priority=$PRIORITY}"
