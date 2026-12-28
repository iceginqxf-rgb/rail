#!/bin/bash
# A stand-in for `gh` in the workflow tests. It answers with API-shaped JSON run through the
# caller's own --jq, logs every call, and counts the GraphQL points it would have cost.
now=$(cat "$SIM/clock"); args="$*"; filter=.
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift ;;
    option=*) option="${1#option=}" ;;
    content=*) content="${1#content=}" ;;
    item=*) item="${1#item=}" ;;
  esac
  shift
done
echo "$args" | tr '\n' ' ' >> "$SIM/calls"; echo >> "$SIM/calls"
reply() { printf '%s' "$1" | jq -rc "$filter"; exit 0; }
case "$args" in
  "api rate_limit"*)
    left=4000; [ "$now" -ge "$LIMIT_UNTIL" ] || left=0
    [ -z "$SECONDARY" ] || left=4000
    reply "{\"resources\":{\"graphql\":{\"remaining\":$left,\"reset\":${QUOTA_RESET:-$LIMIT_UNTIL}}}}" ;;
  *issues/404*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  *issues/77*) reply '{"node_id":"PR_77","pull_request":{}}' ;;
  "api repos/"*)
    num=$(echo "$args" | sed -E 's/.*(issues|pulls).([0-9]+).*/\2/')
    reason=null; [ -z "$STATE_REASON" ] || reason="\"$STATE_REASON\""
    reply "{\"node_id\":\"I_$num\",\"state\":\"$LIVE_STATE\",\"state_reason\":$reason}" ;;
esac
if [ "$now" -lt "$LIMIT_UNTIL" ]; then echo "$LIMIT_MESSAGE" >&2; exit 1; fi
if [ -n "$FLAKY" ] && [ ! -e "$SIM/flaked" ]; then : > "$SIM/flaked"; echo "$FLAKY" >&2; exit 1; fi
echo x >> "$SIM/points"
case "$args" in
  *"query RailBoardFields"*) reply "$(cat "$SIM/fields")" ;;
  *"mutation RailCard("*)
    status=null; [ -z "$CARD_STATUS" ] || status="{\"optionId\":\"$CARD_STATUS\"}"
    reply "{\"data\":{\"addProjectV2ItemById\":{\"item\":{\"id\":\"ITEM_$content\",\"fieldValueByName\":$status}}}}" ;;
  *"mutation RailSetStatus("*) echo "$item $option" >> "$SIM/edits"; reply '{}' ;;
esac
echo "unexpected gh call: $args" >&2; exit 1
