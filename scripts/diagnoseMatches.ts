import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs';
import pool from '../src/db/pool';
import { embedText, toVectorLiteral } from '../src/services/embeddings';
import { requirementsForJob } from '../src/services/matching';

interface LabeledJob { jobId: number; relevant: number[]; note?: string }
interface Labels { candidateResumeIds: number[]; jobs: LabeledJob[] }

const labels: Labels = JSON.parse(fs.readFileSync('evaluation/labels.json', 'utf8'));
const resumeMap: Record<string, number> = JSON.parse(fs.readFileSync('evaluation/resume-id-map.json', 'utf8'));
const codeOf = new Map<number, string>(Object.entries(resumeMap).map(([file, id]) => [id, file.slice(0, 3)]));
const stufferId = Object.entries(resumeMap).find(([file]) => file.startsWith('C08'))![1];

// Optional: restrict to some job ids, e.g.  npx ts-node --transpile-only scripts/diagnoseMatches.ts 4 7 8
const only = process.argv.slice(2).map(Number);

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

// Best entity of one kind ('skill' vs project/experience "evidence") for one resume
async function best(resumeId: number, vec: string, kind: 'skill' | 'evidence') {
  const typeFilter = kind === 'skill' ? "entity_type = 'skill'" : "entity_type <> 'skill'";
  const { rows } = await pool.query(
    `SELECT text, 1 - (embedding <=> $1) AS similarity
     FROM resume_entities
     WHERE resume_id = $2 AND ${typeFilter}
     ORDER BY embedding <=> $1
     LIMIT 1`,
    [vec, resumeId]
  );
  return rows[0] ? { text: String(rows[0].text), similarity: Number(rows[0].similarity) } : null;
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function main() {
  for (const lj of labels.jobs) {
    if (only.length && !only.includes(lj.jobId)) continue;
    const { rows } = await pool.query('SELECT * FROM jobs WHERE id=$1', [lj.jobId]);
    const job = rows[0];
    const requirements = requirementsForJob(job);
    const vectors = await Promise.all(requirements.map(r => withRetry(() => embedText(r))));

    console.log(`\n=== Job ${lj.jobId}: ${job.title} ===`);
    const candidates = [...lj.relevant, stufferId];
    for (const resumeId of candidates) {
      const isStuffer = resumeId === stufferId;
      console.log(`\n  ${codeOf.get(resumeId)} (id ${resumeId})  ${isStuffer ? '[NOT relevant: keyword stuffer]' : '[relevant]'}`);
      let skillSum = 0;
      let evidSum = 0;
      for (let i = 0; i < requirements.length; i++) {
        const vec = toVectorLiteral(vectors[i]);
        const s = await best(resumeId, vec, 'skill');
        const e = await best(resumeId, vec, 'evidence');
        skillSum += s?.similarity ?? 0;
        evidSum += e?.similarity ?? 0;
        console.log(
          `    ${requirements[i].padEnd(18)} skill ${s ? s.similarity.toFixed(3) : ' n/a '} "${cut(s?.text ?? '', 22)}"  |  evidence ${e ? e.similarity.toFixed(3) : ' n/a '} "${cut(e?.text ?? '', 48)}"`
        );
      }
      console.log(`    MEAN over ${requirements.length} requirements:  skill ${(skillSum / requirements.length).toFixed(3)}   evidence ${(evidSum / requirements.length).toFixed(3)}`);
    }
  }
  await pool.end();
}

main().catch(async err => {
  console.error('Diagnosis failed:', err);
  await pool.end();
  process.exit(1);
});