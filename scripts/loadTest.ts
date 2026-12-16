const API = process.env.API ?? 'http://localhost:5000';
const N = Number(process.env.N ?? 50);
const TOKEN = process.env.TOKEN;
if (!TOKEN) {
  console.error('Set $env:TOKEN to a student JWT first');
  process.exit(1);
}

const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const CODE = 'a, b = map(int, input().split())\nprint(a + b)';
const TERMINAL = new Set(['Accepted', 'Wrong Answer', 'Runtime Error', 'Time Limit Exceeded', 'Memory Limit Exceeded', 'System Error']);

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

async function one() {
  const t0 = performance.now();
  const res = await fetch(`${API}/submissions`, { method: 'POST', headers, body: JSON.stringify({ problem_id: 1, code: CODE }) });
  const enqueueMs = performance.now() - t0;
  if (res.status !== 202) return { enqueueMs, verdictMs: 0, status: `HTTP ${res.status}` };

  const { id } = (await res.json()) as { id: number };
  while (performance.now() - t0 < 300_000) {
    await sleep(250);
    const r = await fetch(`${API}/submissions/${id}`, { headers });
    const s = (await r.json()) as { status: string };
    if (TERMINAL.has(s.status)) return { enqueueMs, verdictMs: performance.now() - t0, status: s.status };
  }
  return { enqueueMs, verdictMs: 0, status: 'Gave up' };
}

async function main() {
  let peakWaiting = 0;
  const sampler = setInterval(async () => {
    try {
      const r = await fetch(`${API}/health/deep`);
      const j = (await r.json()) as any;
      peakWaiting = Math.max(peakWaiting, j.executionQueue?.waiting ?? 0);
    } catch {}
  }, 500);

  const start = performance.now();
  const results = await Promise.all(Array.from({ length: N }, one)); // all N fire at once: a burst
  const wallSeconds = (performance.now() - start) / 1000;
  clearInterval(sampler);

  const done = results.filter(r => r.verdictMs > 0);
  const statuses: Record<string, number> = {};
  for (const r of results) statuses[r.status] = (statuses[r.status] ?? 0) + 1;

  console.table({
    submissions: N,
    wallSeconds: Number(wallSeconds.toFixed(1)),
    throughputPerSec: Number((done.length / wallSeconds).toFixed(2)),
    peakQueueWaiting: peakWaiting,
    enqueueP50ms: Math.round(percentile(results.map(r => r.enqueueMs), 50)),
    enqueueP95ms: Math.round(percentile(results.map(r => r.enqueueMs), 95)),
    verdictP50ms: done.length ? Math.round(percentile(done.map(r => r.verdictMs), 50)) : 0,
    verdictP95ms: done.length ? Math.round(percentile(done.map(r => r.verdictMs), 95)) : 0
  });
  console.log('statuses:', statuses);
}

main();