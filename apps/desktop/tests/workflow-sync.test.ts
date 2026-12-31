import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkRepoWorkflowSync,
  computeWorkflowSyncStatus,
  githubRest,
  isRestReadMethod,
  normalizeWorkflowContent,
  RAIL_PROJECT_SYNC_WORKFLOW_YAML,
  renderWorkflowForRepo,
  setupRepoWorkflowSync
} from '../src/main/workflow-sync'
import { classifyGitHubError, isUncertainWriteError } from '../src/shared/error-messages'

describe('workflow-sync automation & skill integration', () => {
  it('keeps embedded workflow YAML strictly in sync with skills/rail-kanban reference template', () => {
    const templatePath = join(
      process.cwd(),
      'skills/rail-kanban/references/rail-project-sync.yml'
    )
    const diskYaml = readFileSync(templatePath, 'utf8')
    expect(normalizeWorkflowContent(RAIL_PROJECT_SYNC_WORKFLOW_YAML)).toBe(
      normalizeWorkflowContent(diskYaml)
    )
    expect(RAIL_PROJECT_SYNC_WORKFLOW_YAML).toBe(diskYaml.replace(/\r\n/g, '\n'))
  })

  it('keeps the runner a repository already chose when refreshing its workflow', () => {
    expect(renderWorkflowForRepo(null)).toBe(RAIL_PROJECT_SYNC_WORKFLOW_YAML)
    const old = (runsOn: string): string => `jobs:\n  sync:\n${runsOn}\n    steps:\n      - run: true\n`
    for (const runsOn of [
      '    runs-on: [self-hosted, macOS]',
      '    runs-on:\n      - self-hosted\n      - macOS',
      '    runs-on:\n      group: builders'
    ]) {
      const next = renderWorkflowForRepo(old(runsOn).replace(/\n/g, '\r\n'))
      expect(next).toContain(`${runsOn}\n    timeout-minutes:`)
      expect(next).not.toContain('ubuntu-latest')
      expect(renderWorkflowForRepo(next)).toBe(next)
    }
  })

  it('ships the same workflow this repository runs', () => {
    expect(readFileSync(join(process.cwd(), '../../.github/workflows/rail-project-sync.yml'), 'utf8')).toBe(
      RAIL_PROJECT_SYNC_WORKFLOW_YAML
    )
  })

  it('computes ready state accurately across workflow, secret, and variable combinations', () => {
    const ready = computeWorkflowSyncStatus({
      repoNameWithOwner: 'acme/demo',
      hasWorkflow: true,
      workflowUpToDate: true,
      hasSecret: true,
      configuredProjectNumber: 8,
      configuredProjectOwner: 'acme',
      expectedProjectNumber: 8,
      expectedOwner: 'Acme'
    })
    expect(ready.projectNumberMatches).toBe(true)
    expect(ready.ready).toBe(true)

    const missingSecret = computeWorkflowSyncStatus({
      repoNameWithOwner: 'acme/demo',
      hasWorkflow: true,
      workflowUpToDate: true,
      hasSecret: false,
      configuredProjectNumber: 8,
      configuredProjectOwner: 'acme',
      expectedProjectNumber: 8,
      expectedOwner: 'acme'
    })
    expect(missingSecret.ready).toBe(false)

    const mismatchedProject = computeWorkflowSyncStatus({
      repoNameWithOwner: 'acme/demo',
      hasWorkflow: true,
      workflowUpToDate: true,
      hasSecret: true,
      configuredProjectNumber: 3,
      configuredProjectOwner: 'acme',
      expectedProjectNumber: 8,
      expectedOwner: 'acme'
    })
    expect(mismatchedProject.projectNumberMatches).toBe(false)
    expect(mismatchedProject.ready).toBe(false)

    const missingWorkflow = computeWorkflowSyncStatus({
      repoNameWithOwner: 'acme/demo',
      hasWorkflow: false,
      workflowUpToDate: false,
      hasSecret: true,
      configuredProjectNumber: 8,
      configuredProjectOwner: 'acme',
      expectedProjectNumber: 8,
      expectedOwner: 'acme'
    })
    expect(missingWorkflow.ready).toBe(false)
  })

  it('supports --install-workflow in bootstrap-project.sh dry-run output', () => {
    const scriptPath = join(process.cwd(), 'skills/rail-kanban/scripts/bootstrap-project.sh')
    const out = execFileSync(
      'bash',
      [scriptPath, '--owner', 'acme', '--repo', 'demo', '--install-workflow', '--dry-run'],
      { encoding: 'utf8' }
    )
    const parsed = JSON.parse(out) as {
      dryRun: boolean
      owner: string
      repo: string
      installWorkflow: boolean
    }
    expect(parsed.dryRun).toBe(true)
    expect(parsed.owner).toBe('acme')
    expect(parsed.repo).toBe('acme/demo')
    expect(parsed.installWorkflow).toBe(true)
  })

  it('retries transient fetch failed errors in checkRepoWorkflowSync and recovers cleanly', async () => {
    const wfContent = Buffer.from(RAIL_PROJECT_SYNC_WORKFLOW_YAML, 'utf8').toString('base64')
    let wfAttempts = 0
    const calledUrls: string[] = []

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.includes('/contents/')) {
        wfAttempts += 1
        if (wfAttempts < 3) {
          throw new TypeError('fetch failed')
        }
        return new Response(JSON.stringify({ content: wfContent }), { status: 200 })
      }
      if (url.includes('/actions/secrets/PROJECT_TOKEN')) {
        return new Response(JSON.stringify({ name: 'PROJECT_TOKEN' }), { status: 200 })
      }
      if (url.includes('/variables/RAIL_PROJECT_NUMBER')) {
        return new Response(JSON.stringify({ value: '8' }), { status: 200 })
      }
      return new Response(JSON.stringify({ value: 'acme' }), { status: 200 })
    }) as typeof fetch

    const status = await checkRepoWorkflowSync('tok', 'acme/demo', 8, 'acme', {
      fetchImpl: mockFetch,
      retryDelaysMs: [0, 0],
      timeoutMs: 2000
    })

    expect(wfAttempts).toBe(3)
    expect(calledUrls).toHaveLength(6)
    expect(status.ready).toBe(true)
    expect(status.error).toBeUndefined()
  })

  it('short-circuits sequential checks on 401/429 and classifies persistent network errors', async () => {
    let callsOnAuthErr = 0
    const authFailFetch = (async () => {
      callsOnAuthErr += 1
      return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 })
    }) as typeof fetch

    const authRes = await checkRepoWorkflowSync('tok', 'acme/demo', 8, 'acme', {
      fetchImpl: authFailFetch,
      retryDelaysMs: [0, 0],
      timeoutMs: 2000
    })
    expect(callsOnAuthErr).toBe(1)
    expect(authRes.ready).toBe(false)
    expect(classifyGitHubError(authRes.error)).toBe('auth_expired')

    const alwaysNetFail = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch

    const netRes = await checkRepoWorkflowSync('tok', 'acme/demo', 8, 'acme', {
      fetchImpl: alwaysNetFail,
      retryDelaysMs: [0, 0],
      timeoutMs: 2000
    })
    expect(netRes.ready).toBe(false)
    expect(classifyGitHubError(netRes.error)).toBe('network')
  })

  it('distinguishes REST read methods and never blindly retries writes on transient errors', async () => {
    expect(isRestReadMethod()).toBe(true)
    expect(isRestReadMethod('GET')).toBe(true)
    expect(isRestReadMethod('head')).toBe(true)
    expect(isRestReadMethod('OPTIONS')).toBe(true)
    expect(isRestReadMethod('POST')).toBe(false)
    expect(isRestReadMethod('PUT')).toBe(false)
    expect(isRestReadMethod('PATCH')).toBe(false)
    expect(isRestReadMethod('DELETE')).toBe(false)

    let postAttempts = 0
    const postFetch = (async () => {
      postAttempts += 1
      throw new TypeError('fetch failed')
    }) as typeof fetch

    let postErr: unknown = null
    try {
      await githubRest(
        'tok',
        '/repos/acme/demo/actions/variables',
        { method: 'POST', body: '{}' },
        { fetchImpl: postFetch, retryDelaysMs: [0, 0], timeoutMs: 2000 }
      )
    } catch (err) {
      postErr = err
    }
    expect(postAttempts).toBe(1)
    expect(isUncertainWriteError(postErr)).toBe(true)

    let putAttempts = 0
    const put502Fetch = (async () => {
      putAttempts += 1
      return new Response('Bad Gateway', { status: 502 })
    }) as typeof fetch

    await expect(
      githubRest(
        'tok',
        '/repos/acme/demo/contents/.github/workflows/rail-project-sync.yml',
        { method: 'PUT', body: '{}' },
        { fetchImpl: put502Fetch, retryDelaysMs: [0, 0], timeoutMs: 2000 }
      )
    ).rejects.toMatchObject({ uncertainWrite: true })
    expect(putAttempts).toBe(1)
  })

  it('setupRepoWorkflowSync confirms dropped PATCH/POST/PUT writes via read-back without replaying', async () => {
    const vars = new Map<string, string>()
    let workflowStored: string | null = null
    const writes: string[] = []
    const secrets: string[] = []

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const path = new URL(url).pathname

      if (path.includes('/actions/variables/') && method === 'PATCH') {
        writes.push(`PATCH:${path}`)
        const name = path.split('/').pop()!
        if (!vars.has(name)) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 })
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { value: string }
        vars.set(name, body.value)
        throw new TypeError('fetch failed')
      }
      if (path.endsWith('/actions/variables') && method === 'POST') {
        writes.push(`POST:${path}`)
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; value: string }
        vars.set(body.name, body.value)
        throw new TypeError('fetch failed')
      }
      if (path.includes('/actions/variables/') && method === 'GET') {
        const name = path.split('/').pop()!
        if (!vars.has(name)) return new Response('{}', { status: 404 })
        return new Response(JSON.stringify({ value: vars.get(name) }), { status: 200 })
      }
      if (path.includes('/actions/secrets/PROJECT_TOKEN') && method === 'GET') {
        return new Response(JSON.stringify({ name: 'PROJECT_TOKEN' }), { status: 200 })
      }
      if (path.includes('/contents/') && method === 'GET') {
        if (!workflowStored) return new Response('{}', { status: 404 })
        return new Response(
          JSON.stringify({ content: Buffer.from(workflowStored, 'utf8').toString('base64') }),
          { status: 200 }
        )
      }
      if (path.includes('/contents/') && method === 'PUT') {
        writes.push(`PUT:${path}`)
        workflowStored = RAIL_PROJECT_SYNC_WORKFLOW_YAML
        return new Response('Bad Gateway', { status: 502 })
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    }) as typeof fetch

    const status = await setupRepoWorkflowSync(
      {
        token: 'tok',
        repoNameWithOwner: 'acme/demo',
        projectNumber: 8,
        projectOwner: 'acme'
      },
      {
        fetchImpl,
        retryDelaysMs: [0, 0],
        timeoutMs: 2000,
        setSecretImpl: async (_t, _r, name) => {
          secrets.push(name)
        }
      }
    )

    expect(status.ready).toBe(true)
    expect(secrets).toEqual(['PROJECT_TOKEN'])
    expect(writes.filter((w) => w.startsWith('POST:'))).toHaveLength(2)
    expect(writes.filter((w) => w.startsWith('PUT:'))).toHaveLength(1)
  })

  it('setupRepoWorkflowSync surfaces uncertain write when variable write cannot be confirmed', async () => {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const path = new URL(String(input)).pathname
      if (method === 'PATCH') throw new TypeError('fetch failed')
      if (method === 'GET') return new Response('{}', { status: 404 })
      throw new Error(`Unexpected request: ${method} ${path}`)
    }) as typeof fetch

    await expect(
      setupRepoWorkflowSync(
        {
          token: 'tok',
          repoNameWithOwner: 'acme/demo',
          projectNumber: 8,
          projectOwner: 'acme'
        },
        {
          fetchImpl,
          retryDelaysMs: [0, 0],
          timeoutMs: 2000,
          setSecretImpl: async () => {}
        }
      )
    ).rejects.toMatchObject({ uncertainWrite: true })
  })
})
