import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { directory, documents, project, type SearchDocument, type SearchKind } from './documents.js';
import { features, scores, type EmbeddingProvider, type Features } from './ranking.js';

export { SEARCH_KINDS, type SearchKind } from './documents.js';
export { tokenize, type EmbeddingProvider } from './ranking.js';

export interface SearchOptions {
  workspaceRoot: string;
  query: string;
  limit?: number;
  kinds?: SearchKind[];
  rebuild?: boolean;
  provider?: EmbeddingProvider;
}

export interface SearchHit extends Omit<SearchDocument, 'text'> {
  snippet: string;
  score: number;
  nextAction: 'read_task' | 'list_workers' | '查看 artifactPath';
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
type Index = Record<string, Features>;

// The cache never supplies references, permissions or snippets. Reuse features only for
// the exact visible text in the current project, task source and model version.
function readCache(file: string, key: string): Index | undefined {
  try {
    if (!directory(path.dirname(file)) || !fs.lstatSync(file).isFile()) return;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cache.key === key && cache.index && cache.checksum === digest(JSON.stringify(cache.index))) {
      return cache.index;
    }
  } catch {
    // Missing or damaged cache: rebuild from the records below.
  }
}

function writeJsonAtomic(file: string, key: string, index: Index) {
  const dir = path.dirname(file);
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!directory(dir)) return;
    const checksum = digest(JSON.stringify(index));
    fs.writeFileSync(tmp, JSON.stringify({ key, checksum, index }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    // A read-only checkout can still serve this query.
    if (directory(dir)) fs.rmSync(tmp, { force: true });
  }
}

function snippet(text: string, query: string, terms: string[]) {
  const lower = text.toLowerCase();
  let pos = lower.indexOf(query.toLowerCase());
  if (pos < 0) {
    for (const term of terms) {
      pos = lower.indexOf(term);
      if (pos >= 0) break;
    }
  }
  let start = Math.max(0, pos - 48);
  if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start--;
  return (start ? '…' : '') + Array.from(text.slice(start, start + 400)).slice(0, 180).join('').replace(/\s+/g, ' ');
}

export async function searchWorkstream(options: SearchOptions): Promise<SearchHit[]> {
  const { workspaceRoot, provider, rebuild, kinds } = options;
  const query = options.query.trim();
  const current = project(workspaceRoot);
  if (!current || !query) return [];
  const { root, source } = current;
  const file = path.join(root, 'cache', 'search-index.json');
  const key = digest(JSON.stringify([1, root, source, provider ? provider.cacheKey : null]));
  const persist = !provider || !!provider.cacheKey;
  const cached = persist && !rebuild ? readCache(file, key) : undefined;
  const index: Index = {};
  const docs = documents(current);
  const corpus: Features[] = [];
  const selected: SearchDocument[] = [];
  let changed = !cached;
  for (const doc of docs) {
    const id = digest(doc.text);
    if (!cached?.[id]) changed = true;
    index[id] ??= cached?.[id] ?? await features(doc.text, provider);
    if (kinds?.length && !kinds.includes(doc.kind)) continue;
    selected.push(doc);
    corpus.push(index[id]);
  }
  const input = await features(query, provider);
  const latest = project(workspaceRoot);
  if (latest?.root !== root || latest.source !== source) return [];
  if (persist && (changed || Object.keys(index).length !== Object.keys(cached ?? {}).length)) {
    writeJsonAtomic(file, key, index);
  }

  const rank = scores(input, corpus, !!provider);
  const terms = Object.keys(input.counts).sort((a, b) => b.length - a.length);
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const limit = Math.max(1, Math.min(20, options.limit ?? 8));
  const order = rank.map((_, i) => i).filter(i => rank[i] > 0).sort((a, b) => rank[b] - rank[a]);
  for (const i of order) {
    const { text, ...ref } = selected[i];
    const id = JSON.stringify([ref.kind, ref.taskId, ref.workerId, ref.artifactPath, text]);
    if (seen.has(id)) continue;
    seen.add(id);
    hits.push({
      ...ref, score: Number(rank[i].toFixed(6)), snippet: snippet(text, query, terms),
      nextAction: ref.kind === 'handoff' ? 'list_workers' : ref.artifactPath ? '查看 artifactPath' : 'read_task',
    });
    if (hits.length >= limit) break;
  }
  return hits;
}
