import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs';
import pool from '../src/db/pool';
import { rankResumesForJob, rankResumesForJobCorroborated, requirementsForJob } from '../src/services/matching';
import { evaluateRanking, summarise, stufferIntrusion, Scored, RankMetrics, Intrusion } from '../src/services/evalMetrics';

interface LabeledJob { jobId: number; relevant: number[]; note?: string }
interface Labels { candidateResumeIds: number[]; jobs: LabeledJob[] }

type Method = 'embeddings' | 'corroborated' | 'keyword';
const METHODS: Method[] = ['embeddings', 'corroborated', 'keyword'];
const TITLE: Record<Method, string> = {
  embeddings: 'embeddings (run 1 method: best match of any entity type)',
  corroborated: 'corroborated (0.5 x skill match + 0.5 x project/experience evidence)',
  keyword: 'keyword baseline (required skills found literally)'
};

const labels: Labels = JSON.parse(fs.readFileSync('evaluation/labels.json', 'utf8'));
const resumeMap: Record<string, number> = JSON.parse(fs.readFileSync('evaluation/resume-id-map.json', 'utf8'));
const codeOf = new Map<number, string>(Object.entries(resumeMap).map(([file, id]) => [id, file.slice(0, 3)]));
const stufferId = Object.entries(resumeMap).find(([file]) => file.startsWith('C08'))![1];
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

async function scoresFor(method: Method, job: any): Promise<Scored[]> {
  if (method === 'keyword') return keywordScores(job);
  const ranked = await withRetry(() => (method === 'embeddings' ? rankResumesForJob(job) : rankResumesForJobCorroborated(job)));
  return ranked.filter(c => poolIds.has(c.resumeId)).map(c => ({ id: c.resumeId, score: c.score }));
}

const range = (worst: number | null, best: number | null) =>
  best === null || worst === null ? 'not ranked' : best === worst ? `${best}` : `${best} to ${worst}`;
const fmt = ([worst, best]: [number, number]) => (worst === best ? worst.toFixed(3) : `${worst.toFixed(3)} - ${best.toFixed(3)}`);

function show(method: Method, items: Scored[], relevant: Set<number>) {
  const sorted = [...items].sort((a, b) => b.score - a.score || a.id - b.id); // display order only; metrics treat ties as ranges
  console.log(`  ${TITLE[method]}`);
  sorted.slice(0, 5).forEach((it, i) => {
    const tag = relevant.has(it.id) ? '   <- relevant' : it.id === stufferId ? '   <- STUFFER (C08)' : '';
    console.log(`    ${i + 1}. ${codeOf.get(it.id) ?? '?'} (id ${it.id})  score ${it.score.toFixed(4)}${tag}`);
  });
}

async function main() {
  const metrics = { embeddings: [], corroborated: [], keyword: [] } as Record<Method, RankMetrics[]>;
  const totals = {
    embeddings: { below: 0, tied: 0, total: 0 },
    corroborated: { below: 0, tied: 0, total: 0 },
    keyword: { below: 0, tied: 0, total: 0 }
  } as Record<Method, { below: number; tied: number; total: number }>;
  const perJob: any[] = [];

  for (const lj of labels.jobs) {
    const { rows } = await pool.query('SELECT * FROM jobs WHERE id=$1', [lj.jobId]);
    const job = rows[0];
    if (!job) throw new Error(`Job ${lj.jobId} not found in the database`);
    const relevant = new Set(lj.relevant);

    console.log(`\nJob ${lj.jobId}: ${job.title}  (${lj.note?.slice(0, 3)})`);
    console.log(`  requirements: ${requirementsForJob(job).join(', ')}`);
    console.log(`  relevant: ${lj.relevant.map(id => codeOf.get(id)).join(', ')}`);

    const entry: any = { jobId: lj.jobId, title: job.title, requirements: requirementsForJob(job), relevantResumeIds: lj.relevant };
    const summaryLine: string[] = [];

    for (const method of METHODS) {
      const scores = await scoresFor(method, job);
      const m = evaluateRanking(scores, relevant);
      const intr: Intrusion = stufferIntrusion(scores, relevant, stufferId);
      metrics[method].push(m);
      totals[method].below += intr.below;
      totals[method].tied += intr.tied;
      totals[method].total += intr.relevantTotal;
      show(method, scores, relevant);
      if (m.unranked) console.log(`  WARNING: ${m.unranked} relevant candidate(s) missing from the ${method} ranking`);
      summaryLine.push(`${method}: first relevant at rank ${range(m.worstRank, m.bestRank)}, stuffer below/tied with ${intr.below}/${intr.tied} of ${intr.relevantTotal} relevant`);
      entry[method] = { metrics: m, stufferIntrusion: intr, scores: [...scores].sort((a, b) => b.score - a.score) };
    }
    console.log('  ' + summaryLine.join('\n  '));
    perJob.push(entry);
  }

  const summary = {} as Record<Method, ReturnType<typeof summarise>>;
  for (const method of METHODS) summary[method] = summarise(metrics[method]);

  console.log('\n=== Summary (ties reported as a range: worst case - best case) ===');
  const table: Record<string, any> = {};
  for (const method of METHODS) {
    table[method] = {
      'Hit@1': fmt(summary[method].hit1),
      'Hit@3': fmt(summary[method].hit3),
      MRR: fmt(summary[method].mrr),
      'jobs with tie ambiguity': summary[method].jobsWithTieAmbiguity
    };
  }
  console.table(table);

  console.log('=== Keyword stuffer (C08) vs the relevant candidates, summed over all jobs ===');
  const stufferTable: Record<string, any> = {};
  for (const method of METHODS) {
    stufferTable[method] = {
      'relevant scoring BELOW the stuffer': totals[method].below,
      'relevant TIED with the stuffer': totals[method].tied,
      'relevant candidates in total': totals[method].total
    };
  }
  console.table(stufferTable);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = `evaluation/results-${stamp}.json`;
  fs.writeFileSync(out, JSON.stringify({
    runAt: new Date().toISOString(),
    note: 'Run 2 adds the corroborated method (alpha = 0.5, fixed in advance). Ties: scores equal to 6 decimals.',
    candidatePool: labels.candidateResumeIds, stufferResumeId: stufferId, summary, stufferTotals: totals, perJob
  }, null, 2));
  console.log(`\nSaved raw results to ${out}`);
  await pool.end();
}

main().catch(async err => {
  console.error('Evaluation failed:', err);
  await pool.end();
  process.exit(1);
});