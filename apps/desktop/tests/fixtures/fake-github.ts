import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RailDatabase } from '../../src/main/db'

export function bindDemoCheckout(db: RailDatabase, root: string): void {
  mkdirSync(join(root, '.workstream'), { recursive: true })
  writeFileSync(join(root, '.workstream/state.json'), JSON.stringify({
    taskSource: 'github_project',
    githubProject: {
      enabled: true, owner: 'acme', repo: 'demo', projectOwner: 'alice', projectId: 'PVT_1', projectNumber: 1
    }
  }))
  db.setRepoLocalPath('acme/demo', root)
}

interface RemoteIssue {
  id: string
  itemId: string
  number: number
  title: string
  body: string
  state: 'OPEN' | 'CLOSED'
  stateReason: string | null
  status: string | null
  priority: string | null
  onBoard: boolean
  createdAt: string
  version: number
}

type Request = { operation: string; query: string; variables: Record<string, string> }
/** What to do with a matching request instead of answering it normally. */
type Fault = 'reject' | 'drop before' | 'drop after'

/** A small GitHub: it keeps issues, applies writes, and can lose or reject chosen requests. */
export class FakeGitHub {
  issues: RemoteIssue[] = []
  comments: Array<{ id: string; issueId: string; body: string; createdAt: string }> = []
  requests: Request[] = []
  faults: Array<{ operation: string; fault: Fault; times: number }> = []
  hold: Promise<void> | null = null

  add(patch: Partial<RemoteIssue> = {}): RemoteIssue {
    const n = this.issues.length + 1
    const issue: RemoteIssue = {
      id: `I_${n}`, itemId: `PVTI_${n}`, number: n, title: `Issue ${n}`, body: '', state: 'OPEN', stateReason: null,
      status: 'Todo', priority: null, onBoard: true, createdAt: new Date(Date.now()).toISOString(), version: 1, ...patch
    }
    this.issues.push(issue)
    return issue
  }

  writes(): string[] {
    return this.requests.filter((r) => /^\s*mutation/.test(r.query)).map((r) => r.operation)
  }

  fail(operation: string, fault: Fault, times = Infinity): void {
    this.faults.push({ operation, fault, times })
  }

  fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    const { query, variables } = JSON.parse(String(init.body)) as Request
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? ''
    this.requests.push({ operation, query, variables })
    if (this.hold) await this.hold
    const fault = this.faults.find((f) => (f.operation === operation || f.operation === '*') && f.times > 0)
    if (fault) fault.times -= 1
    if (fault?.fault === 'drop before') throw new TypeError('fetch failed')
    if (fault?.fault === 'reject') return Response.json({ errors: [{ message: 'Resource not accessible' }] })
    const data = this.answer(operation, query, variables)
    if (fault?.fault === 'drop after') throw new TypeError('fetch failed')
    return Response.json({ data })
  }

  private find(id: string): RemoteIssue {
    return this.issues.find((i) => i.id === id || i.itemId === id)!
  }

  private content(i: RemoteIssue): object {
    return {
      __typename: 'Issue', id: i.id, number: i.number, title: i.title, body: i.body, url: `https://github.com/acme/demo/issues/${i.number}`,
      state: i.state, stateReason: i.stateReason, updatedAt: `2026-12-08T00:00:${String(i.version).padStart(2, '0')}Z`,
      repository: { id: 'R_1', nameWithOwner: 'acme/demo' }, createdAt: i.createdAt, author: { login: 'alice' }, parent: null,
      projectItems: { nodes: i.onBoard ? [{ id: i.itemId, project: { id: 'PVT_1' } }] : [] }
    }
  }

  private answer(operation: string, query: string, v: Record<string, string>): unknown {
    const option = (name: string | null) => (name ? { name, optionId: name } : null)
    switch (operation) {
      case 'RailProjects':
        return { nodes: [] }
      case 'RailBoard':
      case 'RailBoardIndex': {
        const nodes = this.issues
          .filter((i) => i.onBoard)
          .map((i) => ({ id: i.itemId, updatedAt: '', status: option(i.status), priority: option(i.priority), content: this.content(i) }))
        return { node: { updatedAt: 'v1', items: { totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } }
      }
      case 'RailIssueContents':
        return { nodes: (v.ids as unknown as string[]).map((id) => this.content(this.find(id))) }
      case 'RailPullRequests':
        return { repository: { pullRequests: { nodes: [] } } }
      case 'RailSetStatus': {
        const issue = this.find(v.itemId ?? v.issueId)
        if (query.includes('closeIssue')) Object.assign(issue, { state: 'CLOSED', stateReason: v.reason })
        if (query.includes('state: OPEN')) issue.state = 'OPEN'
        if (v.optionId) issue.status = v.optionId
        issue.version += 1
        return {}
      }
      case 'RailSetField':
        this.find(v.itemId)[v.fieldId === 'F_S' ? 'status' : 'priority'] = v.optionId
        return {}
      case 'RailClearField':
        this.find(v.itemId).priority = null
        return {}
      case 'RailUpdateIssue': {
        const issue = this.find(v.id)
        Object.assign(issue, { title: v.title ?? issue.title, body: v.body ?? issue.body, version: issue.version + 1 })
        return {}
      }
      case 'RailCreateIssue':
        return { createIssue: { issue: this.content(this.add({ title: v.title, body: v.body, status: null })) } }
      case 'RailAddToBoard':
        this.find(v.contentId).onBoard = true
        return { addProjectV2ItemById: { item: { id: this.find(v.contentId).itemId } } }
      case 'RailConfirmIssue': {
        // The page GitHub returns for `issues(first: 10, orderBy: CREATED_AT DESC)`.
        if (!query.includes('issues(first: 10, orderBy: { field: CREATED_AT, direction: DESC })')) throw new Error(query)
        const newest = [...this.issues].sort((a, b) => b.number - a.number).slice(0, 10)
        return { node: { issues: { nodes: newest.map((i) => this.content(i)) } } }
      }
      case 'RailAddComment': {
        const c = { id: `C_${this.comments.length + 1}`, issueId: v.subjectId, body: v.body, createdAt: new Date(Date.now()).toISOString() }
        this.comments.push(c)
        return { addComment: { commentEdge: { node: { ...c, url: '', updatedAt: c.createdAt, author: { login: 'alice', avatarUrl: '' } } } } }
      }
      case 'RailConfirmComment':
      case 'RailIssueActivity': {
        const all = this.comments
          .filter((c) => c.issueId === (v.subjectId ?? v.issueId))
          .map((c) => ({ ...c, url: '', updatedAt: c.createdAt, author: { login: 'alice', avatarUrl: '' } }))
        const last = Number(/comments\(last: (\d+)\)/.exec(query)![1])
        return { node: { body: '', createdAt: '', comments: { totalCount: all.length, nodes: all.slice(-last) }, timelineItems: { nodes: [] } } }
      }
    }
    throw new Error(`Unexpected request: ${operation}`)
  }
}

