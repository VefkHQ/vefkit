/** Plain Levenshtein edit distance (insert, delete, substitute) — no dependency. */
function editDistance(a: string, b: string): number {
  // prev[j] is the distance between a[0..i-1] and b[0..j-1] for the previous row.
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[b.length]!;
}

/**
 * The candidate closest to `input` by edit distance, or undefined when nothing
 * is close enough to be worth a hint. "Close" means at most two edits, or at
 * most a third of the typed length for longer inputs; `maxEdits` sets another
 * limit. When none is, a name cut short ("claude" for "claude-code") gives the
 * only candidate that starts with it. Ties keep the first
 * candidate, and the result is always one of the given candidates.
 */
export function closest(
  input: string,
  candidates: readonly string[],
  maxEdits = Math.max(2, input.length / 3),
): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(input, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  if (best === undefined) return undefined;
  if (bestDistance <= maxEdits) return best;
  const longer = input.length >= 3 ? candidates.filter((candidate) => candidate.startsWith(input)) : [];
  return longer.length === 1 ? longer[0] : undefined;
}
