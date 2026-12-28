import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPTS = join(__dirname, '../skills/rail-kanban/scripts')
const STATUS = ['Backlog', 'Todo', 'In Progress', 'In Review', 'Done', 'Canceled']
const field = (id: string, name: string, options: string[]) => ({
  id,
  name,
  options: options.map((o) => ({ id: `${id}:${o}`, name: o, color: 'GRAY', description: '' }))
})

/** Runs a skill script against a `gh` that logs its arguments and replies from canned files. */
describe('rail-kanban skill scripts', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rail-skill-sh-'))
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/bash
printf '%s' "$*" | tr '\\n' ' ' >> "$SIM/calls"; echo >> "$SIM/calls"
case "$*" in
  *"mutation RailCard("*) echo PVTI_NEW ;;
  *"query Rail"*) cat "$SIM/board" ;;
  "project list"*) echo '{"projects":[{"number":3,"title":"Demo"}]}' ;;
  "project "*|"api graphql"*) echo '{}' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`
    )
    chmodSync(join(dir, 'gh'), 0o755)
    writeFileSync(join(dir, 'calls'), '')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function run(script: string, args: string[], opts: { onBoard?: boolean; priority?: boolean } = {}) {
    const fields = [{}, field('F_S', 'Status', STATUS)]
    if (opts.priority !== false) fields.push(field('F_P', 'Priority', ['Urgent', 'High', 'Medium', 'Low']))
    writeFileSync(
      join(dir, 'board'),
      JSON.stringify({
        data: {
          repositoryOwner: {
            projectV2: { id: 'PVT_1', url: 'https://github.com/users/acme/projects/3', title: 'Demo', fields: { nodes: fields } }
          },
          resource: {
            id: 'I_7',
            projectItems: {
              nodes: [
                { id: 'PVTI_OTHER', project: { id: 'PVT_2' } },
                ...(opts.onBoard === false ? [] : [{ id: 'PVTI_1', project: { id: 'PVT_1' } }])
              ]
            }
          }
        }
      })
    )
    const res = spawnSync('bash', [join(SCRIPTS, script), ...args], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, SIM: dir, GH_TOKEN: 'test-token' }
    })
    return { ...res, calls: readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean) }
  }

  const card = ['--owner', 'acme', '--project-number', '3', '--issue', 'https://github.com/acme/demo/issues/7']

  it('set-status moves a card with one read and one write', () => {
    const res = run('set-status.sh', [...card, '--status', 'in review', '--priority', 'High'])
    expect(res.stderr).toBe('')
    expect(res.status).toBe(0)
    expect(res.calls).toHaveLength(2)
    expect(res.calls[1]).toContain('item=PVTI_1')
    expect(res.calls[1]).toContain('fieldId: "F_S", value: { singleSelectOptionId: "F_S:In Review" }')
    expect(res.calls[1]).toContain('fieldId: "F_P", value: { singleSelectOptionId: "F_P:High" }')
  })

  it('set-status adds the issue first when it is not on this board', () => {
    const res = run('set-status.sh', [...card, '--status', 'Todo'], { onBoard: false })
    expect(res.status).toBe(0)
    expect(res.calls).toHaveLength(3)
    expect(res.calls[1]).toContain('content=I_7')
    expect(res.calls[2]).toContain('item=PVTI_NEW')
  })

  it('set-status changes nothing for a name the board does not have, and lists the real ones', () => {
    const res = run('set-status.sh', [...card, '--status', 'Shipped'])
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain('Available: Backlog, Todo, In Progress')
    expect(res.calls).toHaveLength(1)
    expect(run('set-status.sh', card).status).not.toBe(0)
  })

  it('bootstrap reads a ready board once, without counting its cards', () => {
    const args = ['--owner', 'acme', '--repo', 'demo', '--title', 'Demo']
    const res = run('bootstrap-project.sh', args)
    expect(res.stderr).toBe('')
    expect(JSON.parse(res.stdout)).toMatchObject({
      projectId: 'PVT_1',
      projectNumber: 3,
      statusOptions: { 'In Review': 'F_S:In Review' },
      priorityFieldId: 'F_P'
    })
    expect(res.calls.filter((c) => c.includes('query RailBoardFields'))).toHaveLength(1)
    expect(res.calls.join('\n')).not.toMatch(/project (view|field-list|item-list)/)
  })
})
