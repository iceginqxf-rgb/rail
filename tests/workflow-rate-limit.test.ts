import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RAIL_PROJECT_SYNC_WORKFLOW_YAML } from '../src/main/workflow-sync'

const START = 1_800_000_000
const FIELDS = JSON.stringify({
  fields: [
    {
      id: 'F_STATUS',
      name: 'Status',
      options: [
        { id: 'O_BACKLOG', name: 'Backlog' },
        { id: 'O_TODO', name: 'Todo' },
        { id: 'O_PROGRESS', name: 'In Progress' },
        { id: 'O_REVIEW', name: 'In Review' },
        { id: 'O_DONE', name: 'Done' },
        { id: 'O_CANCELED', name: 'Canceled' }
      ]
    }
  ]
})

/** Reads one step's `run: |` script straight out of the shipped template. */
function stepScript(name: string): string {
  const lines = RAIL_PROJECT_SYNC_WORKFLOW_YAML.split('\n')
  const start = lines.indexOf('        run: |', lines.indexOf(`      - name: ${name}`))
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !line.startsWith('          ')) break
    body.push(line.slice(10))
  }
  return body.join('\n')
}

const hasJq = spawnSync('jq', ['--version']).status === 0

// A fake `gh`, plus a clock that only moves when the script sleeps.
const FAKE_GH = `#!/bin/bash
now=$(cat "$SIM/clock"); args="$*"
echo "$args" >> "$SIM/calls"
if [ "$args" = "\${args#api rate_limit}" ]; then :; else
  left=4000; [ "$now" -ge "$LIMIT_UNTIL" ] || left=0
  [ -z "$SECONDARY" ] || left=4000
  echo "$left \${QUOTA_RESET:-$LIMIT_UNTIL}"; exit 0
fi
case "$args" in
  *issues/404*) echo "GraphQL: Could not resolve to a Resource with the URL" >&2; exit 1 ;;
  "api repos/"*"/issues/"*state_reason*) echo "$STATE_REASON"; exit 0 ;;
  "api repos/"*) echo "$LIVE_STATE"; exit 0 ;;
esac
if [ "$now" -lt "$LIMIT_UNTIL" ]; then echo "$LIMIT_MESSAGE" >&2; exit 1; fi
if [ -n "$FLAKY" ] && [ ! -e "$SIM/flaked" ]; then : > "$SIM/flaked"; echo "$FLAKY" >&2; exit 1; fi
case "$args" in
  "project view"*) echo PVT_1 ;;
  "project field-list"*) cat "$SIM/fields" ;;
  "project item-add"*) echo ITEM ;;
  "api graphql"*) echo "$CARD_STATUS" ;;
  "project item-edit"*) echo "$args" >> "$SIM/edits" ;;
esac
`

describe.skipIf(!hasJq)('Rail Project Sync workflow', () => {
  let sim: string

  beforeEach(() => {
    sim = mkdtempSync(join(tmpdir(), 'rail-wf-'))
    const bin = (name: string, body: string): void => {
      writeFileSync(join(sim, name), body)
      chmodSync(join(sim, name), 0o755)
    }
    bin('gh', FAKE_GH)
    bin('date', '#!/bin/bash\ncat "$SIM/clock"\n')
    bin('sleep', '#!/bin/bash\necho $(( $(cat "$SIM/clock") + $1 )) > "$SIM/clock.next" && mv "$SIM/clock.next" "$SIM/clock"\n')
    writeFileSync(join(sim, 'clock'), String(START))
    writeFileSync(join(sim, 'fields'), FIELDS)
    for (const f of ['calls', 'edits', 'env', 'output']) writeFileSync(join(sim, f), '')
  })

  afterEach(() => rmSync(sim, { recursive: true, force: true }))

  function run(event: 'issue' | 'pr', env: Record<string, string>) {
    const read = (f: string): string => readFileSync(join(sim, f), 'utf8')
    const pairs = (f: string): Record<string, string> =>
      Object.fromEntries(
        read(f)
          .split('\n')
          .filter(Boolean)
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
      )
    const base: Record<string, string> = {
      PATH: `${sim}:${process.env.PATH}`,
      SIM: sim,
      RUNNER_TEMP: sim,
      GITHUB_ENV: join(sim, 'env'),
      GITHUB_OUTPUT: join(sim, 'output'),
      RUNNER_ENVIRONMENT: 'github-hosted',
      REPO_PRIVATE: 'false',
      MAX_WAIT_MINUTES: '',
      RAIL_PROJECT_NUMBER: '1',
      RAIL_PROJECT_OWNER: 'acme',
      REPO: 'acme/demo',
      ISSUE_NUMBER: '7',
      ISSUE_URL: 'https://github.com/acme/demo/issues/7',
      PR_NUMBER: '9',
      LIMIT_UNTIL: '0',
      LIMIT_MESSAGE: 'GraphQL: API rate limit already exceeded for user ID 1.',
      SECONDARY: '',
      FLAKY: '',
      CARD_STATUS: '',
      LIVE_STATE: 'open',
      STATE_REASON: '',
      ...env
    }
    let log = ''
    let status = 0
    for (const step of [
      'Prepare rate-limit handling',
      'Load Project v2 metadata',
      event === 'issue' ? 'Sync issue lifecycle event' : 'Sync pull request referenced issues'
    ]) {
      const out = Object.fromEntries(
        Object.entries(pairs('output')).map(([k, v]) => [k.toUpperCase(), v])
      )
      const res = spawnSync('bash', ['-e', '-c', stepScript(step)], {
        encoding: 'utf8',
        env: { ...base, ...pairs('env'), ...out }
      })
      log += res.stdout + res.stderr
      status = res.status ?? 1
      if (status !== 0) break
    }
    return {
      status,
      log,
      edits: read('edits').split('\n').filter(Boolean),
      waitedSec: Number(read('clock')) - START
    }
  }

  it('is valid bash in every step', () => {
    for (const step of [
      'Prepare rate-limit handling',
      'Load Project v2 metadata',
      'Sync issue lifecycle event',
      'Sync pull request referenced issues'
    ]) {
      execFileSync('bash', ['-n', '-c', stepScript(step)])
    }
  })

  it('adds no wait when GitHub answers normally', () => {
    const res = run('issue', { EVENT_ACTION: 'closed', ISSUE_STATE_REASON: 'completed' })
    expect(res).toMatchObject({ status: 0, waitedSec: 0 })
    expect(res.edits).toHaveLength(1)
    expect(res.edits[0]).toContain('--single-select-option-id O_DONE')
  })

  const PR_READY = { PR_ACTION: 'ready_for_review', PR_DRAFT: 'false', PR_BODY: 'Closes #3' }
  const CANCELED = { EVENT_ACTION: 'closed', ISSUE_STATE_REASON: 'not_planned' }
  const without = (...names: string[]): string =>
    JSON.stringify({
      fields: JSON.parse(FIELDS).fields.map((f: { options: Array<{ name: string }> }) => ({
        ...f,
        options: f.options.filter((o) => !names.includes(o.name))
      }))
    })
  const reversed = JSON.stringify({
    fields: JSON.parse(FIELDS).fields.map((f: { options: unknown[] }) => ({
      ...f,
      options: [...f.options].reverse()
    }))
  })

  it.each([
    ['a PR ready for review goes to In Review', 'pr', PR_READY, FIELDS, 'O_REVIEW'],
    ['column order does not change that', 'pr', PR_READY, reversed, 'O_REVIEW'],
    ['without In Review it falls back to In Progress', 'pr', PR_READY, without('In Review'), 'O_PROGRESS'],
    ['a not-planned issue goes to Canceled', 'issue', CANCELED, FIELDS, 'O_CANCELED'],
    ['without Canceled it falls back to Done', 'issue', CANCELED, without('Canceled'), 'O_DONE'],
    ['a new issue goes to Backlog', 'issue', { EVENT_ACTION: 'opened' }, FIELDS, 'O_BACKLOG'],
    ['without Backlog it goes to Todo', 'issue', { EVENT_ACTION: 'opened' }, without('Backlog'), 'O_TODO']
  ] as const)('%s', (_name, event, env, fields, expected) => {
    writeFileSync(join(sim, 'fields'), fields)
    const res = run(event, env)
    expect(res.status).toBe(0)
    expect(res.edits).toHaveLength(1)
    expect(res.edits[0]).toContain(`--single-select-option-id ${expected}`)
  })

  it.each(['GraphQL: API rate limit already exceeded for user ID 1.', 'unknown owner type'])(
    'waits for the hourly reset and then applies the update (%s)',
    (message) => {
      const res = run('issue', {
        EVENT_ACTION: 'closed',
        LIVE_STATE: 'closed',
        LIMIT_UNTIL: String(START + 2400),
        LIMIT_MESSAGE: message
      })
      expect(res.status).toBe(0)
      expect(res.waitedSec).toBeGreaterThanOrEqual(2400)
      expect(res.waitedSec).toBeLessThan(2400 + 60)
      expect(res.edits).toHaveLength(1)
      expect(res.log).toContain('::notice title=Rail Project Sync is waiting::')
    }
  )

  it('fails loudly at once instead of paying for a long wait on a private hosted runner', () => {
    const env = { EVENT_ACTION: 'closed', LIVE_STATE: 'closed', REPO_PRIVATE: 'true', LIMIT_UNTIL: String(START + 2400) }
    const hosted = run('issue', env)
    expect(hosted.status).not.toBe(0)
    expect(hosted.waitedSec).toBe(0)
    expect(hosted.edits).toHaveLength(0)
    expect(hosted.log).toContain('::error title=Rail board not updated::')
  })

  it('still waits on a self-hosted runner, and honours RAIL_SYNC_MAX_WAIT_MINUTES', () => {
    const env = { EVENT_ACTION: 'closed', LIVE_STATE: 'closed', REPO_PRIVATE: 'true', LIMIT_UNTIL: String(START + 2400), RUNNER_ENVIRONMENT: 'self-hosted' }
    expect(run('issue', { ...env, MAX_WAIT_MINUTES: '5' }).status).not.toBe(0)
    expect(run('issue', env)).toMatchObject({ status: 0 })
  })

  it('backs off on secondary limits that leave hourly quota untouched', () => {
    const res = run('issue', {
      EVENT_ACTION: 'closed',
      LIVE_STATE: 'closed',
      SECONDARY: '1',
      QUOTA_RESET: String(START + 3000),
      LIMIT_UNTIL: String(START + 100),
      LIMIT_MESSAGE: 'HTTP 403: You have exceeded a secondary rate limit'
    })
    expect(res).toMatchObject({ status: 0, waitedSec: 180 })
    expect(res.edits).toHaveLength(1)
  })

  it('retries a brief failure without treating it as a rate limit', () => {
    const res = run('issue', { EVENT_ACTION: 'closed', FLAKY: 'HTTP 502: Bad Gateway' })
    expect(res).toMatchObject({ status: 0, waitedSec: 10 })
    expect(res.edits).toHaveLength(1)
  })

  it('does not move a card backwards when it changed during the wait', () => {
    const waited = { LIMIT_UNTIL: String(START + 600) }
    expect(run('issue', { ...waited, EVENT_ACTION: 'opened', CARD_STATUS: 'O_PROGRESS' }).edits).toEqual([])
  })

  it.each([
    ['issue', { EVENT_ACTION: 'opened', LIVE_STATE: 'closed' }, 0],
    ['issue', { EVENT_ACTION: 'closed', LIVE_STATE: 'open' }, 0],
    ['issue', { EVENT_ACTION: 'reopened', CARD_STATUS: 'O_DONE' }, 1],
    ['issue', { EVENT_ACTION: 'reopened', CARD_STATUS: 'O_CANCELED' }, 1],
    ['pr', { PR_ACTION: 'opened', PR_DRAFT: 'false', PR_BODY: 'Closes #3', LIVE_STATE: 'closed' }, 0],
    ['pr', { PR_ACTION: 'opened', PR_DRAFT: 'false', PR_BODY: 'Closes #3', CARD_STATUS: 'O_DONE' }, 0],
    ['pr', { PR_ACTION: 'opened', PR_DRAFT: 'false', PR_BODY: 'Closes #3', CARD_STATUS: 'O_PROGRESS' }, 1],
    ['pr', { PR_ACTION: 'closed', PR_MERGED: 'true', PR_BODY: 'Closes #3', STATE_REASON: 'reopened' }, 0],
    ['pr', { PR_ACTION: 'closed', PR_MERGED: 'true', PR_BODY: 'Closes #3', STATE_REASON: 'completed' }, 1]
  ] as const)('after a wait, %s %j makes %i edit(s)', (event, env, edits) => {
    const res = run(event, { ...env, LIMIT_UNTIL: String(START + 600) })
    expect(res.status).toBe(0)
    expect(res.edits).toHaveLength(edits)
  })

  it('syncs every other issue and warns about one that does not exist', () => {
    const res = run('pr', { PR_ACTION: 'closed', PR_MERGED: 'true', PR_BODY: 'Closes #3, fixes #404, refs #5' })
    expect(res.status).toBe(0)
    expect(res.edits).toHaveLength(2)
    expect(res.log).toContain('::warning::#404 was not found')
  })
})
