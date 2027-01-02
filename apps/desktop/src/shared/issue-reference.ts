export interface ParsedIssueReference {
  owner: string
  repo: string
  number: number
  url: string
}

function positiveIssueNumber(raw: string): number {
  const number = Number(raw)
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Issue number must be a positive integer')
  return number
}

function validatePart(value: string, label: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(value)) throw new Error(`Invalid GitHub ${label}`)
  return value
}

export function parseIssueReference(input: string, defaultRepos: ReadonlyArray<string> = []): ParsedIssueReference {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) throw new Error('Enter a GitHub Issue link or reference')

  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i.exec(raw)
  if (url) {
    return makeIssue(url[1], url[2], positiveIssueNumber(url[3]))
  }

  const qualified = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/.exec(raw)
  if (qualified) {
    return makeIssue(qualified[1], qualified[2], positiveIssueNumber(qualified[3]))
  }

  const short = /^#(\d+)$/.exec(raw)
  if (short) {
    const number = positiveIssueNumber(short[1])
    const normalized = [...new Set(defaultRepos
      .map((repo) => repo.trim().toLowerCase())
      .filter((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo)))]
    if (normalized.length === 0) {
      throw new Error('No GitHub repository is linked to this workspace; use owner/repo#number')
    }
    if (normalized.length > 1) {
      throw new Error('This workspace has multiple GitHub repositories; use owner/repo#number')
    }
    const [owner, repo] = normalized[0].split('/')
    return makeIssue(owner, repo, number)
  }

  throw new Error('Enter a GitHub Issue link (https://github.com/owner/repo/issues/12), owner/repo#12, or #12')
}

function makeIssue(rawOwner: string, rawRepo: string, number: number): ParsedIssueReference {
  const owner = validatePart(rawOwner, 'owner')
  const repo = validatePart(rawRepo, 'repository')
  return {
    owner,
    repo,
    number,
    url: `https://github.com/${owner}/${repo}/issues/${number}`
  }
}
