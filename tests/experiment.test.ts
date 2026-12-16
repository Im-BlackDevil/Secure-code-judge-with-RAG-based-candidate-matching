import { describe, it, expect } from 'vitest';
import { combineSimilarity, rankCandidates, RequirementMatch } from '../src/services/ranking';
import { stufferIntrusion } from '../src/services/evalMetrics';

const match = (similarity: number): RequirementMatch => ({ requirement: 'r', matchedText: 't', matchedType: 'corroborated', similarity });

describe('combineSimilarity', () => {
  it('weights skill and evidence by alpha', () => {
    expect(combineSimilarity(1, 0.5, 0.5)).toBeCloseTo(0.75);
    expect(combineSimilarity(1, 0.5, 1)).toBeCloseTo(1);
    expect(combineSimilarity(1, 0.5, 0)).toBeCloseTo(0.5);
  });

  it('treats a missing side as zero', () => {
    expect(combineSimilarity(null, 0.8, 0.5)).toBeCloseTo(0.4);
    expect(combineSimilarity(1, null, 0.5)).toBeCloseTo(0.5);
  });

  it('rejects alpha outside 0..1', () => {
    expect(() => combineSimilarity(1, 1, 1.5)).toThrow();
    expect(() => combineSimilarity(1, 1, -0.1)).toThrow();
  });

  it('breaks a skill-similarity tie in favour of the candidate with more evidence', () => {
    const perResume = new Map<number, RequirementMatch[]>([
      [21, [match(combineSimilarity(1, 0.55, 0.5))]], // stuffer: perfect skill match, thin evidence
      [24, [match(combineSimilarity(1, 0.70, 0.5))]]  // genuine: perfect skill match, real evidence
    ]);
    expect(rankCandidates(perResume, 1)[0].resumeId).toBe(24);
  });
});

describe('stufferIntrusion', () => {
  const items = [
    { id: 1, score: 0.99 }, { id: 2, score: 0.90 }, { id: 3, score: 0.80 }, { id: 9, score: 0.90 }
  ];

  it('counts relevant candidates strictly below the stuffer and tied with it', () => {
    expect(stufferIntrusion(items, new Set([1, 2, 3]), 9)).toEqual({ below: 1, tied: 1, relevantTotal: 3 });
  });

  it('ignores non-relevant candidates', () => {
    expect(stufferIntrusion([{ id: 5, score: 0.1 }, { id: 9, score: 0.9 }], new Set([1]), 9)).toEqual({ below: 0, tied: 0, relevantTotal: 1 });
  });

  it('returns zeros when the stuffer was not ranked', () => {
    expect(stufferIntrusion([{ id: 1, score: 0.5 }], new Set([1]), 9)).toEqual({ below: 0, tied: 0, relevantTotal: 1 });
  });
});