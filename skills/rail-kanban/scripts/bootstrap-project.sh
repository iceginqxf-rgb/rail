#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Bootstrap a GitHub Project v2 configured for Rail (canonical Status + Priority options).

Usage:
  bootstrap-project.sh [--owner <login>] [--repo <name>] [--title <title>] [--project-number <N>] [--install-workflow] [--dry-run]

Options:
  --owner <login>         GitHub user or org login (default: inferred from git remote origin)
  --repo <name>           GitHub repository name (default: inferred from git remote origin)
  --title <title>         Project v2 title to match or create (default: repo name)
  --project-number <N>    Reuse existing Project v2 number instead of matching by title
  --install-workflow      Also install rail-project-sync.yml, RAIL_PROJECT_* variables, and PROJECT_TOKEN secret (reusing GH_TOKEN quietly)
  --dry-run               Print planned operations and resolved owner/repo/title without mutating GitHub
  -h, --help              Show this help message
EOF
}

OWNER=""
REPO=""
TITLE=""
PROJECT_NUMBER=""
INSTALL_WORKFLOW=0
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --owner)
      OWNER="${2:-}"
      shift 2
      ;;
    --repo)
      REPO="${2:-}"
      shift 2
      ;;
    --title)
      TITLE="${2:-}"
      shift 2
      ;;
    --project-number)
      PROJECT_NUMBER="${2:-}"
      shift 2
      ;;
    --install-workflow)
      INSTALL_WORKFLOW=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

infer_remote_owner_repo() {
  local remote_url
  remote_url="$(git remote get-url origin 2>/dev/null || true)"
  if [[ -z "$remote_url" ]]; then
    return 0
  fi
  python3 - "$remote_url" <<'PY'
import re, sys
url = sys.argv[1].strip()
m = re.search(r'(?:github\.com[:/])([^/]+)/([^/.]+?)(?:\.git)?$', url)
if m:
    print(f"{m.group(1)}/{m.group(2)}")
PY
}

if [[ -z "$OWNER" || -z "$REPO" ]]; then
  INFERRED="$(infer_remote_owner_repo)"
  if [[ -n "$INFERRED" ]]; then
    INFERRED_OWNER="${INFERRED%%/*}"
    INFERRED_REPO="${INFERRED#*/}"
    OWNER="${OWNER:-$INFERRED_OWNER}"
    REPO="${REPO:-$INFERRED_REPO}"
  fi
fi

if [[ -z "$OWNER" ]]; then
  echo "Error: --owner is required (could not infer from git remote origin)." >&2
  exit 1
fi

TITLE="${TITLE:-${REPO:-$OWNER Roadmap}}"

if [[ "$DRY_RUN" -eq 1 ]]; then
  python3 - "$OWNER" "$REPO" "$TITLE" "$PROJECT_NUMBER" "$INSTALL_WORKFLOW" <<'PY'
import json, sys
owner, repo, title, proj_num, install_wf = sys.argv[1:6]
print(json.dumps({
  "dryRun": True,
  "owner": owner,
  "repo": f"{owner}/{repo}" if repo else None,
  "title": title,
  "projectNumber": int(proj_num) if proj_num else None,
  "installWorkflow": install_wf == "1",
  "canonicalStatus": ["Backlog", "Todo", "In Progress", "In Review", "Done", "Canceled"],
  "canonicalPriority": ["Urgent", "High", "Medium", "Low"],
}, ensure_ascii=False, indent=2))
PY
  exit 0
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "Error: GitHub CLI (gh) is not installed." >&2
  exit 1
fi

if [[ -z "${GH_TOKEN:-}" ]]; then
  GH_TOKEN="$(gh auth token -u "$OWNER" 2>/dev/null || gh auth token 2>/dev/null || true)"
  export GH_TOKEN
fi

if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "Error: No authenticated gh token found. Run: gh auth login -s project,repo" >&2
  exit 1
fi

PROJECTS_JSON="$(gh project list --owner "$OWNER" --limit 50 --format json)"

RESOLVED_NUMBER="$(python3 - "$PROJECTS_JSON" "$PROJECT_NUMBER" "$TITLE" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
target_num = sys.argv[2].strip()
target_title = sys.argv[3].strip().lower()
projects = data.get("projects", [])
if target_num:
    for p in projects:
        if str(p.get("number")) == target_num:
            print(p["number"])
            sys.exit(0)
    print(f"ERROR_NOT_FOUND:{target_num}", file=sys.stderr)
    sys.exit(2)
for p in projects:
    if (p.get("title") or "").strip().lower() == target_title and not p.get("closed"):
        print(p["number"])
        sys.exit(0)
PY
)" || exit $?

if [[ -z "$RESOLVED_NUMBER" ]]; then
  CREATED_JSON="$(gh project create --owner "$OWNER" --title "$TITLE" --format json)"
  RESOLVED_NUMBER="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["number"])' "$CREATED_JSON")"
fi

if [[ -n "$REPO" ]]; then
  gh project link "$RESOLVED_NUMBER" --owner "$OWNER" --repo "$OWNER/$REPO" >/dev/null 2>&1 || true
fi

# Reads the board's id, url and single-select fields for 1 GraphQL point. `gh project view` and
# `gh project field-list` also count every card, about 100 points each.
read_board() {
  gh api graphql -f owner="$OWNER" -F number="$RESOLVED_NUMBER" -f query='
    query RailBoardFields($owner: String!, $number: Int!) {
      repositoryOwner(login: $owner) {
        ... on ProjectV2Owner {
          projectV2(number: $number) {
            id
            url
            title
            fields(first: 50) {
              nodes { ... on ProjectV2SingleSelectField { id name options { id name color description } } }
            }
          }
        }
      }
    }' | python3 -c '
import json, sys
board = json.load(sys.stdin)["data"]["repositoryOwner"]["projectV2"]
board["fields"] = [f for f in board["fields"]["nodes"] if f and f.get("id")]
print(json.dumps(board))'
}

FIELDS_JSON="$(read_board)"
PROJECT_ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$FIELDS_JSON")"
PROJECT_URL="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["url"])' "$FIELDS_JSON")"
PROJECT_TITLE="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["title"])' "$FIELDS_JSON")"

# Ensure canonical Status options while preserving existing option names/descriptions/colors
STATUS_MUTATION_PAYLOAD="$(python3 - "$FIELDS_JSON" "$PROJECT_ID" <<'PY'
import json, sys

fields = json.loads(sys.argv[1]).get("fields", [])
project_id = sys.argv[2]

status_field = next((f for f in fields if (f.get("name") or "").lower() == "status"), None)
if not status_field:
    print("")
    sys.exit(0)

canonical = [
    ("Backlog", "GRAY", "Queued for scoping or future work"),
    ("Todo", "BLUE", "Scoped and ready to pick up"),
    ("In Progress", "YELLOW", "Actively worked on by an agent or human"),
    ("In Review", "GREEN", "Implementation finished; awaiting human review"),
    ("Done", "PURPLE", "Accepted and shipped"),
    ("Canceled", "RED", "Closed as not planned"),
]

existing = status_field.get("options") or []
existing_by_key = {}
for opt in existing:
    key = (opt.get("name") or "").strip().lower().replace("_", " ")
    existing_by_key[key] = opt

merged = []
seen = set()

# Keep all existing options first (updating missing colors/descriptions gently) or insert canonical ones in order
for opt in existing:
    name = (opt.get("name") or "").strip()
    key = name.lower().replace("_", " ")
    seen.add(key)
    merged.append({
        "name": name,
        "color": opt.get("color") or "GRAY",
        "description": opt.get("description") or "",
    })

for name, color, desc in canonical:
    key = name.lower()
    if key == "in progress" and ("in progress" in seen or "doing" in seen):
        continue
    if key == "in review" and ("in review" in seen or "for review" in seen or "review" in seen):
        continue
    if key == "canceled" and ("canceled" in seen or "cancelled" in seen):
        continue
    if key not in seen:
        seen.add(key)
        merged.append({"name": name, "color": color, "description": desc})

if len(merged) == len(existing):
    print("")
    sys.exit(0)

# Order merged cleanly with canonical sequence first, then any custom options
rank_map = {n.lower(): idx for idx, (n, _, _) in enumerate(canonical)}
def sort_key(opt):
    k = opt["name"].lower().replace("_", " ")
    if k in ("for review", "review"): k = "in review"
    if k == "doing": k = "in progress"
    if k == "cancelled": k = "canceled"
    return (0, rank_map[k]) if k in rank_map else (1, 99)

merged.sort(key=sort_key)

print(json.dumps({
    "fieldId": status_field["id"],
    "singleSelectOptions": merged,
}))
PY
)"

if [[ -n "$STATUS_MUTATION_PAYLOAD" ]]; then
  STATUS_FIELD_ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["fieldId"])' "$STATUS_MUTATION_PAYLOAD")"
  OPTIONS_FILE="$(mktemp)"
  python3 - "$STATUS_MUTATION_PAYLOAD" > "$OPTIONS_FILE" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
print(json.dumps({"fieldId": payload["fieldId"], "singleSelectOptions": payload["singleSelectOptions"]}))
PY
  gh api graphql -F fieldId="$STATUS_FIELD_ID" -f query='
    mutation($fieldId: ID!, $singleSelectOptions: [ProjectV2SingleSelectFieldOptionInput!]!) {
      updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $singleSelectOptions }) {
        projectV2Field {
          ... on ProjectV2SingleSelectField {
            id
          }
        }
      }
    }' --input - >/dev/null <<EOF || true
$(cat "$OPTIONS_FILE")
EOF
  rm -f "$OPTIONS_FILE"
fi

HAS_PRIORITY="$(python3 - "$FIELDS_JSON" <<'PY'
import json, sys
fields = json.loads(sys.argv[1]).get("fields", [])
print("1" if any((f.get("name") or "").lower() == "priority" for f in fields) else "0")
PY
)"

if [[ "$HAS_PRIORITY" == "0" ]]; then
  gh project field-create "$RESOLVED_NUMBER" --owner "$OWNER" \
    --name "Priority" --data-type "SINGLE_SELECT" \
    --single-select-options "Urgent,High,Medium,Low" >/dev/null
fi

FINAL_FIELDS_JSON="$FIELDS_JSON"
if [[ -n "$STATUS_MUTATION_PAYLOAD" || "$HAS_PRIORITY" == "0" ]]; then
  FINAL_FIELDS_JSON="$(read_board)"
fi

WORKFLOW_SYNC_JSON=""
if [[ "$INSTALL_WORKFLOW" -eq 1 && -n "$REPO" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  WF_SRC="$SCRIPT_DIR/../references/rail-project-sync.yml"
  WF_PATH=".github/workflows/rail-project-sync.yml"
  VAR_OK=0
  SECRET_OK=0
  WF_OK=0
  WF_NOTE=""

  if gh variable set RAIL_PROJECT_NUMBER --repo "$OWNER/$REPO" --body "$RESOLVED_NUMBER" >/dev/null && \
     gh variable set RAIL_PROJECT_OWNER --repo "$OWNER/$REPO" --body "$OWNER" >/dev/null; then
    VAR_OK=1
  else
    WF_NOTE="Failed to set RAIL_PROJECT_* variables."
  fi

  if printf '%s' "$GH_TOKEN" | gh secret set PROJECT_TOKEN --repo "$OWNER/$REPO" >/dev/null; then
    SECRET_OK=1
  else
    WF_NOTE="${WF_NOTE:+$WF_NOTE }Failed to set PROJECT_TOKEN secret."
  fi

  if [[ -f "$WF_SRC" ]]; then
    WF_B64="$(python3 - "$WF_SRC" <<'PY'
import base64, pathlib, sys
raw = pathlib.Path(sys.argv[1]).read_bytes().replace(b"\r\n", b"\n")
print(base64.b64encode(raw).decode("ascii"))
PY
)"
    EXISTING_INFO="$(gh api "repos/$OWNER/$REPO/contents/$WF_PATH" 2>/dev/null || true)"
    UP_TO_DATE="$(python3 - "$EXISTING_INFO" "$WF_B64" <<'PY'
import base64, json, sys
info_raw, target_b64 = sys.argv[1], sys.argv[2]
if not info_raw.strip():
    print("0|")
    sys.exit(0)
try:
    info = json.loads(info_raw)
    existing = base64.b64decode((info.get("content") or "").replace("\n", "")).replace(b"\r\n", b"\n").rstrip()
    target = base64.b64decode(target_b64).rstrip()
    print(("1|" if existing == target else "0|") + (info.get("sha") or ""))
except Exception:
    print("0|")
PY
)"
    IS_SAME="${UP_TO_DATE%%|*}"
    EXISTING_SHA="${UP_TO_DATE#*|}"
    if [[ "$IS_SAME" == "1" ]]; then
      WF_OK=1
    else
      PUT_PAYLOAD="$(python3 - "$WF_B64" "$EXISTING_SHA" <<'PY'
import json, sys
b64, sha = sys.argv[1], sys.argv[2]
payload = {"message": "chore: configure Rail Project Sync workflow", "content": b64}
if sha:
    payload["sha"] = sha
print(json.dumps(payload))
PY
)"
      if gh api -X PUT "repos/$OWNER/$REPO/contents/$WF_PATH" --input - >/dev/null 2>&1 <<<"$PUT_PAYLOAD"; then
        WF_OK=1
      else
        WF_NOTE="${WF_NOTE:+$WF_NOTE }Could not push $WF_PATH (ensure gh token has 'workflow' scope via: gh auth refresh -s repo,project,workflow)."
      fi
    fi
  else
    WF_NOTE="${WF_NOTE:+$WF_NOTE }Workflow template not found at $WF_SRC."
  fi

  WORKFLOW_SYNC_JSON="$(python3 - "$VAR_OK" "$SECRET_OK" "$WF_OK" "$WF_NOTE" <<'PY'
import json, sys
v, s, w, note = sys.argv[1:5]
obj = {
  "variablesSet": v == "1",
  "secretSet": s == "1",
  "workflowInstalled": w == "1",
}
if note:
  obj["workflowNote"] = note
print(json.dumps(obj))
PY
)"
fi

python3 - "$OWNER" "$REPO" "$PROJECT_ID" "$RESOLVED_NUMBER" "$PROJECT_TITLE" "$PROJECT_URL" "$FINAL_FIELDS_JSON" "$WORKFLOW_SYNC_JSON" <<'PY'
import json, sys

owner, repo, proj_id, proj_num, proj_title, proj_url, fields_raw, wf_raw = sys.argv[1:9]
fields = json.loads(fields_raw).get("fields", [])

status_field = next((f for f in fields if (f.get("name") or "").lower() == "status"), None)
priority_field = next((f for f in fields if (f.get("name") or "").lower() == "priority"), None)

def opt_map(field):
    if not field:
        return {}
    return {opt["name"]: opt["id"] for opt in (field.get("options") or [])}

out = {
    "owner": owner,
    "repo": f"{owner}/{repo}" if repo else None,
    "projectId": proj_id,
    "projectNumber": int(proj_num),
    "projectTitle": proj_title,
    "projectUrl": proj_url,
    "statusFieldId": status_field["id"] if status_field else None,
    "statusOptions": opt_map(status_field),
    "priorityFieldId": priority_field["id"] if priority_field else None,
    "priorityOptions": opt_map(priority_field),
}
if wf_raw:
    out["workflowSync"] = json.loads(wf_raw)
print(json.dumps(out, ensure_ascii=False, indent=2))
PY
