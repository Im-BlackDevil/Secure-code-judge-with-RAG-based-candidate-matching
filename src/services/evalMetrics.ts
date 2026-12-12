export interface Scored {
  id: number;
  score: number;
}

export interface RankMetrics {
  bestRank: number | null;   // rank of the first relevant candidate if ties break in its favour
  worstRank: number | null;  // rank of the first relevant candidate if ties break against it
  tiedGroupSize: number;     // size of the tie group holding the first relevant candidate (1 = no tie)
  hit1: [number, number];    // [worst case, best case]
  hit3: [number, number];
  rr: [number, number];      // reciprocal rank [worst case, best case]
  unranked: number;          // relevant candidates that never appeared in the ranking
}

// Scores that agree to `precision` decimals count as tied. Ties are reported as a range
// instead of being resolved by an arbitrary order (such as resume id).
export function evaluateRanking(items: Scored[], relevant: Set<number>, precision = 6): RankMetrics {
  const keyed = items.map(i => ({ id: i.id, key: Number(i.score.toFixed(precision)) }));
  const present = new Set(keyed.map(i => i.id));
  const unranked = [...relevant].filter(id => !present.has(id)).length;

  const groups = new Map<number, number[]>();
  for (const it of keyed) {
    if (!groups.has(it.key)) groups.set(it.key, []);
    groups.get(it.key)!.push(it.id);
  }
  const ordered = [...groups.entries()].sort((a, b) => b[0] - a[0]);

  let before = 0;
  for (const [, ids] of ordered) {
    const r = ids.filter(id => relevant.has(id)).length;
    if (r > 0) {
      const k = ids.length - r;
      const bestRank = before + 1;
      const worstRank = before + k + 1;
      return {
        bestRank,
        worstRank,
        tiedGroupSize: ids.length,
        hit1: [worstRank === 1 ? 1 : 0, bestRank === 1 ? 1 : 0],
        hit3: [worstRank <= 3 ? 1 : 0, bestRank <= 3 ? 1 : 0],
        rr: [1 / worstRank, 1 / bestRank],
        unranked
      };
    }
    before += ids.length;
  }
  return { bestRank: null, worstRank: null, tiedGroupSize: 0, hit1: [0, 0], hit3: [0, 0], rr: [0, 0], unranked };
}

export interface Summary {
  hit1: [number, number];
  hit3: [number, number];
  mrr: [number, number];
  jobsWithTieAmbiguity: number;
}

// Means across jobs, as [worst case, best case]
export function summarise(list: RankMetrics[]): Summary {
  const n = list.length;
  const mean = (f: (m: RankMetrics) => number) => list.reduce((s, m) => s + f(m), 0) / n;
  return {
    hit1: [mean(m => m.hit1[0]), mean(m => m.hit1[1])],
    hit3: [mean(m => m.hit3[0]), mean(m => m.hit3[1])],
    mrr: [mean(m => m.rr[0]), mean(m => m.rr[1])],
    jobsWithTieAmbiguity: list.filter(m => m.bestRank !== null && m.bestRank !== m.worstRank).length
  };
}

export interface Intrusion {
  below: number;         // relevant candidates scoring strictly below the stuffer
  tied: number;          // relevant candidates tied with the stuffer (equal to `precision` decimals)
  relevantTotal: number;
}

// How badly a known non-relevant candidate (the keyword stuffer) intrudes among the relevant ones.
export function stufferIntrusion(items: Scored[], relevant: Set<number>, stufferId: number, precision = 6): Intrusion {
  const key = (s: number) => Number(s.toFixed(precision));
  const stuffer = items.find(i => i.id === stufferId);
  if (!stuffer) return { below: 0, tied: 0, relevantTotal: relevant.size };
  const sk = key(stuffer.score);
  let below = 0;
  let tied = 0;
  for (const it of items) {
    if (!relevant.has(it.id)) continue;
    const k = key(it.score);
    if (k < sk) below++;
    else if (k === sk) tied++;
  }
  return { below, tied, relevantTotal: relevant.size };
}