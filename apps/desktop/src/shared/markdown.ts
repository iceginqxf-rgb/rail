/**
 * Strip HTML comments (`<!-- ... -->`) from Markdown outside fenced code blocks
 * and inline code spans so hidden metadata such as `<!-- rail:agent ... -->`
 * does not render as literal text in `react-markdown`.
 */
export function stripMarkdownHtmlComments(raw: string): string {
  if (!raw || !raw.includes('<!--')) return raw

  const src = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw
  let out = ''
  let i = 0
  let removedAny = false

  while (i < src.length) {
    const atLineStart = i === 0 || src[i - 1] === '\n'

    // 1. Fenced code blocks (``` or ~~~ with 0-3 leading spaces)
    if (atLineStart) {
      const fenceMatch = src.slice(i).match(/^( {0,3})(`{3,}|~{3,})([^\n]*)/)
      if (fenceMatch) {
        const fence = fenceMatch[2]
        const fenceChar = fence[0]
        const fenceLen = fence.length
        const info = fenceMatch[3]

        // CommonMark: backtick fence info strings cannot contain backticks
        if (!(fenceChar === '`' && info.includes('`'))) {
          let lineEnd = src.indexOf('\n', i)
          if (lineEnd === -1) {
            out += src.slice(i)
            break
          }
          out += src.slice(i, lineEnd + 1)
          i = lineEnd + 1

          const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`)
          while (i < src.length) {
            lineEnd = src.indexOf('\n', i)
            const nextIdx = lineEnd === -1 ? src.length : lineEnd + 1
            const lineContent = src.slice(i, lineEnd === -1 ? src.length : lineEnd)
            out += src.slice(i, nextIdx)
            i = nextIdx
            if (closeRe.test(lineContent)) {
              break
            }
          }
          continue
        }
      }
    }

    // 2. Inline code spans (exact matching backtick run)
    if (src[i] === '`') {
      let tickLen = 0
      while (i + tickLen < src.length && src[i + tickLen] === '`') {
        tickLen += 1
      }
      let search = i + tickLen
      let closedAt = -1
      while (search < src.length) {
        const nextTick = src.indexOf('`', search)
        if (nextTick === -1) break
        let runLen = 0
        while (nextTick + runLen < src.length && src[nextTick + runLen] === '`') {
          runLen += 1
        }
        if (runLen === tickLen) {
          closedAt = nextTick + runLen
          break
        }
        search = nextTick + runLen
      }
      if (closedAt !== -1) {
        out += src.slice(i, closedAt)
        i = closedAt
      } else {
        out += src.slice(i, i + tickLen)
        i += tickLen
      }
      continue
    }

    // 3. HTML comment outside code
    if (src.startsWith('<!--', i)) {
      const closeIdx = src.indexOf('-->', i + 4)
      if (closeIdx === -1) {
        out += '<!--'
        i += 4
        continue
      }

      removedAny = true
      const afterClose = closeIdx + 3
      const lastNl = out.lastIndexOf('\n')
      const beforeOnLine = out.slice(lastNl + 1)
      const onlyWsBefore = /^[ \t]*$/.test(beforeOnLine)

      let afterWs = afterClose
      while (afterWs < src.length && (src[afterWs] === ' ' || src[afterWs] === '\t')) {
        afterWs += 1
      }
      const atLineEndAfter = afterWs >= src.length || src[afterWs] === '\n'

      if (onlyWsBefore && atLineEndAfter) {
        out = out.slice(0, lastNl + 1)
        if (afterWs < src.length && src[afterWs] === '\n') {
          i = afterWs + 1
          if (out.endsWith('\n\n') && i < src.length && src[i] === '\n') {
            i += 1
          }
        } else {
          i = afterWs
        }
      } else {
        i = afterClose
      }
      continue
    }

    out += src[i]
    i += 1
  }

  if (!removedAny) return raw
  if (!out.trim()) return ''
  return out.replace(/^\n+/, '').replace(/\n+$/, '')
}
