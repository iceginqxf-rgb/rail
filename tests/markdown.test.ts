import { describe, expect, it } from 'vitest'
import { stripMarkdownHtmlComments } from '../src/shared/markdown'

describe('stripMarkdownHtmlComments', () => {
  it('strips trailing rail:agent metadata comments without leaving trailing blank lines', () => {
    const input = [
      'Implement feature X',
      '',
      '- Item 1',
      '- Item 2',
      '',
      '<!-- rail:agent {"provider":"antigravity","status":"running"} -->'
    ].join('\n')

    expect(stripMarkdownHtmlComments(input)).toBe(
      ['Implement feature X', '', '- Item 1', '- Item 2'].join('\n')
    )
  })

  it('strips standalone and multi-line HTML comments between paragraphs', () => {
    const input = [
      'Paragraph one.',
      '',
      '<!--',
      '  multi-line hidden comment',
      '-->',
      '',
      'Paragraph two.'
    ].join('\n')

    expect(stripMarkdownHtmlComments(input)).toBe('Paragraph one.\n\nParagraph two.')
  })

  it('strips inline HTML comments within a paragraph', () => {
    expect(stripMarkdownHtmlComments('Hello <!-- hidden --> world')).toBe('Hello  world')
  })

  it('preserves HTML comments inside triple-backtick and tilde fenced code blocks', () => {
    const input = [
      'Example:',
      '',
      '```markdown',
      '<!-- rail:agent {"provider":"claude"} -->',
      '```',
      '',
      '~~~html',
      '<!-- preserved in tilde fence -->',
      '~~~',
      '',
      '<!-- hidden outside -->'
    ].join('\n')

    expect(stripMarkdownHtmlComments(input)).toBe(
      [
        'Example:',
        '',
        '```markdown',
        '<!-- rail:agent {"provider":"claude"} -->',
        '```',
        '',
        '~~~html',
        '<!-- preserved in tilde fence -->',
        '~~~'
      ].join('\n')
    )
  })

  it('preserves HTML comments inside single- and double-backtick inline code spans', () => {
    const input =
      'Use `<!-- rail:agent {"provider":"codex"} -->` or ``<!-- inner ` tick -->`` in docs.\n\n<!-- hidden -->'
    expect(stripMarkdownHtmlComments(input)).toBe(
      'Use `<!-- rail:agent {"provider":"codex"} -->` or ``<!-- inner ` tick -->`` in docs.'
    )
  })

  it('leaves unclosed HTML comments intact without swallowing subsequent text', () => {
    const input = 'Before <!-- unclosed comment\nAfter text'
    expect(stripMarkdownHtmlComments(input)).toBe(input)
  })

  it('returns empty string when input only contains HTML comments and whitespace', () => {
    expect(
      stripMarkdownHtmlComments('\n  <!-- rail:agent {"provider":"hermes","status":"done"} -->  \n')
    ).toBe('')
  })
})
