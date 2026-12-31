/**
 * Pure, zero-Node helpers for stripping machine-oriented raw Handoff JSON
 * from human-facing assistant/receipt text. Shared between the Vite UI bundle
 * and the node --test suite.
 */

const HANDOFF_NOTE_RE = /^\s*Handoff written to\s+`?\/.*handoffs\/.*\.json`?\.?\s*$/i;

/**
 * Remove "Handoff written to ..." boilerplate status lines (same pattern the
 * session UI has always cleaned via `cleanAssistantText`).
 */
export function stripHandoffNotes(text: string): string {
  return text
    .split('\n')
    .filter((ln) => !HANDOFF_NOTE_RE.test(ln))
    .join('\n')
    .trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True when `value` looks like a Handoff envelope: a top-level object with a
 * `successState` field and a `handoff` field that is an object.
 */
export function isHandoffEnvelope(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  if (typeof value.successState !== 'string') return false;
  return isPlainObject(value.handoff);
}

/**
 * Scan `text` for balanced `{...}` starting at `start` (which must be the
 * index of `{`). Returns the index one past the matching `}` or -1 when the
 * braces never balance (unterminated / not JSON-shaped).
 *
 * Only `{` and `}` adjust depth; `[`/`]` are ignored because the envelope
 * check only cares about the outer object and JSON strings are handled by
 * the `inString`/`escape` state machine.
 */
function scanBalancedJson(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/**
 * Try `JSON.parse` on `candidate`; on failure, retry after stripping a single
 * layer of surrounding markdown fences (```json / ```). Returns the parsed
 * value or null.
 */
function tryParseJsonish(candidate: string): unknown {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // ignore
  }
  const fence = /^```[A-Za-z]*\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  if (fence) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Remove fenced code blocks (```json / ``` / ```typescript / ...) whose
 * payload parses to a Handoff envelope. Returns the text with those blocks
 * removed and surrounding blank lines collapsed.
 */
function stripFencedHandoffBlocks(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      // Collect the fenced block (opening fence -> closing fence or EOF).
      const fenceLines: string[] = [line];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        fenceLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        fenceLines.push(lines[i]); // closing fence
        i += 1;
      }
      const payload = fenceLines.slice(1, -1).join('\n');
      const parsed = tryParseJsonish(payload);
      if (isHandoffEnvelope(parsed)) {
        continue; // drop the whole fenced block
      }
      out.push(...fenceLines);
      continue;
    }
    out.push(line);
    i += 1;
  }
  return out.join('\n');
}

/**
 * Remove bare top-level JSON objects that parse to a Handoff envelope.
 *
 * A "bare" object is one that starts at the beginning of a line (only
 * whitespace before it) and whose balanced `{...}` span ends at the end of a
 * line (only whitespace/newline after it). This keeps inline JSON mentions
 * inside prose (e.g. `see {"successState": ...}`) untouched.
 *
 * Handles both pretty-printed multiline JSON and single-line JSON.
 */
function stripBareHandoffObjects(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const startMatch = /^(\s*)\{/.exec(line);
    if (!startMatch) {
      out.push(line);
      i += 1;
      continue;
    }

    // Candidate region: from this `{` through balanced `}`.
    const regionStartOffset = startMatch[1].length; // index of `{` within line
    // Accumulate lines until the balanced span closes.
    let acc = line;
    let cursor = i;
    let joined: { text: string; endLine: number; endCol: number } | null = null;
    while (cursor < lines.length) {
      const end = scanBalancedJson(acc, regionStartOffset);
      if (end >= 0) {
        joined = { text: acc, endLine: cursor, endCol: end };
        break;
      }
      cursor += 1;
      if (cursor < lines.length) acc += '\n' + lines[cursor];
    }

    if (!joined) {
      // Unterminated brace: not JSON, keep as-is.
      out.push(line);
      i += 1;
      continue;
    }

    const { text: regionText, endLine: eLine, endCol: eCol } = joined;
    // The char right after the balanced `}` must be end-of-line/whitespace.
    const after = regionText.slice(eCol);
    if (!/^\s*$/.test(after)) {
      // Trailing content on the same line -> inline JSON, keep.
      out.push(line);
      i += 1;
      continue;
    }

    // Also require nothing but whitespace before the `{` on its line — already
    // guaranteed by startMatch (indent only).

    const candidate = regionText.slice(regionStartOffset, eCol);
    const parsed = tryParseJsonish(candidate);
    if (isHandoffEnvelope(parsed)) {
      // Drop lines regionStart..eLine inclusive.
      i = eLine + 1;
      continue;
    }

    // Not a handoff envelope: emit the region untouched and continue after it.
    for (let k = i; k <= eLine; k += 1) {
      out.push(lines[k]);
    }
    i = eLine + 1;
  }
  return out.join('\n');
}

/**
 * Collapse runs of 3+ newlines down to 2 and trim the result.
 */
function collapseBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Strip machine-oriented raw Handoff JSON from human-facing text.
 *
 * Order of operations:
 *  1. Drop "Handoff written to ..." boilerplate lines.
 *  2. Drop fenced code blocks whose payload is a Handoff envelope.
 *  3. Drop bare top-level JSON objects that are Handoff envelopes
 *     (pretty-printed multiline or single-line).
 *  4. Collapse 3+ newlines to 2 and trim.
 *
 * Returns "" when the entire input was raw Handoff JSON / boilerplate.
 */
export function stripRawHandoffJson(text: string): string {
  if (!text) return '';
  let out = stripHandoffNotes(text);
  out = stripFencedHandoffBlocks(out);
  out = stripBareHandoffObjects(out);
  out = collapseBlankLines(out);
  return out;
}
