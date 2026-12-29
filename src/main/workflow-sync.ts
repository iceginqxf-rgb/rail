import { spawn } from 'node:child_process'
import { UncertainGitHubWriteError, isUncertainWriteError } from '../shared/error-messages'
import { computeRateLimitBackoffUntil, isRateLimitMessage } from '../shared/sync-policy'
import type { ProjectWorkflowSyncStatus } from '../shared/types'
import { GH_EXEC_ENV } from './gh-auth'

export const RAIL_PROJECT_SYNC_WORKFLOW_PATH = '.github/workflows/rail-project-sync.yml'

export const RAIL_PROJECT_SYNC_WORKFLOW_YAML =
  [
    'name: Rail Project Sync',
    '',
    'on:',
    '  issues:',
    '    types: [opened, reopened, closed]',
    '  pull_request:',
    '    types: [opened, ready_for_review, closed]',
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
    '  sync-project-status:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 80',
    '    env:',
    '      GH_TOKEN: ${{ secrets.PROJECT_TOKEN }}',
    '      RAIL_PROJECT_NUMBER: ${{ vars.RAIL_PROJECT_NUMBER }}',
    '      RAIL_PROJECT_OWNER: ${{ vars.RAIL_PROJECT_OWNER || github.repository_owner }}',
    '    steps:',
    '      # Decides from the event alone, so a run with nothing to do never calls GitHub.',
    '      - name: Plan the update',
    '        id: plan',
    '        env:',
    '          EVENT: ${{ github.event_name }}',
    '          EVENT_ACTION: ${{ github.event.action }}',
    '          ISSUE_NUMBER: ${{ github.event.issue.number }}',
    '          ISSUE_STATE_REASON: ${{ github.event.issue.state_reason }}',
    '          PR_DRAFT: ${{ github.event.pull_request.draft }}',
    '          PR_MERGED: ${{ github.event.pull_request.merged }}',
    '          PR_BODY: ${{ github.event.pull_request.body }}',
    '        run: |',
    '          MOVE="" NUMS=""',
    '          if [ -z "$GH_TOKEN" ] || [ -z "$RAIL_PROJECT_NUMBER" ]; then',
    '            echo "Skipping Rail Project Sync: set repository variable RAIL_PROJECT_NUMBER and secret PROJECT_TOKEN (with repo + project scopes) to enable."',
    '          elif [ "$EVENT" = "issues" ]; then',
    '            NUMS="$ISSUE_NUMBER"',
    '            case "$EVENT_ACTION" in',
    '              opened) MOVE=opened ;;',
    '              reopened) MOVE=reopened ;;',
    '              closed) MOVE=done; [ "$ISSUE_STATE_REASON" != "not_planned" ] || MOVE=canceled ;;',
    '            esac',
    '          else',
    '            if [ "$EVENT_ACTION" = "closed" ]; then',
    '              [ "$PR_MERGED" != "true" ] || MOVE=done',
    '            elif [ "$PR_DRAFT" != "true" ]; then',
    '              MOVE=review',
    '            fi',
    '            NUMS=$(printf \'%s\\n\' "$PR_BODY" | grep -oiE \'(close[sd]?|fix(e[sd])?|resolve[sd]?|refs?):?\\s+#[0-9]+\' | grep -oE \'[0-9]+\' | sort -un | tr \'\\n\' \' \' || true)',
    '          fi',
    '',
    '          if [ -n "$MOVE" ] && [ -n "$NUMS" ]; then',
    '            {',
    '              echo "needed=true"',
    '              echo "move=$MOVE"',
    '              echo "issues=$NUMS"',
    '            } >> "$GITHUB_OUTPUT"',
    '          else',
    '            echo "Nothing to update for this event."',
    '            echo "needed=false" >> "$GITHUB_OUTPUT"',
    '          fi',
    '',
    '      - name: Prepare rate-limit handling',
    '        if: steps.plan.outputs.needed == \'true\'',
    '        env:',
    '          MAX_WAIT_MINUTES: ${{ vars.RAIL_SYNC_MAX_WAIT_MINUTES }}',
    '          REPO_PRIVATE: ${{ github.event.repository.private }}',
    '        run: |',
    '          # GraphQL quota resets hourly. Waiting is free on public repos and self-hosted runners;',
    '          # on GitHub-hosted runners a private repo pays per minute, so keep that wait short.',
    '          case "$MAX_WAIT_MINUTES" in',
    '            \'\'|*[!0-9]*)',
    '              MAX_WAIT_MINUTES=65',
    '              if [ "$REPO_PRIVATE" = "true" ] && [ "$RUNNER_ENVIRONMENT" != "self-hosted" ]; then',
    '                MAX_WAIT_MINUTES=15',
    '              fi ;;',
    '          esac',
    '          echo "RAIL_SYNC_DEADLINE=$(( $(date +%s) + MAX_WAIT_MINUTES * 60 ))" >> "$GITHUB_ENV"',
    '',
    '          cat > "$RUNNER_TEMP/rail-sync.sh" <<\'LIB\'',
    '          # Run a repeatable gh command: wait out rate limits, retry brief failures.',
    '          # Returns 2 when GitHub says the target does not exist, 1 when it gives up.',
    '          rail_gh() {',
    '            local tries=0 pause=60 out msg quota left reset now until',
    '            while :; do',
    '              if out=$(gh "$@" 2>"$RUNNER_TEMP/rail-sync.err"); then',
    '                if [ -n "$out" ]; then printf \'%s\\n\' "$out"; fi',
    '                return 0',
    '              fi',
    '              msg=$(tr \'\\r\\n\' \'  \' < "$RUNNER_TEMP/rail-sync.err")',
    '              echo "gh failed: $msg" >&2',
    '              if printf \'%s\' "$msg" | grep -qiE \'could not resolve to|not found\'; then return 2; fi',
    '',
    '              # gh can hide a rate limit behind "unknown owner type", so ask for the quota itself.',
    '              # This endpoint is free and keeps answering while GraphQL is limited.',
    '              quota=$(gh api rate_limit --jq \'.resources.graphql | "\\(.remaining) \\(.reset)"\' 2>/dev/null) || quota=""',
    '              left=${quota%% *}',
    '              reset=${quota##* }',
    '              now=$(date +%s)',
    '              until=0',
    '              if [ -n "$quota" ] && [ "$left" -eq 0 ] && [ "$reset" -gt "$now" ]; then',
    '                until=$((reset + 5 + RANDOM % 25))',
    '              elif printf \'%s\' "$msg" | grep -qiE \'rate limit|abuse detection|HTTP 429\'; then',
    '                if [ -n "$quota" ] && [ "$left" -lt 100 ] && [ "$reset" -gt "$now" ]; then',
    '                  until=$((reset + 5 + RANDOM % 25))',
    '                else',
    '                  until=$((now + pause))',
    '                  pause=$((pause * 2))',
    '                fi',
    '              fi',
    '',
    '              if [ "$until" -eq 0 ]; then',
    '                tries=$((tries + 1))',
    '                if [ "$tries" -ge 3 ]; then',
    '                  echo "::error title=Rail board not updated::GitHub call failed 3 times: $msg" >&2',
    '                  return 1',
    '                fi',
    '                sleep $((tries * 10))',
    '                continue',
    '              fi',
    '',
    '              local at',
    '              at=$(jq -rn --argjson t "$until" \'$t | strftime("%H:%M UTC")\')',
    '              if [ "$until" -gt "$RAIL_SYNC_DEADLINE" ]; then',
    '                echo "::error title=Rail board not updated::GitHub rate limit lasts until $at, longer than this job may wait. Re-run this job after that. (Repository variable RAIL_SYNC_MAX_WAIT_MINUTES changes the wait.)" >&2',
    '                return 1',
    '              fi',
    '              echo "::notice title=Rail Project Sync is waiting::GitHub rate limit reached. Retrying at $at." >&2',
    '              : > "$RUNNER_TEMP/rail-sync.waited"',
    '              sleep $((until - now))',
    '            done',
    '          }',
    '',
    '          # True once this job has waited: its event may be stale, so check before moving a card.',
    '          rail_waited() { [ -e "$RUNNER_TEMP/rail-sync.waited" ]; }',
    '',
    '          # Puts the issue on the board and prints "<card id> <current status option id>".',
    '          # A card already there is returned as it is, so this also reads its status.',
    '          rail_card() {',
    '            rail_gh api graphql -f project="$PROJECT_ID" -f content="$1" -f field="$STATUS_FIELD_NAME" -f query=\'',
    '              mutation RailCard($project: ID!, $content: ID!, $field: String!) {',
    '                addProjectV2ItemById(input: { projectId: $project, contentId: $content }) {',
    '                  item { id fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } }',
    '                }',
    '              }\' --jq \'.data.addProjectV2ItemById.item | "\\(.id) \\(.fieldValueByName.optionId // "")"\'',
    '          }',
    '',
    '          rail_set_status() {',
    '            rail_gh api graphql -f project="$PROJECT_ID" -f item="$1" -f field="$STATUS_FIELD_ID" -f option="$2" -f query=\'',
    '              mutation RailSetStatus($project: ID!, $item: ID!, $field: ID!, $option: String!) {',
    '                updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) {',
    '                  projectV2Item { id }',
    '                }',
    '              }\' > /dev/null',
    '          }',
    '          LIB',
    '',
    '      - name: Load Project v2 metadata',
    '        if: steps.plan.outputs.needed == \'true\'',
    '        id: project',
    '        run: |',
    '          . "$RUNNER_TEMP/rail-sync.sh"',
    '          # One query for the board\'s id and options. `gh project field-list` also counts every',
    '          # card and costs about 100 times as much.',
    '          PROJECT=$(rail_gh api graphql -f owner="$RAIL_PROJECT_OWNER" -F number="$RAIL_PROJECT_NUMBER" -f query=\'',
    '            query RailBoardFields($owner: String!, $number: Int!) {',
    '              repositoryOwner(login: $owner) {',
    '                ... on ProjectV2Owner {',
    '                  projectV2(number: $number) {',
    '                    id',
    '                    fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }',
    '                  }',
    '                }',
    '              }',
    '            }\' --jq \'.data.repositoryOwner.projectV2\') || {',
    '            echo "::error title=Rail board not updated::Could not read Project #$RAIL_PROJECT_NUMBER of $RAIL_PROJECT_OWNER."',
    '            exit 1',
    '          }',
    '          PROJECT_ID=$(printf \'%s\' "$PROJECT" | jq -r \'.id // empty\')',
    '          STATUS=$(printf \'%s\' "$PROJECT" | jq -c \'[.fields.nodes[]? | select((.name // "" | ascii_downcase) == "status")][0] // empty\')',
    '          if [ -z "$PROJECT_ID" ] || [ -z "$STATUS" ]; then',
    '            echo "::warning title=Rail board not updated::The Project has no Status field."',
    '            echo "ready=false" >> "$GITHUB_OUTPUT"',
    '            exit 0',
    '          fi',
    '',
    '          # Names are listed best first; the order of columns on the board does not matter.',
    '          find_opt() {',
    '            printf \'%s\' "$STATUS" | jq -r --argjson names "$1" \'',
    '              .options as $options',
    '              | [$names[] as $name | $options[] | select((.name | ascii_downcase) == $name) | .id][0] // empty\'',
    '          }',
    '',
    '          {',
    '            echo "ready=true"',
    '            echo "project_id=$PROJECT_ID"',
    '            echo "status_field_id=$(printf \'%s\' "$STATUS" | jq -r \'.id\')"',
    '            echo "status_field_name=$(printf \'%s\' "$STATUS" | jq -r \'.name\')"',
    '            echo "opt_todo=$(find_opt \'["backlog","todo","to do"]\')"',
    '            echo "opt_review=$(find_opt \'["in review","for review","review","in progress","doing"]\')"',
    '            echo "opt_done=$(find_opt \'["done","completed"]\')"',
    '            echo "opt_canceled=$(find_opt \'["canceled","cancelled","done","completed"]\')"',
    '          } >> "$GITHUB_OUTPUT"',
    '',
    '      - name: Update issue cards',
    '        if: steps.plan.outputs.needed == \'true\' && steps.project.outputs.ready == \'true\'',
    '        env:',
    '          MOVE: ${{ steps.plan.outputs.move }}',
    '          ISSUES: ${{ steps.plan.outputs.issues }}',
    '          EVENT_ISSUE_ID: ${{ github.event.issue.node_id }}',
    '          PR_NUMBER: ${{ github.event.pull_request.number }}',
    '          REPO: ${{ github.repository }}',
    '          PROJECT_ID: ${{ steps.project.outputs.project_id }}',
    '          STATUS_FIELD_ID: ${{ steps.project.outputs.status_field_id }}',
    '          STATUS_FIELD_NAME: ${{ steps.project.outputs.status_field_name }}',
    '          OPT_TODO: ${{ steps.project.outputs.opt_todo }}',
    '          OPT_REVIEW: ${{ steps.project.outputs.opt_review }}',
    '          OPT_DONE: ${{ steps.project.outputs.opt_done }}',
    '          OPT_CANCELED: ${{ steps.project.outputs.opt_canceled }}',
    '        run: |',
    '          . "$RUNNER_TEMP/rail-sync.sh"',
    '          case "$MOVE" in',
    '            opened|reopened) TARGET="$OPT_TODO" ;;',
    '            review) TARGET="$OPT_REVIEW" ;;',
    '            canceled) TARGET="$OPT_CANCELED" ;;',
    '            *) TARGET="$OPT_DONE" ;;',
    '          esac',
    '          if [ -z "$TARGET" ]; then',
    '            echo "::warning title=Rail board not updated::The Project has no Status option for \'$MOVE\'."',
    '            exit 0',
    '          fi',
    '',
    '          # A PR closed during the wait has its own run; do not move its issues back to review.',
    '          if [ "$MOVE" = "review" ] && rail_waited; then',
    '            if [ "$(rail_gh api "repos/$REPO/pulls/$PR_NUMBER" --jq \'.state\')" = "closed" ]; then',
    '              echo "::notice::PR #$PR_NUMBER closed while this job waited; keeping the newer status."',
    '              exit 0',
    '            fi',
    '          fi',
    '',
    '          keep() { echo "::notice::#$1 $2; keeping its status."; }',
    '',
    '          sync_issue() {',
    '            local num="$1" id="$EVENT_ISSUE_ID" code=0 card item current live',
    '            if [ -z "$id" ]; then',
    '              # REST has its own quota, so looking the issue up here costs no GraphQL points.',
    '              id=$(rail_gh api "repos/$REPO/issues/$num" --jq \'if .pull_request then "" else .node_id end\') || code=$?',
    '              if [ "$code" -eq 2 ]; then',
    '                echo "::warning::#$num was not found on GitHub; skipped."',
    '                return 0',
    '              fi',
    '              [ "$code" -eq 0 ] || return 1',
    '              [ -n "$id" ] || return 0',
    '            fi',
    '',
    '            card=$(rail_card "$id") || return 1',
    '            item=${card%% *}',
    '            current=${card#* }',
    '',
    '            # The event may be stale by now: another run may already have handled something newer.',
    '            if rail_waited; then',
    '              live=$(rail_gh api "repos/$REPO/issues/$num" --jq \'"\\(.state) \\(.state_reason // "")"\') || return 1',
    '              case "$MOVE:$live" in',
    '                opened:closed*|reopened:closed*|review:closed*) keep "$num" "was closed while this job waited"; return 0 ;;',
    '                done:open*|canceled:open*)',
    '                  # A merged PR may refer to an issue that was never closed; that one still moves.',
    '                  if [ -n "$EVENT_ISSUE_ID" ] || [ "$live" = "open reopened" ]; then',
    '                    keep "$num" "was reopened while this job waited"; return 0',
    '                  fi ;;',
    '              esac',
    '            fi',
    '',
    '            # Cards that already moved on stay put, for example when an agent sets a status right',
    '            # after creating the issue.',
    '            case "$MOVE" in',
    '              opened)',
    '                [ -z "$current" ] || { keep "$num" "already has a status"; return 0; } ;;',
    '              reopened)',
    '                case "$current" in',
    '                  \'\'|"$OPT_DONE"|"$OPT_CANCELED") ;;',
    '                  *) keep "$num" "is already in progress"; return 0 ;;',
    '                esac ;;',
    '              review)',
    '                case "$current" in',
    '                  \'\') ;;',
    '                  "$OPT_DONE"|"$OPT_CANCELED") keep "$num" "is already finished"; return 0 ;;',
    '                esac ;;',
    '            esac',
    '',
    '            [ "$current" != "$TARGET" ] || return 0',
    '            rail_set_status "$item" "$TARGET"',
    '          }',
    '',
    '          # Finish every issue that can be synced, then fail if any was left behind.',
    '          MISSED=""',
    '          for NUM in $ISSUES; do',
    '            sync_issue "$NUM" || MISSED="$MISSED #$NUM"',
    '          done',
    '          if [ -n "$MISSED" ]; then',
    '            echo "::error title=Rail board not updated::Not synced:$MISSED. Re-run this job to try again."',
    '            exit 1',
    '          fi'
  ].join('\n') + '\n'

export function normalizeWorkflowContent(raw: string): string {
  return raw.replace(/\r\n/g, '\n').trimEnd()
}

const RUNS_ON_RE = /^ {4}runs-on:.*(?:\n {6,}\S.*)*/m

/** The current template, keeping the runner an installed copy already chose (e.g. self-hosted). */
export function renderWorkflowForRepo(installed?: string | null): string {
  const runsOn = installed ? normalizeWorkflowContent(installed).match(RUNS_ON_RE)?.[0] : undefined
  if (!runsOn) return RAIL_PROJECT_SYNC_WORKFLOW_YAML
  return RAIL_PROJECT_SYNC_WORKFLOW_YAML.replace(RUNS_ON_RE, () => runsOn)
}

export function computeWorkflowSyncStatus(input: {
  repoNameWithOwner: string
  hasWorkflow: boolean
  workflowUpToDate: boolean
  hasSecret: boolean
  configuredProjectNumber: number | null
  configuredProjectOwner: string | null
  expectedProjectNumber: number
  expectedOwner: string
  error?: string
}): ProjectWorkflowSyncStatus {
  const projectNumberMatches =
    input.configuredProjectNumber === input.expectedProjectNumber &&
    (!input.configuredProjectOwner ||
      input.configuredProjectOwner.toLowerCase() === input.expectedOwner.toLowerCase())
  const ready = input.hasWorkflow && input.hasSecret && projectNumberMatches
  return {
    repoNameWithOwner: input.repoNameWithOwner,
    hasWorkflow: input.hasWorkflow,
    workflowUpToDate: input.workflowUpToDate,
    hasSecret: input.hasSecret,
    configuredProjectNumber: input.configuredProjectNumber,
    configuredProjectOwner: input.configuredProjectOwner,
    projectNumberMatches,
    ready,
    ...(input.error ? { error: input.error } : {})
  }
}

const DEFAULT_REST_RETRY_DELAYS_MS = [400, 1000]
const DEFAULT_REST_TIMEOUT_MS = 12_000

export interface WorkflowSyncRequestDeps {
  fetchImpl?: typeof fetch
  retryDelaysMs?: number[]
  timeoutMs?: number
  setSecretImpl?: (
    authToken: string,
    repoNameWithOwner: string,
    secretName: string,
    secretValue: string
  ) => Promise<void>
  /** Called with the time until which GitHub wants no more REST requests from this account. */
  onRateLimit?: (retryAt: number) => void
}

export const REST_RATE_LIMIT_ERROR = 'HTTP 429: GitHub API rate limit exceeded'

interface GithubRestResponse {
  status: number
  json: Record<string, unknown> | null
  rateLimited: boolean
}

export function isRestReadMethod(method?: string): boolean {
  const m = (method ?? 'GET').trim().toUpperCase()
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS'
}

function isRetryableRestStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504
}

export async function githubRest(
  token: string,
  path: string,
  init?: RequestInit,
  deps?: WorkflowSyncRequestDeps
): Promise<GithubRestResponse> {
  const fetchImpl = deps?.fetchImpl ?? fetch
  const retryDelays = deps?.retryDelaysMs ?? DEFAULT_REST_RETRY_DELAYS_MS
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_REST_TIMEOUT_MS
  const method = (init?.method ?? 'GET').trim().toUpperCase()
  const isWrite = !isRestReadMethod(method)
  const maxAttempts = isWrite ? 1 : retryDelays.length + 1
  let lastError: unknown = null

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`https://api.github.com${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'rail-desktop',
          ...(init?.headers ?? {})
        }
      })

      if (isRetryableRestStatus(res.status)) {
        if (!isWrite && attempt + 1 < maxAttempts) {
          await res.text().catch(() => '')
          await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 400))
          continue
        }
        if (isWrite) {
          await res.text().catch(() => '')
          throw new UncertainGitHubWriteError(
            'rest_write',
            `HTTP ${res.status} on ${method} ${path}`
          )
        }
      }

      const text = await res.text()
      let json: Record<string, unknown> | null = null
      if (text) {
        try {
          json = JSON.parse(text) as Record<string, unknown>
        } catch {
          json = null
        }
      }
      const rateLimited =
        res.status === 429 ||
        (res.status === 403 &&
          (res.headers?.get?.('x-ratelimit-remaining') === '0' ||
            Boolean(res.headers?.get?.('retry-after')) ||
            isRateLimitMessage(String(json?.message ?? ''))))
      if (rateLimited) {
        const remaining = res.headers?.get?.('x-ratelimit-remaining')
        deps?.onRateLimit?.(
          computeRateLimitBackoffUntil({
            // The hourly reset only counts once the hourly quota is gone; bursts pass sooner.
            resetEpochSec: remaining === '0' ? Number(res.headers.get('x-ratelimit-reset')) : null,
            retryAfterHeader: res.headers?.get?.('retry-after'),
            nowMs: Date.now()
          })
        )
      }
      return { status: res.status, json, rateLimited }
    } catch (err) {
      lastError = err
      if (err instanceof UncertainGitHubWriteError) {
        throw err
      }
      if (isWrite) {
        throw new UncertainGitHubWriteError(
          'rest_write',
          err instanceof Error ? err.message : String(err),
          err
        )
      }
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 400))
        continue
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

function assertCheckResponseOk(res: GithubRestResponse): void {
  if (res.status === 200 || res.status === 404) return
  if (res.rateLimited || res.status === 429) {
    throw new Error(REST_RATE_LIMIT_ERROR)
  }
  if (res.status === 401) {
    throw new Error('HTTP 401: Unauthorized')
  }
  if (res.status === 403) {
    throw new Error(`HTTP 403: ${String(res.json?.message ?? 'Forbidden')}`)
  }
  if (res.status >= 500) {
    throw new Error(`HTTP ${res.status}: GitHub server error`)
  }
  throw new Error(`HTTP ${res.status}: ${String(res.json?.message ?? 'Request failed')}`)
}

async function verifyRepoVariableValue(
  token: string,
  repoNameWithOwner: string,
  name: string,
  expectedValue: string,
  deps?: WorkflowSyncRequestDeps
): Promise<boolean> {
  try {
    const verify = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/actions/variables/${encodeURIComponent(name)}`,
      undefined,
      deps
    )
    return verify.status === 200 && String(verify.json?.value ?? '') === expectedValue
  } catch {
    return false
  }
}

async function upsertRepoVariable(
  token: string,
  repoNameWithOwner: string,
  name: string,
  value: string,
  deps?: WorkflowSyncRequestDeps
): Promise<void> {
  let patchRes: GithubRestResponse
  try {
    patchRes = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/actions/variables/${encodeURIComponent(name)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, value })
      },
      deps
    )
  } catch (err) {
    if (isUncertainWriteError(err)) {
      if (await verifyRepoVariableValue(token, repoNameWithOwner, name, value, deps)) {
        return
      }
    }
    throw err
  }
  if (patchRes.status >= 200 && patchRes.status < 300) return

  if (patchRes.status === 404) {
    let postRes: GithubRestResponse
    try {
      postRes = await githubRest(
        token,
        `/repos/${repoNameWithOwner}/actions/variables`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, value })
        },
        deps
      )
    } catch (err) {
      if (isUncertainWriteError(err)) {
        if (await verifyRepoVariableValue(token, repoNameWithOwner, name, value, deps)) {
          return
        }
      }
      throw err
    }
    if (postRes.status >= 200 && postRes.status < 300) return
    throw new Error(
      `Failed to set repository variable ${name} (HTTP ${postRes.status}): ${String(postRes.json?.message ?? '')}`
    )
  }

  throw new Error(
    `Failed to update repository variable ${name} (HTTP ${patchRes.status}): ${String(patchRes.json?.message ?? '')}`
  )
}

async function setRepoSecretWithGh(
  authToken: string,
  repoNameWithOwner: string,
  secretName: string,
  secretValue: string
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('gh', ['secret', 'set', secretName, '-R', repoNameWithOwner], {
      env: { ...GH_EXEC_ENV, GH_TOKEN: authToken },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stderr = ''
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk)
    })
    child.on('error', (err) => {
      reject(new Error(`Failed to invoke gh CLI: ${err.message}`))
    })
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(stderr.trim() || `gh secret set exited with code ${code}`))
      }
    })

    child.stdin.write(secretValue)
    child.stdin.end()
  })
}

export async function checkRepoWorkflowSync(
  token: string,
  repoNameWithOwner: string,
  expectedProjectNumber: number,
  expectedOwner: string,
  deps?: WorkflowSyncRequestDeps
): Promise<ProjectWorkflowSyncStatus> {
  try {
    // Run sequential REST checks so 4 concurrent TLS handshakes do not contend on proxies/VPNs
    const wfRes = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/contents/${RAIL_PROJECT_SYNC_WORKFLOW_PATH}`,
      undefined,
      deps
    )
    assertCheckResponseOk(wfRes)

    const secretRes = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/actions/secrets/PROJECT_TOKEN`,
      undefined,
      deps
    )
    assertCheckResponseOk(secretRes)

    const numVarRes = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/actions/variables/RAIL_PROJECT_NUMBER`,
      undefined,
      deps
    )
    assertCheckResponseOk(numVarRes)

    const ownerVarRes = await githubRest(
      token,
      `/repos/${repoNameWithOwner}/actions/variables/RAIL_PROJECT_OWNER`,
      undefined,
      deps
    )
    assertCheckResponseOk(ownerVarRes)

    const hasWorkflow = wfRes.status === 200 && wfRes.json !== null
    let workflowUpToDate = false
    if (hasWorkflow && typeof wfRes.json?.content === 'string') {
      const decoded = Buffer.from(wfRes.json.content.replace(/\n/g, ''), 'base64').toString('utf8')
      workflowUpToDate =
        normalizeWorkflowContent(decoded) === normalizeWorkflowContent(renderWorkflowForRepo(decoded))
    }

    const hasSecret = secretRes.status === 200
    const rawNum =
      numVarRes.status === 200 && typeof numVarRes.json?.value === 'string'
        ? Number.parseInt(numVarRes.json.value, 10)
        : NaN
    const configuredProjectNumber = Number.isFinite(rawNum) ? rawNum : null
    const configuredProjectOwner =
      ownerVarRes.status === 200 && typeof ownerVarRes.json?.value === 'string'
        ? ownerVarRes.json.value
        : null

    return computeWorkflowSyncStatus({
      repoNameWithOwner,
      hasWorkflow,
      workflowUpToDate,
      hasSecret,
      configuredProjectNumber,
      configuredProjectOwner,
      expectedProjectNumber,
      expectedOwner
    })
  } catch (err) {
    return computeWorkflowSyncStatus({
      repoNameWithOwner,
      hasWorkflow: false,
      workflowUpToDate: false,
      hasSecret: false,
      configuredProjectNumber: null,
      configuredProjectOwner: null,
      expectedProjectNumber,
      expectedOwner,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

export async function setupRepoWorkflowSync(
  input: {
    token: string
    repoNameWithOwner: string
    projectNumber: number
    projectOwner: string
    customSecretToken?: string
  },
  deps?: WorkflowSyncRequestDeps
): Promise<ProjectWorkflowSyncStatus> {
  const { token, repoNameWithOwner, projectNumber, projectOwner, customSecretToken } = input
  const secretValue = (customSecretToken ?? '').trim() || token
  const setSecret = deps?.setSecretImpl ?? setRepoSecretWithGh

  await upsertRepoVariable(
    token,
    repoNameWithOwner,
    'RAIL_PROJECT_NUMBER',
    String(projectNumber),
    deps
  )
  await upsertRepoVariable(token, repoNameWithOwner, 'RAIL_PROJECT_OWNER', projectOwner, deps)
  await setSecret(token, repoNameWithOwner, 'PROJECT_TOKEN', secretValue)

  const existing = await githubRest(
    token,
    `/repos/${repoNameWithOwner}/contents/${RAIL_PROJECT_SYNC_WORKFLOW_PATH}`,
    undefined,
    deps
  )
  let sha: string | undefined
  let alreadyUpToDate = false
  let nextContent = RAIL_PROJECT_SYNC_WORKFLOW_YAML
  if (existing.status === 200 && existing.json) {
    if (typeof existing.json.sha === 'string') sha = existing.json.sha
    if (typeof existing.json.content === 'string') {
      const decoded = Buffer.from(existing.json.content.replace(/\n/g, ''), 'base64').toString(
        'utf8'
      )
      nextContent = renderWorkflowForRepo(decoded)
      alreadyUpToDate = normalizeWorkflowContent(decoded) === normalizeWorkflowContent(nextContent)
    }
  }

  if (!alreadyUpToDate) {
    const putBody: Record<string, string> = {
      message: 'chore: configure Rail Project Sync workflow',
      content: Buffer.from(nextContent, 'utf8').toString('base64')
    }
    if (sha) putBody.sha = sha

    let putRes: GithubRestResponse | null = null
    try {
      putRes = await githubRest(
        token,
        `/repos/${repoNameWithOwner}/contents/${RAIL_PROJECT_SYNC_WORKFLOW_PATH}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(putBody)
        },
        deps
      )
    } catch (err) {
      if (isUncertainWriteError(err)) {
        try {
          const verify = await githubRest(
            token,
            `/repos/${repoNameWithOwner}/contents/${RAIL_PROJECT_SYNC_WORKFLOW_PATH}`,
            undefined,
            deps
          )
          if (verify.status === 200 && typeof verify.json?.content === 'string') {
            const decoded = Buffer.from(verify.json.content.replace(/\n/g, ''), 'base64').toString(
              'utf8'
            )
            if (
              normalizeWorkflowContent(decoded) === normalizeWorkflowContent(nextContent)
            ) {
              putRes = verify
            }
          }
        } catch {
          // Fall through to rethrow original uncertain write error
        }
      }
      if (!putRes) throw err
    }

    if (putRes.status < 200 || putRes.status >= 300) {
      const msg = String(putRes.json?.message ?? '')
      if (putRes.status === 404 || putRes.status === 422 || /workflow/i.test(msg)) {
        throw new Error(
          `Cannot write ${RAIL_PROJECT_SYNC_WORKFLOW_PATH} (HTTP ${putRes.status}). Ensure your GitHub token has the 'workflow' scope (run: gh auth refresh -s repo,project,workflow).`
        )
      }
      throw new Error(`Failed to write workflow file (HTTP ${putRes.status}): ${msg}`)
    }
  }

  return await checkRepoWorkflowSync(token, repoNameWithOwner, projectNumber, projectOwner, deps)
}
