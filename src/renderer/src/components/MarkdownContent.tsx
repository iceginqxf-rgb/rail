import React, { useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ChevronRight } from 'lucide-react'
import { stripMarkdownHtmlComments } from '../../../shared/markdown'

type ContentPart =
  | { type: 'markdown'; text: string }
  | { type: 'details'; summary: string; body: string; defaultOpen: boolean }

const DETAILS_REGEX = /<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi

function splitDetailsBlocks(raw: string): ContentPart[] {
  const parts: ContentPart[] = []
  let lastIndex = 0
  DETAILS_REGEX.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = DETAILS_REGEX.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const before = raw.slice(lastIndex, match.index).trim()
      if (before) parts.push({ type: 'markdown', text: before })
    }
    const defaultOpen = Boolean(match[1])
    const summary = match[2].replace(/<[^>]+>/g, '').trim() || 'Details'
    const body = match[3].trim()
    parts.push({ type: 'details', summary, body, defaultOpen })
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < raw.length) {
    const rest = raw.slice(lastIndex).trim()
    if (rest) parts.push({ type: 'markdown', text: rest })
  }

  return parts.length > 0 ? parts : [{ type: 'markdown', text: raw }]
}

function DetailsBlock({
  summary,
  body,
  defaultOpen
}: {
  summary: string
  body: string
  defaultOpen: boolean
}): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen)

  return (
    <div className="my-2.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden min-w-0 max-w-full">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full px-3 py-2 flex items-center gap-2 text-left text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <ChevronRight
          className={`w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-90' : ''
          }`}
        />
        <span className="truncate">{summary}</span>
      </button>

      {open && body && (
        <div className="px-3.5 pb-3 pt-2 border-t border-[var(--border-subtle)] min-w-0 overflow-hidden">
          <MarkdownContent content={body} />
        </div>
      )}
    </div>
  )
}

export function MarkdownContent({ content }: { content: string }): React.ReactElement | null {
  const cleaned = useMemo(() => stripMarkdownHtmlComments(content), [content])
  const parts = useMemo(() => (cleaned.trim() ? splitDetailsBlocks(cleaned) : []), [cleaned])

  if (parts.length === 0) return null

  return (
    <div className="markdown-body min-w-0 max-w-full">
      {parts.map((part, idx) =>
        part.type === 'details' ? (
          <DetailsBlock
            key={`det-${idx}-${part.summary}`}
            summary={part.summary}
            body={part.body}
            defaultOpen={part.defaultOpen}
          />
        ) : (
          <ReactMarkdown
            key={`md-${idx}`}
            remarkPlugins={[remarkGfm]}
            components={{
              table: ({ children }) => (
                <div className="my-3 w-full max-w-full overflow-x-auto rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40">
                  <table className="w-full border-collapse text-[length:var(--fs-sm)] text-left">
                    {children}
                  </table>
                </div>
              ),
              thead: ({ children }) => <thead className="bg-[var(--bg-surface)]">{children}</thead>,
              th: ({ children }) => (
                <th className="px-3 py-2 font-medium text-[var(--text-secondary)] whitespace-nowrap border-b border-r last:border-r-0 border-[var(--border-subtle)]">
                  {children}
                </th>
              ),
              td: ({ children }) => (
                <td className="px-3 py-2 align-top text-[var(--text-primary)] border-b border-r last:border-r-0 border-[var(--border-subtle)]">
                  {children}
                </td>
              ),
              pre: ({ children }) => (
                <pre className="my-2.5 max-w-full overflow-x-auto rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 text-[length:var(--fs-sm)]">
                  {children}
                </pre>
              ),
              a: ({ href, children }) => (
                <a
                  href={href}
                  onClick={(e) => {
                    if (href && (href.startsWith('https://') || href.startsWith('http://'))) {
                      e.preventDefault()
                      void window.rail.openExternal(href)
                    }
                  }}
                  className="text-[var(--accent-text)] hover:underline break-all"
                >
                  {children}
                </a>
              )
            }}
          >
            {part.text}
          </ReactMarkdown>
        )
      )}
    </div>
  )
}
