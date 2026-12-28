import { spawn } from 'node:child_process'
import { UncertainGitHubWriteError, isUncertainWriteError } from '../shared/error-messages'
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
    '      - name: Check configuration',
    '        id: config',
    '        run: |',
    '          if [ -z "$GH_TOKEN" ] || [ -z "$RAIL_PROJECT_NUMBER" ]; then',
    '            echo "Skipping Rail Project Sync: set repository variable RAIL_PROJECT_NUMBER and secret PROJECT_TOKEN (with repo + project scopes) to enable."',
    '            echo "enabled=false" >> "$GITHUB_OUTPUT"',
    '          else',
    '            echo "enabled=true" >> "$GITHUB_OUTPUT"',
    '          fi',
    '',
    '      - name: Prepare rate-limit handling',
    "        if: steps.config.outputs.enabled == 'true'",
    '        env:',
    '          MAX_WAIT_MINUTES: ${{ vars.RAIL_SYNC_MAX_WAIT_MINUTES }}',
    '          REPO_PRIVATE: ${{ github.event.repository.private }}',
    '        run: |',
    '          # GraphQL quota resets hourly. Waiting is free on public repos and self-hosted runners;',
    '          # on GitHub-hosted runners a private repo pays per minute, so keep that wait short.',
    '          case "$MAX_WAIT_MINUTES" in',
    "            ''|*[!0-9]*)",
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
    '          rail_card_status() {',
    '            rail_gh api graphql -f id="$1" -f query=\'query($id: ID!) { node(id: $id) { ... on ProjectV2Item { fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } } } }\' \\',
    '              --jq \'.data.node.fieldValueByName.optionId // ""\'',
    '          }',
    '',
    '          rail_set_status() {',
    '            rail_gh project item-edit --project-id "$PROJECT_ID" --id "$1" \\',
    '              --field-id "$STATUS_FIELD_ID" --single-select-option-id "$2" > /dev/null',
    '          }',
    '          LIB',
    '',
    '      - name: Load Project v2 metadata',
    "        if: steps.config.outputs.enabled == 'true'",
    '        id: project',
    '        run: |',
    '          . "$RUNNER_TEMP/rail-sync.sh"',
    '          PROJECT_ID=$(rail_gh project view "$RAIL_PROJECT_NUMBER" --owner "$RAIL_PROJECT_OWNER" --format json --jq \'.id\')',
    '          FIELDS=$(rail_gh project field-list "$RAIL_PROJECT_NUMBER" --owner "$RAIL_PROJECT_OWNER" --format json)',
    '          STATUS_FIELD_ID=$(echo "$FIELDS" | jq -r \'.fields[] | select((.name | ascii_downcase) == "status") | .id // empty\')',
    '          if [ -z "$PROJECT_ID" ] || [ -z "$STATUS_FIELD_ID" ]; then',
    '            echo "::warning title=Rail board not updated::The Project has no Status field."',
    '            echo "ready=false" >> "$GITHUB_OUTPUT"',
    '            exit 0',
    '          fi',
    '',
    "          # Names are in order of preference; the board's own column order does not matter.",
    '          find_opt() {',
    '            echo "$FIELDS" | jq -r --argjson names "$1" \'',
    '              [.fields[] | select((.name | ascii_downcase) == "status") | .options[]] as $options',
    "              | first($names[] as $n | $options[] | select((.name | ascii_downcase) == $n) | .id)'",
    '          }',
    '',
    '          OPT_TODO=$(find_opt \'["backlog","todo","to do"]\')',
    '          OPT_REVIEW=$(find_opt \'["in review","for review","review","in progress","doing"]\')',
    '          OPT_DONE=$(find_opt \'["done","completed"]\')',
    '          OPT_CANCELED=$(find_opt \'["canceled","cancelled","done"]\')',
    '',
    '          {',
    '            echo "ready=true"',
    '            echo "project_id=$PROJECT_ID"',
    '            echo "status_field_id=$STATUS_FIELD_ID"',
    '            echo "opt_todo=$OPT_TODO"',
    '            echo "opt_review=$OPT_REVIEW"',
    '            echo "opt_done=$OPT_DONE"',
    '            echo "opt_canceled=$OPT_CANCELED"',
    '          } >> "$GITHUB_OUTPUT"',
    '',
    '      - name: Sync issue lifecycle event',
    "        if: steps.config.outputs.enabled == 'true' && steps.project.outputs.ready == 'true' && github.event_name == 'issues'",
    '        env:',
    '          EVENT_ACTION: ${{ github.event.action }}',
    '          ISSUE_URL: ${{ github.event.issue.html_url }}',
    '          ISSUE_NUMBER: ${{ github.event.issue.number }}',
    '          REPO: ${{ github.repository }}',
    '          ISSUE_STATE_REASON: ${{ github.event.issue.state_reason }}',
    '          PROJECT_ID: ${{ steps.project.outputs.project_id }}',
    '          STATUS_FIELD_ID: ${{ steps.project.outputs.status_field_id }}',
    '          OPT_TODO: ${{ steps.project.outputs.opt_todo }}',
    '          OPT_DONE: ${{ steps.project.outputs.opt_done }}',
    '          OPT_CANCELED: ${{ steps.project.outputs.opt_canceled }}',
    '        run: |',
    '          . "$RUNNER_TEMP/rail-sync.sh"',
    '          ITEM_ID=$(rail_gh project item-add "$RAIL_PROJECT_NUMBER" --owner "$RAIL_PROJECT_OWNER" --url "$ISSUE_URL" --format json --jq \'.id\')',
    '',
    '          TARGET_OPT=""',
    '          if [ "$EVENT_ACTION" = "closed" ]; then',
    '            if [ "$ISSUE_STATE_REASON" = "not_planned" ] && [ -n "$OPT_CANCELED" ]; then',
    '              TARGET_OPT="$OPT_CANCELED"',
    '            else',
    '              TARGET_OPT="$OPT_DONE"',
    '            fi',
    '          elif [ "$EVENT_ACTION" = "reopened" ] || [ "$EVENT_ACTION" = "opened" ]; then',
    '            TARGET_OPT="$OPT_TODO"',
    '          fi',
    '',
    '          if [ -z "$TARGET_OPT" ]; then',
    '            echo "::warning title=Rail board not updated::The Project has no Status option for \'$EVENT_ACTION\'."',
    '            exit 0',
    '          fi',
    '',
    '          if rail_waited; then',
    '            ISSUE_STATE=$(rail_gh api "repos/$REPO/issues/$ISSUE_NUMBER" --jq \'.state\')',
    '            KEEP=""',
    '            if [ "$EVENT_ACTION" = "closed" ]; then',
    '              [ "$ISSUE_STATE" = "closed" ] || KEEP=1',
    '            elif [ "$ISSUE_STATE" = "closed" ]; then',
    '              KEEP=1',
    '            else',
    '              CURRENT=$(rail_card_status "$ITEM_ID")',
    '              case "$CURRENT" in',
    '                \'\'|"$OPT_DONE"|"$OPT_CANCELED") ;;',
    '                *) KEEP=1 ;;',
    '              esac',
    '            fi',
    '            if [ -n "$KEEP" ]; then',
    '              echo "::notice::#$ISSUE_NUMBER changed while this job waited; keeping its newer status."',
    '              exit 0',
    '            fi',
    '          fi',
    '',
    '          rail_set_status "$ITEM_ID" "$TARGET_OPT"',
    '',
    '      - name: Sync pull request referenced issues',
    "        if: steps.config.outputs.enabled == 'true' && steps.project.outputs.ready == 'true' && github.event_name == 'pull_request'",
    '        env:',
    '          PR_ACTION: ${{ github.event.action }}',
    '          PR_NUMBER: ${{ github.event.pull_request.number }}',
    '          PR_DRAFT: ${{ github.event.pull_request.draft }}',
    '          PR_MERGED: ${{ github.event.pull_request.merged }}',
    '          PR_BODY: ${{ github.event.pull_request.body }}',
    '          REPO: ${{ github.repository }}',
    '          PROJECT_ID: ${{ steps.project.outputs.project_id }}',
    '          STATUS_FIELD_ID: ${{ steps.project.outputs.status_field_id }}',
    '          OPT_REVIEW: ${{ steps.project.outputs.opt_review }}',
    '          OPT_DONE: ${{ steps.project.outputs.opt_done }}',
    '          OPT_CANCELED: ${{ steps.project.outputs.opt_canceled }}',
    '        run: |',
    '          . "$RUNNER_TEMP/rail-sync.sh"',
    '          TARGET_OPT=""',
    '          if [ "$PR_ACTION" = "closed" ] && [ "$PR_MERGED" = "true" ]; then',
    '            TARGET_OPT="$OPT_DONE"',
    '          elif [ "$PR_ACTION" = "ready_for_review" ] || { [ "$PR_ACTION" = "opened" ] && [ "$PR_DRAFT" != "true" ]; }; then',
    '            TARGET_OPT="$OPT_REVIEW"',
    '          fi',
    '',
    '          [ -n "$TARGET_OPT" ] || exit 0',
    '',
    '          NUMS=$(printf \'%s\\n\' "$PR_BODY" | grep -oiE \'(close[sd]?|fix(e[sd])?|resolve[sd]?|refs?):?\\s+#[0-9]+\' | grep -oE \'[0-9]+\' | sort -u || true)',
    '          [ -n "$NUMS" ] || exit 0',
    '',
    '          # A PR closed during the wait has its own run; do not move its issues back to review.',
    '          if rail_waited && [ "$PR_ACTION" != "closed" ]; then',
    '            PR_STATE=$(rail_gh api "repos/$REPO/pulls/$PR_NUMBER" --jq \'.state\')',
    '            if [ "$PR_STATE" = "closed" ]; then',
    '              echo "::notice::PR #$PR_NUMBER closed while this job waited; keeping the newer status."',
    '              exit 0',
    '            fi',
    '          fi',
    '',
    '          # Finish every issue that can be synced, then fail if any was left behind.',
    '          sync_issue() {',
    '            local item code=0 current',
    '            item=$(rail_gh project item-add "$RAIL_PROJECT_NUMBER" --owner "$RAIL_PROJECT_OWNER" --url "https://github.com/${REPO}/issues/$1" --format json --jq \'.id\') || code=$?',
    '            if [ "$code" -eq 2 ]; then',
    '              echo "::warning::#$1 was not found on GitHub; skipped."',
    '              return 0',
    '            fi',
    '            [ "$code" -eq 0 ] || return 1',
    '',
    '            if rail_waited; then',
    '              if [ "$PR_ACTION" = "closed" ]; then',
    '                current=$(rail_gh api "repos/$REPO/issues/$1" --jq \'.state_reason // ""\') || return 1',
    '                [ "$current" != "reopened" ] || { echo "::notice::#$1 was reopened; keeping its newer status."; return 0; }',
    '              else',
    '                current=$(rail_card_status "$item") || return 1',
    '                case "$current" in',
    "                  '') ;;",
    '                  "$OPT_DONE"|"$OPT_CANCELED") echo "::notice::#$1 is already finished; keeping its status."; return 0 ;;',
    '                esac',
    '              fi',
    '            fi',
    '            rail_set_status "$item" "$TARGET_OPT"',
    '          }',
    '',
    '          MISSED=""',
    '          for NUM in $NUMS; do',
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
}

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
        (res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0')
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
    throw new Error('HTTP 429: GitHub API rate limit exceeded')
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
