import fs from 'fs';

const OUT = 'evaluation/labels.json';
if (fs.existsSync(OUT) && !process.argv.includes('--force')) {
  throw new Error(`${OUT} already exists. Labels are frozen once written. Use --force only if you are deliberately rebuilding them BEFORE any ranking run.`);
}

const plan = JSON.parse(fs.readFileSync('evaluation/ground-truth-plan.json', 'utf8'));
const resumeMap: Record<string, number> = JSON.parse(fs.readFileSync('evaluation/resume-id-map.json', 'utf8'));
const jobMap: Record<string, number> = JSON.parse(fs.readFileSync('evaluation/job-id-map.json', 'utf8'));

const candidateId: Record<string, number> = {};
for (const [file, id] of Object.entries(resumeMap)) candidateId[file.slice(0, 3)] = id;

const missing = plan.candidateCodes.filter((c: string) => candidateId[c] === undefined);
if (missing.length) throw new Error(`No resume id for: ${missing.join(', ')}`);

const labels = {
  candidateResumeIds: plan.candidateCodes.map((c: string) => candidateId[c]),
  jobs: plan.jobs.map((j: any) => {
    if (jobMap[j.jobCode] === undefined) throw new Error(`No job id for ${j.jobCode}`);
    return {
      jobId: jobMap[j.jobCode],
      relevant: j.relevantCandidateCodes.map((c: string) => candidateId[c]),
      note: `${j.jobCode}: ${j.notes}`
    };
  })
};

fs.writeFileSync(OUT, JSON.stringify(labels, null, 2));
console.log(`Wrote ${OUT}`);
console.log(JSON.stringify({ candidateResumeIds: labels.candidateResumeIds, jobs: labels.jobs.map((j: any) => ({ jobId: j.jobId, relevant: j.relevant })) }, null, 1));