import React from 'react';
import { marked, type MarkedToken, type Token, type Tokens } from 'marked';

interface MarkdownViewProps {
  text: string;
  variant?: 'prompt' | 'reply';
  onTaskClick?: (taskId: string) => void;
  onLinkClick?: (url: string) => void;
}

function validUrl(value: string) {
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\p{Cc}\\<>"`]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
  } catch {
    return false;
  }
}

const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

// Older transcripts put flush-left notes between numbered steps. Only
// combine adjacent list tokens; a blank line produces a separate space token.
function joinSteps(tokens: Token[]) {
  const result: MarkedToken[] = [];
  for (const token of tokens as MarkedToken[]) {
    const notes = result.at(-1);
    const steps = result.at(-2);
    if (token.type === 'list' && token.ordered && notes?.type === 'list' && !notes.ordered &&
        steps?.type === 'list' && steps.ordered) {
      steps.items.at(-1)!.tokens.push(notes);
      steps.items.push(...token.items);
      result.pop();
    } else {
      result.push(token);
    }
  }
  return result;
}

export function MarkdownView({ text, variant = 'reply', onTaskClick, onLinkClick }: MarkdownViewProps) {
  const tokens = marked.lexer(text, { gfm: true, breaks: true });

  function render(input: Token[], inLink = false, depth = 0): React.ReactNode[] {
    const children = (items: Token[]) => render(items, inLink, depth);
    return joinSteps(input).map((token, key, siblings) => {
      switch (token.type) {
        case 'space':
        case 'def':
          return null;
        case 'text':
          return token.tokens ? children(token.tokens) : token.text;
        case 'escape':
        case 'html':
        case 'image':
          return token.raw;
        case 'paragraph':
          return <p key={key} className="ws-md-p">{children(token.tokens)}</p>;
        case 'heading': {
          const Heading = headings[token.depth - 1];
          return <Heading key={key} className={`ws-md-h ws-md-${Heading}`}>{children(token.tokens)}</Heading>;
        }
        case 'strong':
        case 'em':
        case 'del':
        case 'blockquote': {
          const Tag = token.type;
          return <Tag key={key}>{children(token.tokens)}</Tag>;
        }
        case 'br':
          return <br key={key} />;
        case 'hr':
          return <hr key={key} />;
        case 'link': {
          const { href } = token;
          // Do not activate a partial GFM autolink inside a malformed destination.
          if (inLink || !validUrl(href) || (token.autolink && siblings[key - 1]?.raw.endsWith(']('))) {
            return token.raw;
          }
          const label = render(token.tokens, true, depth);
          if (!onLinkClick) return <React.Fragment key={key}>{label}</React.Fragment>;
          return (
            <a key={key} href={href} className="ws-link" onClick={(event) => {
              event.preventDefault();
              onLinkClick(href);
            }}>{label}</a>
          );
        }
        case 'codespan': {
          const code = token.text;
          if (!inLink && onTaskClick && /^(?:TASK|MILE)-[1-9][0-9]*$/.test(code)) {
            return <button key={key} type="button" className="ws-inline-task" onClick={() => onTaskClick(code)}>{code}</button>;
          }
          return <code key={key} className="ws-inline-code">{code}</code>;
        }
        case 'code':
          if (variant !== 'prompt' && token.lang === 'json' && token.text.includes('"whatWasImplemented"')) return null;
          return <pre key={key} className="ws-pre"><code>{token.text}</code></pre>;
        case 'list': {
          const Tag = token.ordered ? 'ol' : 'ul';
          return (
            <Tag key={key} start={token.ordered ? Number(token.start) : undefined}
              className={`ws-md-${Tag}${depth ? ' ws-md-sub' : ''}`}>
              {render(token.items, inLink, depth + 1)}
            </Tag>
          );
        }
        case 'list_item':
          return <li key={key}>{children(token.tokens)}</li>;
        case 'checkbox':
          return <input key={key} type="checkbox" checked={token.checked} disabled />;
        case 'table': {
          const cells = (row: Tokens.TableCell[]) => row.map((cell, i) => {
            const Cell = cell.header ? 'th' : 'td';
            return <Cell key={i} style={{ textAlign: cell.align ?? undefined }}>{children(cell.tokens)}</Cell>;
          });
          return (
            <div key={key} className="ws-md-table-wrap">
              <table>
                <thead><tr>{cells(token.header)}</tr></thead>
                <tbody>{token.rows.map((row, i) => <tr key={i}>{cells(row)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
      }
    });
  }

  return <div className="ws-md">{render(tokens)}</div>;
}
