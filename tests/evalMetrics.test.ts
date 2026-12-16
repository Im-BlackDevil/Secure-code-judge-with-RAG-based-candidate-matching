import { describe, it, expect } from 'vitest';
import { evaluateRanking, summarise } from '../src/services/evalMetrics';

const items = (...pairs: [number, number][]) => pairs.map(([id, score]) => ({ id, score }));

describe('evaluateRanking', () => {
  it('handles a clean ranking with no ties', () => {
    const m = evaluateRanking(items([1, 0.9], [2, 0.8], [3, 0.7]), new Set([2]));
    expect([m.bestRank, m.worstRank, m.tiedGroupSize]).toEqual([2, 2, 1]);
    expect(m.hit1).toEqual([0, 0]);
    expect(m.hit3).toEqual([1, 1]);
    expect(m.rr).toEqual([0.5, 0.5]);
  });

  it('reports a tie as a range instead of picking a winner by id', () => {
    const m = evaluateRanking(items([1, 1], [2, 1], [3, 1], [4, 0.5]), new Set([3]));
    expect([m.bestRank, m.worstRank, m.tiedGroupSize]).toEqual([1, 3, 3]);
    expect(m.hit1).toEqual([0, 1]);
    expect(m.hit3).toEqual([1, 1]);
    expect(m.rr[1]).toBe(1);
    expect(m.rr[0]).toBeCloseTo(1 / 3);
  });

  it('has no ambiguity when every tied candidate is relevant', () => {
    const m = evaluateRanking(items([1, 1], [2, 1], [3, 1]), new Set([1, 2, 3]));
    expect([m.bestRank, m.worstRank]).toEqual([1, 1]);
    expect(m.hit1).toEqual([1, 1]);
  });

  it('counts candidates in earlier groups before the relevant one', () => {
    const m = evaluateRanking(items([5, 0.9], [6, 0.9], [7, 0.8]), new Set([7]));
    expect([m.bestRank, m.worstRank]).toEqual([3, 3]);
  });

  it('handles a tie group in the middle of the ranking', () => {
    const m = evaluateRanking(items([1, 0.9], [2, 0.8], [3, 0.8], [4, 0.8]), new Set([3]));
    expect([m.bestRank, m.worstRank, m.tiedGroupSize]).toEqual([2, 4, 3]);
    expect(m.hit3).toEqual([0, 1]);
  });

  it('treats scores that agree to 6 decimals as tied', () => {
    const m = evaluateRanking(items([1, 0.99999999], [2, 1.0]), new Set([2]));
    expect(m.tiedGroupSize).toBe(2);
    expect([m.bestRank, m.worstRank]).toEqual([1, 2]);
  });

  it('reports relevant candidates that never appeared in the ranking', () => {
    const m = evaluateRanking(items([1, 0.5]), new Set([9]));
    expect(m.bestRank).toBeNull();
    expect(m.unranked).toBe(1);
    expect(m.rr).toEqual([0, 0]);
  });
});

describe('summarise', () => {
  it('averages worst and best cases across jobs and counts tie-ambiguous jobs', () => {
    const a = evaluateRanking(items([1, 1], [2, 1], [3, 0.5]), new Set([2])); // best 1, worst 2
    const b = evaluateRanking(items([1, 0.9], [2, 0.8]), new Set([1]));       // 1 / 1
    const s = summarise([a, b]);
    expect(s.hit1).toEqual([0.5, 1]);
    expect(s.mrr[0]).toBeCloseTo((0.5 + 1) / 2);
    expect(s.mrr[1]).toBeCloseTo(1);
    expect(s.jobsWithTieAmbiguity).toBe(1);
  });
});