import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkRepoWorkflowSync,
  computeWorkflowSyncStatus,
  normalizeWorkflowContent,
  RAIL_PROJECT_SYNC_WORKFLOW_YAML
} from '../src/main/workflow-sync'
import { classifyGitHubError } from '../src/shared/error-messages'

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
})
