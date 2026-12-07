import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeWorkflowSyncStatus,
  normalizeWorkflowContent,
  RAIL_PROJECT_SYNC_WORKFLOW_YAML
} from '../src/main/workflow-sync'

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
})
