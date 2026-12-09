import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs';
import pool from '../src/db/pool';
import { rankResumesForJob, requirementsForJob } from '../src/services/matching';
import { evaluateRanking, summarise, Scored, RankMetrics } from '../src/services/evalMetrics';

interface LabeledJob { jobId: number; relevant: number[]; note?: string }
interface Labels { candidateResumeIds: number[]; jobs: LabeledJob[] }

const labels: Labels = JSON.parse(fs.readFileSync('evaluation/labels.json', 'utf8'));
const resumeMap: Record<string, number> = JSON.parse(fs.readFileSync('evaluation/resume-id-map.json', 'utf8'));
const codeOf = new Map<number, string>(Object.entries(resumeMap).map(([file, id]) => [id, file.slice(0, 3)]));
const poolIds = new Set(labels.candidateResumeIds);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      console.warn(`  retry ${i}/${attempts - 1} after error: ${(err as Error).message.slice(0, 120)}`);
      await sleep(3000 * i);
    }
  }
}

// Baseline: number of required skills that appear literally (case-insensitive) in the resume text
async function keywordScores(job: any): Promise<Scored[]> {
  const reqs = requirementsForJob(job).map(r => r.toLowerCase());
  const { rows } = await pool.query('SELECT id, raw_text FROM resume_profiles WHERE id = ANY($1)', [labels.candidateResumeIds]);
  return rows.map((r: any) => ({
    id: r.id as number,
    score: reqs.filter(q => (r.raw_text as string).toLowerCase().includes(q)).length
  }));
}

const range = (worst: number | null, best: number | null) =>
  best === null || worst === null ? 'not ranked' : best === worst ? `${best}` : `${best} to ${worst}`;
const fmt = ([worst, best]: [number, number]) => (worst === best ? worst.toFixed(3) : `${worst.toFixed(3)} - ${best.toFixed(3)}`);

function show(title: string, items: Scored[], relevant: Set<number>) {
  const sorted = [...items].sort((a, b) => b.score - a.score || a.id - b.id); // display order only; metrics treat ties as ranges
  console.log(`  ${title}`);
  sorted.slice(0, 5).forEach((it, i) => {
    console.log(`    ${i + 1}. ${codeOf.get(it.id) ?? '?'} (id ${it.id})  score ${it.score.toFixed(4)}${relevant.has(it.id) ? '   <- relevant' : ''}`);
  });
}

async function main() {
  const metrics: Record<'embeddings' | 'keyword', RankMetrics[]> = { embeddings: [], keyword: [] };
  const perJob: any[] = [];

  for (const lj of labels.jobs) {
    const { rows } = await pool.query('SELECT * FROM jobs WHERE id=$1', [lj.jobId]);
    const job = rows[0];
    if (!job) throw new Error(`Job ${lj.jobId} not found in the database`);
    const relevant = new Set(lj.relevant);

    const emb: Scored[] = (await withRetry(() => rankResumesForJob(job)))
      .filter(c => poolIds.has(c.resumeId))
      .map(c => ({ id: c.resumeId, score: c.score }));
    const kw = await keywordScores(job);

    const mEmb = evaluateRanking(emb, relevant);
    const mKw = evaluateRanking(kw, relevant);
    metrics.embeddings.push(mEmb);
    metrics.keyword.push(mKw);

    console.log(`\nJob ${lj.jobId}: ${job.title}  (${lj.note?.slice(0, 3)})`);
    console.log(`  requirements: ${requirementsForJob(job).join(', ')}`);
    console.log(`  relevant: ${lj.relevant.map(id => codeOf.get(id)).join(', ')}`);
    show('embeddings (mean best-match similarity)', emb, relevant);
    show('keyword baseline (required skills found literally)', kw, relevant);
    console.log(`  rank of first relevant candidate -> embeddings: ${range(mEmb.worstRank, mEmb.bestRank)} | keyword: ${range(mKw.worstRank, mKw.bestRank)}`);
    if (mEmb.unranked || mKw.unranked) console.log(`  WARNING: relevant candidates missing from a ranking (embeddings ${mEmb.unranked}, keyword ${mKw.unranked})`);

    perJob.push({
      jobId: lj.jobId, title: job.title, requirements: requirementsForJob(job), relevantResumeIds: lj.relevant,
      embeddings: { metrics: mEmb, scores: [...emb].sort((a, b) => b.score - a.score) },
      keyword: { metrics: mKw, scores: [...kw].sort((a, b) => b.score - a.score) }
    });
  }

  const summary = { embeddings: summarise(metrics.embeddings), keyword: summarise(metrics.keyword) };
  console.log('\n=== Summary (ties reported as a range: worst case - best case) ===');
  console.table({
    embeddings: { 'Hit@1': fmt(summary.embeddings.hit1), 'Hit@3': fmt(summary.embeddings.hit3), MRR: fmt(summary.embeddings.mrr), 'jobs with tie ambiguity': summary.embeddings.jobsWithTieAmbiguity },
    keyword: { 'Hit@1': fmt(summary.keyword.hit1), 'Hit@3': fmt(summary.keyword.hit3), MRR: fmt(summary.keyword.mrr), 'jobs with tie ambiguity': summary.keyword.jobsWithTieAmbiguity }
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = `evaluation/results-${stamp}.json`;
  fs.writeFileSync(out, JSON.stringify({
    runAt: new Date().toISOString(),
    note: 'Embedding model/dimensions as configured in src/services/embeddings.ts at run time. Ties: scores equal to 6 decimals.',
    candidatePool: labels.candidateResumeIds, summary, perJob
  }, null, 2));
  console.log(`\nSaved raw results to ${out}`);
  await pool.end();
}

main().catch(async err => {
  console.error('Evaluation failed:', err);
  await pool.end();
  process.exit(1);
});