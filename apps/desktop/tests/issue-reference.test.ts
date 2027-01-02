import { describe, expect, it } from 'vitest'
import { parseIssueReference } from '../src/shared/issue-reference'

describe('GitHub Issue reference parsing', () => {
  it('parses full Issue URLs, qualified refs, and single-repo short refs', () => {
    expect(parseIssueReference('https://github.com/alice/rail/issues/12')).toEqual({
      owner: 'alice',
      repo: 'rail',
      number: 12,
      url: 'https://github.com/alice/rail/issues/12'
    })
    expect(parseIssueReference('  https://www.github.com/alice/rail/issues/12?tab=comments#note ')).toEqual({
      owner: 'alice',
      repo: 'rail',
      number: 12,
      url: 'https://github.com/alice/rail/issues/12'
    })
    expect(parseIssueReference('alice/rail#12')).toEqual({
      owner: 'alice',
      repo: 'rail',
      number: 12,
      url: 'https://github.com/alice/rail/issues/12'
    })
    expect(parseIssueReference('#12', ['alice/rail'])).toEqual({
      owner: 'alice',
      repo: 'rail',
      number: 12,
      url: 'https://github.com/alice/rail/issues/12'
    })
  })

  it('rejects short refs when the workspace does not have exactly one GitHub repo', () => {
    expect(() => parseIssueReference('#12', [])).toThrow(/No GitHub repository/)
    expect(() => parseIssueReference('#12', ['alice/rail', 'alice/docs'])).toThrow(/multiple GitHub repositories/)
  })

  it('rejects malformed references and non-positive issue numbers', () => {
    expect(() => parseIssueReference('')).toThrow(/Enter a GitHub Issue/)
    expect(() => parseIssueReference('alice/rail#0')).toThrow(/positive integer/)
    expect(() => parseIssueReference('https://github.com/alice/rail/pull/12')).toThrow(/Enter a GitHub Issue/)
    expect(() => parseIssueReference('not a reference')).toThrow(/Enter a GitHub Issue/)
  })
})
