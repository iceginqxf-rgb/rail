import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchViewerRepos } from '../src/main/github-graphql'

function graphqlResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ data }),
    text: async () => ''
  } as unknown as Response
}

describe('fetchViewerRepos catalog pagination', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('includes organization repositories and follows page cursors', async () => {
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        query: string
        variables: Record<string, unknown>
      }
      expect(body.query).toContain('ORGANIZATION_MEMBER')
      expect(body.query).toContain('OWNER, COLLABORATOR, ORGANIZATION_MEMBER')
      if (body.variables.after === 'cursor-1') {
        return graphqlResponse({
          viewer: {
            repositories: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { id: 'r2', nameWithOwner: 'acme/web', isPrivate: false, updatedAt: '2026-01-02T00:00:00Z' },
                { id: 'r1-dup', nameWithOwner: 'ACME/api', isPrivate: true, updatedAt: '2026-01-01T00:00:00Z' }
              ]
            }
          }
        })
      }
      expect(body.variables).toEqual({})
      return graphqlResponse({
        viewer: {
          repositories: {
            pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
            nodes: [
              { id: 'r1', nameWithOwner: 'acme/api', isPrivate: true, updatedAt: '2026-01-01T00:00:00Z' }
            ]
          }
        }
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const repos = await fetchViewerRepos('token', 'alice')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(repos).toEqual([
      {
        id: 'r1',
        accountLogin: 'alice',
        nameWithOwner: 'acme/api',
        isPrivate: true,
        updatedAt: '2026-01-01T00:00:00Z'
      },
      {
        id: 'r2',
        accountLogin: 'alice',
        nameWithOwner: 'acme/web',
        isPrivate: false,
        updatedAt: '2026-01-02T00:00:00Z'
      }
    ])
  })
})
