export interface RequirementMatch {
  requirement: string;
  matchedText: string;
  matchedType: string;
  similarity: number;
}

export interface RankedCandidate {
  resumeId: number;
  score: number;
  matches: RequirementMatch[];
}

export function rankCandidates(perResume: Map<number, RequirementMatch[]>, requirementCount: number): RankedCandidate[] {
  if (requirementCount <= 0) return [];
  return [...perResume.entries()]
    .map(([resumeId, matches]) => ({
      resumeId,
      score: matches.reduce((sum, m) => sum + m.similarity, 0) / requirementCount,
      matches
    }))
    .sort((a, b) => b.score - a.score || a.resumeId - b.resumeId); // deterministic on exact ties
}

// Experiment 1: a skills-list match only counts fully when project/experience text backs it up.
// alpha = weight of the skill-list match; (1 - alpha) = weight of the project/experience evidence.
export function combineSimilarity(skill: number | null, evidence: number | null, alpha: number): number {
  if (alpha < 0 || alpha > 1) throw new Error('alpha must be between 0 and 1');
  return alpha * (skill ?? 0) + (1 - alpha) * (evidence ?? 0);
}