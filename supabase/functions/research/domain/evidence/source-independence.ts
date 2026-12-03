import { wordShingles } from "./text-normalize.ts";

export const SHINGLE_OVERLAP_THRESHOLD = 0.8;

export interface SourceEvidenceInput {
  readonly sourceId: string;
  readonly contentHash: string;
  readonly canonicalUrl: string;
  /** Extracted content of the source, when available. */
  readonly content?: string | null;
  /** Excerpts of this source that support the finding. */
  readonly excerpts: readonly string[];
}

/** |A∩B| / min(|A|,|B|); an empty set never overlaps. */
function containment(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const shingle of small) if (large.has(shingle)) shared += 1;
  return shared / small.size;
}

function excerptsOverlap(
  a: readonly ReadonlySet<string>[],
  b: readonly ReadonlySet<string>[],
): boolean {
  return a.some((left) => b.some((right) => containment(left, right) >= SHINGLE_OVERLAP_THRESHOLD));
}

function mentionsUrl(content: string | null | undefined, url: string): boolean {
  return url !== "" && content != null && content.includes(url);
}

/**
 * Groups sources that count as one origin (Requirement 14 criterion 6, D10):
 * equal content hash, excerpt shingle containment >= 0.8, or content that
 * contains another source's canonical URL. Groups are transitive. Returns
 * source ids, ordered by first appearance in the input.
 */
export function dependentGroups(sources: readonly SourceEvidenceInput[]): string[][] {
  const parent = sources.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    parent[index] = root;
    return root;
  };
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
  };

  const shingles = sources.map((source) => source.excerpts.map((excerpt) => wordShingles(excerpt)));

  for (let i = 0; i < sources.length; i += 1) {
    for (let j = i + 1; j < sources.length; j += 1) {
      const a = sources[i] as SourceEvidenceInput;
      const b = sources[j] as SourceEvidenceInput;
      if (
        (a.contentHash !== "" && a.contentHash === b.contentHash) ||
        excerptsOverlap(shingles[i] as never, shingles[j] as never) ||
        mentionsUrl(a.content, b.canonicalUrl) ||
        mentionsUrl(b.content, a.canonicalUrl)
      ) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, string[]>();
  sources.forEach((source, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(source.sourceId);
    else groups.set(root, [source.sourceId]);
  });
  return [...groups.values()];
}

export function independentSourceCount(sources: readonly SourceEvidenceInput[]): number {
  return dependentGroups(sources).length;
}
