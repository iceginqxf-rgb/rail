export interface EmbeddingProvider {
  /** Include the model version. Omit to disable persistent reuse. */
  readonly cacheKey?: string;
  embed(text: string): readonly number[] | Promise<readonly number[]>;
}

export function tokenize(text: string) {
  const terms: string[] = [];
  for (const [word] of text.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}+|[^\P{L}\p{Script=Han}]+|\p{N}+/gu)) {
    if (!/\p{Script=Han}/u.test(word)) {
      terms.push(word);
      continue;
    }
    let previous = '';
    for (const char of word) {
      terms.push(char);
      if (previous) terms.push(previous + char);
      previous = char;
    }
  }
  return terms;
}

export interface Features {
  counts: Record<string, number>;
  length: number;
  vector: readonly number[];
}

function hashedVector(counts: Record<string, number>) {
  const vector = Array<number>(256).fill(0);
  for (const [term, count] of Object.entries(counts)) {
    let hash = 2166136261;
    for (let i = 0; i < term.length; i++) hash = Math.imul(hash ^ term.charCodeAt(i), 16777619);
    vector[hash & 255] += Math.sign(hash) * Math.sqrt(count);
  }
  return vector;
}

export async function features(text: string, provider?: EmbeddingProvider): Promise<Features> {
  const tokens = tokenize(text);
  const counts: Record<string, number> = Object.create(null);
  for (const term of tokens) counts[term] = (counts[term] ?? 0) + 1;
  const vector = provider ? await provider.embed(text) : hashedVector(counts);
  if (!vector.length || !vector.every(Number.isFinite)) throw new Error('无效的嵌入向量。');
  return { counts, length: tokens.length, vector };
}

function cosine(a: readonly number[], b: readonly number[]) {
  if (a.length !== b.length) throw new Error('嵌入向量维数不一致。');
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export function scores(query: Features, corpus: Features[], semantic: boolean) {
  const n = corpus.length;
  const average = corpus.reduce((sum, doc) => sum + doc.length, 0) / n || 1;
  const idf = Object.keys(query.counts).map(term => {
    const df = corpus.filter(doc => Object.hasOwn(doc.counts, term)).length;
    return { term, weight: Math.log1p((n - df + 0.5) / (df + 0.5)) };
  });
  return corpus.map(doc => {
    const k1 = 1.2, b = 0.75;
    const norm = k1 * (1 - b + b * doc.length / average);
    let bm25 = 0;
    for (const { term, weight } of idf) {
      if (!Object.hasOwn(doc.counts, term)) continue;
      const tf = doc.counts[term];
      bm25 += weight * (tf * (k1 + 1)) / (tf + norm);
    }
    // Hash collisions alone are not evidence. A semantic provider can match without shared terms.
    if (!semantic && !bm25) return 0;
    return 0.7 * bm25 / (1 + bm25) + 0.3 * Math.max(0, cosine(query.vector, doc.vector));
  });
}
