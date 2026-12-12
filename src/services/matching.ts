import pool from '../db/pool';
import { embedText, toVectorLiteral } from './embeddings';
import { RankedCandidate, RequirementMatch, rankCandidates, combineSimilarity } from './ranking';

export interface JobRow {
  title: string;
  description: string;
  required_skills: string[] | null;
}

export function requirementsForJob(job: JobRow): string[] {
  return job.required_skills && job.required_skills.length > 0
    ? job.required_skills
    : [`${job.title}. ${job.description}`];
}

export async function rankResumesForJob(job: JobRow): Promise<RankedCandidate[]> {
  const requirements = requirementsForJob(job);
  const vectors = await Promise.all(requirements.map(r => embedText(r)));
  const perResume = new Map<number, RequirementMatch[]>();

  for (let i = 0; i < requirements.length; i++) {
    const rows = await pool.query(
      `SELECT DISTINCT ON (resume_id)
              resume_id, text, entity_type, 1 - (embedding <=> $1) AS similarity
       FROM resume_entities
       ORDER BY resume_id, embedding <=> $1`,
      [toVectorLiteral(vectors[i])]
    );
    for (const row of rows.rows) {
      if (!perResume.has(row.resume_id)) perResume.set(row.resume_id, []);
      perResume.get(row.resume_id)!.push({
        requirement: requirements[i],
        matchedText: row.text,
        matchedType: row.entity_type,
        similarity: Number(row.similarity)
      });
    }
  }
  return rankCandidates(perResume, requirements.length);
}

// Experiment 1. alpha is fixed in advance and must not be tuned on the evaluation set.
export const CORROBORATION_ALPHA = 0.5;

export async function rankResumesForJobCorroborated(job: JobRow, alpha = CORROBORATION_ALPHA): Promise<RankedCandidate[]> {
  const requirements = requirementsForJob(job);
  const vectors = await Promise.all(requirements.map(r => embedText(r)));
  const perResume = new Map<number, RequirementMatch[]>();

  for (let i = 0; i < requirements.length; i++) {
    const rows = await pool.query(
      `SELECT resume_id,
              MAX(CASE WHEN entity_type = 'skill'  THEN 1 - (embedding <=> $1) END) AS skill_sim,
              MAX(CASE WHEN entity_type <> 'skill' THEN 1 - (embedding <=> $1) END) AS evidence_sim
       FROM resume_entities
       GROUP BY resume_id`,
      [toVectorLiteral(vectors[i])]
    );
    for (const row of rows.rows) {
      const skill = row.skill_sim === null ? null : Number(row.skill_sim);
      const evidence = row.evidence_sim === null ? null : Number(row.evidence_sim);
      if (!perResume.has(row.resume_id)) perResume.set(row.resume_id, []);
      perResume.get(row.resume_id)!.push({
        requirement: requirements[i],
        matchedText: `skill ${skill === null ? 'n/a' : skill.toFixed(3)} | evidence ${evidence === null ? 'n/a' : evidence.toFixed(3)}`,
        matchedType: 'corroborated',
        similarity: combineSimilarity(skill, evidence, alpha)
      });
    }
  }
  return rankCandidates(perResume, requirements.length);
}