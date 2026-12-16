import { Worker, Job } from 'bullmq';
import connection from '../queues/connection';
import pool from '../db/pool';
import { extractResumeData } from '../services/resumeExtraction';
import { embedText, toVectorLiteral } from '../services/embeddings';
import { logger } from '../logger';

interface ResumeJobData { resumeId: number; }

const worker = new Worker<ResumeJobData>('resume-processing', async (job: Job<ResumeJobData>) => {
  const { resumeId } = job.data;
  const resumeResult = await pool.query('SELECT raw_text FROM resume_profiles WHERE id=$1', [resumeId]);
  const rawText: string = resumeResult.rows[0].raw_text;

  const parsed = await extractResumeData(rawText);
  await pool.query('UPDATE resume_profiles SET parsed=$1, status=$2 WHERE id=$3', [JSON.stringify(parsed), 'ready', resumeId]);

  const entities = [
    ...parsed.skills.map(text => ({ type: 'skill', text })),
    ...parsed.projects.map(text => ({ type: 'project', text })),
    ...parsed.experience.map(text => ({ type: 'experience', text }))
  ];

  for (const entity of entities) {
    const vector = await embedText(entity.text);
    await pool.query(
      'INSERT INTO resume_entities (resume_id, entity_type, text, embedding) VALUES ($1,$2,$3,$4)',
      [resumeId, entity.type, entity.text, toVectorLiteral(vector)]
    );
  }
}, { connection });

worker.on('completed', (job) => console.log(`Resume ${job.data.resumeId} processed`));
worker.on('failed', async (job, err) => {
  if (!job) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1);
  logger.error({ event: 'resume_job_failed', resumeId: job.data.resumeId, attempt: job.attemptsMade, final, error: err.message });
  if (final) {
    try {
      await pool.query("UPDATE resume_profiles SET status='failed' WHERE id=$1", [job.data.resumeId]);
    } catch (dbErr) {
      // DB unreachable while recording a failure: log it and keep the worker alive
      logger.error({ event: 'resume_status_update_failed', resumeId: job.data.resumeId, error: (dbErr as Error).message });
    }
  }
});

worker.on('error', err =>
  logger.error({ err }, 'resume worker error')
);
console.log('Resume worker is listening for jobs...');

async function shutdown(signal: string) {
  logger.info({ event: 'shutdown', signal });

  await worker.close();
  await pool.end();

  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));