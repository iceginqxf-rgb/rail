import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface LocalCompletionHint {
  kind: 'issue' | 'pr' | 'pr-merge'
  repo: string
  number: number | null
}

function parseHint(value: string): LocalCompletionHint | null {
  const match = /^(issue|pr|pr-merge)\t([a-z\d_.-]+\/[a-z\d_.-]+)\t(\d{1,10}|-)\n$/i.exec(value)
  if (!match || match[2].split('/').some((name) => name === '.' || name === '..')) return null
  return {
    kind: match[1] as LocalCompletionHint['kind'],
    repo: match[2].toLowerCase(),
    number: match[3] === '-' ? null : Number(match[3])
  }
}

export function consumeLocalCompletionHints(
  consume: (hints: LocalCompletionHint[]) => void,
  homeDir = homedir()
): void {
  const root = join(homeDir, '.rail', 'refresh-hints')
  let names: string[]
  try {
    if (!lstatSync(root).isDirectory()) return
    names = readdirSync(root, { withFileTypes: true })
      .filter((file) => file.isFile() && /^hint-[a-zA-Z0-9]{6}$/.test(file.name))
      .slice(0, 128).map((file) => file.name)
  } catch {
    return
  }

  const hints: LocalCompletionHint[] = []
  const processed: string[] = []
  for (const name of names) {
    const path = join(root, name)
    try {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile()) continue
        if (stat.size <= 256) {
          const bytes = Buffer.alloc(256)
          const size = readSync(fd, bytes, 0, bytes.length, 0)
          const hint = parseHint(bytes.subarray(0, size).toString('utf8'))
          if (hint) hints.push(hint)
        }
        processed.push(path)
      } finally {
        closeSync(fd)
      }
    } catch {
      // Ignore files that changed after the listing.
    }
  }
  if (hints.length) consume(hints)
  for (const path of processed) {
    try { unlinkSync(path) } catch { /* Another reader may have removed it. */ }
  }
}
