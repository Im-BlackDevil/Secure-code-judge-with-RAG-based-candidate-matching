# Tests & Results log

## Environment
- Machine: Lenovo Yoga Slim 7 14IMH9, Intel Core Ultra 7 155H, 16 cores (22 logical processors), 32 GB RAM (31.4 GB detected)
- OS: Windows <11>, Docker Desktop <4.98.0> (WSL2 backend)
- Node v24.0.1, TypeScript 6.0.3 (pinned; TS 7 breaks ts-node), ts-node-dev 2.0.0
- Postgres: Supabase free tier via session pooler; Redis: `redis:latest` in Docker
- LLM: `gemini-3.5-flash`; embeddings: `gemini-embedding-2` (768 dims)
- Test runner: Vitest 5.0.4

## Findings: bugs found by testing

### F1. Ranking tie put the weaker candidate first (Phase 3)
- **Observed:** for the Backend Software Engineer job, resume 10 ranked above resume 9, even though resume 9 covered more of the requirements. Both resumes contain a "REST APIs" skill and returned an identical similarity (`0.713215819618289`).
- **Cause:** the query took the 10 nearest individual entities and grouped them by resume. Nothing measured how many of the job's requirements each candidate covered, so a shared generic skill decided the order.
- **Fix:** retrieve the best match per requirement per resume (`DISTINCT ON (resume_id)`), then average across all requirements. A missing requirement now lowers the score.
- **Regression test:** `tests/ranking.test.ts` — result: <pass, date - 9th October 2026>

### F2. Non-PDF upload returned 500 instead of 400
- **Observed:** uploading `q2.asm` returned `500 {"error":"Internal server error"}`, and the log recorded it as an unhandled error ("Only PDF files are allowed").
- **Cause:** the global error handler only recognised `MulterError`. My `fileFilter` threw a plain `Error`, so it fell through to the 500 branch.
- **Fix:** the error now carries `status = 400`. The handler returns any deliberate 4xx with its own status. The `pdf-parse` call is wrapped, so a fake PDF returns 400 too.
- **Re-test:**
  - [Pass] `q2.asm` returns 400 "Only PDF files are allowed"
  - [Pass] text file renamed `fake.pdf` returns 400 "Could not read PDF"
  - [Pass] PDF over 5 MB returns 400
  - [Pass] valid PDF returns 202

### F3. Gemini 503 killed resume extraction (Phase 3)
- **Observed:** `503 UNAVAILABLE` ("This model is currently experiencing high demand") during resume processing. Retries inside the function fired within seconds of each other, and the job failed permanently (job 7).
- **Cause:** all retries fell inside one short window, and the job itself got only one attempt.
- **Fix:** retries moved to the queue (`attempts: 4`, exponential backoff starting at 5s). A job that exhausts its attempts marks the resume `failed` instead of leaving it `pending` forever.

### F4. LLM unavailable at match time: the endpoint degraded instead of failing
- **Observed:** `GET /matches/<jobId>` returned `200` in 10.25s with the ranked candidate and per-requirement evidence intact, but `explanation: null` and `explanationAvailable: false`.
- **Cause:** not captured. The failure was swallowed silently at the time. That's why `generateWithRetry` and the route now log every failed attempt with the reason. The ~10s is consistent with three failed attempts plus backoff sleeps, but I did not confirm it.
- **Takeaway:** retrieval doesn't depend on the LLM, so an LLM outage costs the explanation and nothing else.

### F5. Recovery from Gemini overload via retry
- **Observed (log):** two `503 UNAVAILABLE` warnings on attempt 1 (`"msg":"gemini call failed"`), and the request still completed with explanations.
- **Result:** `matches_served`, `jobId: 2`, `candidates: 7`, `retrievalMs: 1509`, `totalMs: 44094`. Top candidate: resume 11, score 0.926.

### F6. Match endpoint latency is dominated by the LLM
- **Measured:** 44.1s total, of which 1.5s was retrieval. About 42.6s (44094 − 1509 ms) went to explanation calls and retries.
- **Current mitigation:** explanations for the top 5 candidates run in batches of 2 (`EXPLAIN_CONCURRENCY`) to stay under the free-tier rate limit.
- **Not fixed yet (listed under "What I'd do next"):** cache explanations per job/resume pair, generate them on demand for one candidate at a time, or return the ranking first and fill in explanations afterwards.

### F7. High score, weak evidence: ranker and explainer disagree
- **Observed:** resume 11 scored 0.926, but the generated explanation says its evidence "consists solely of listed skills without accompanying project descriptions" and recommends further screening.
- **Cause:** an exact string such as "Node.js" matches itself at similarity 1.0 whether it appears in a skills list or in a real project, so skills-only resumes score high.
- **Plan:** the Step 18 experiment (down-weight bare skill-list matches versus project/experience evidence). This is the "before" case.

### F8. Redis outage hung the API instead of returning 503
- **Observed:** with Redis stopped, `POST /submissions` never returned (client spinner indefinitely), and the new row stayed `pending`.
- **Cause:** the API shared the worker connection (`maxRetriesPerRequest: null`), so `queue.add()` waited forever for Redis instead of throwing. My `try/catch` and `503` handler could never run.
- **Fix:** separate connections. Workers retry forever. The API uses `enableOfflineQueue: false` and `maxRetriesPerRequest: 1`, so the enqueue fails immediately.
- **Result after fix:** 
| Redis down | 503, row marked System Error | 503 in 1.00 s | <recovery time after restart 1.29s> |
| Docker Desktop stopped | Not a separate case here: Redis runs in Docker, so this is identical to the Redis outage | Same 503 | n/a |
| Sandbox fails (nonexistent image, Redis up) | 3 attempts with 2.134 s / 4.197 s backoff, then System Error | 202 in 0.79 s | 6.331 s |
- **Known limitation:** if the API *starts* while Redis is down, the first enqueue waits until Redis is available. This is a deploy-order issue.

### F9. Valid PDFs rejected with "Could not read PDF" (Step 16)
- **Observed:** uploading the ten synthetic resumes (~3 KB each), C01 and C02 returned 202 (ids 14, 15); C03 returned `400 {"error":"Could not read PDF"}`. My route's `catch` hid the underlying error.
- **Checked:** all ten files pass `qpdf --check` and extract with `pdftotext`, so the PDFs are valid.
- **Cause, as far as established:** `pdf-parse` 1.1.1 (bundles pdf.js 1.10.100) throws `bad XRef entry` intermittently when given a Node `Buffer` for these small files. Reproduced in a clean Linux/Node 22 sandbox by my assistant, not on my machine: first parse in a fresh server failed 5/5 runs with a Buffer, 0/50 with a `Uint8Array`; ten files parsed concurrently failed 60/300 with Buffers, 0/300 with `Uint8Array`; a 6.8 KB PDF parsed fine as a Buffer (n=1). Not established: why a Buffer matters, and the exact trigger on my machine (Windows, Node 24) where the third upload failed.
- **Fix:** `pdfParse(new Uint8Array(req.file.buffer))`, plus logging of the real parse error. A text file renamed `.pdf` is still rejected with 400.
- **Result on my machine after the fix:** C03–C10 all returned 202 (ids 16–23); no pdf parse failed lines in the API log.
- **Follow-up:** `pdf-parse` 1.1.x is unmaintained; replacing it with a maintained parser is on the "what I'd do next" list.

### F10. Resume worker crashed during a network/DNS outage (Step 16)
- **Observed:** while processing the evaluation resumes the worker logged one Gemini 503 and one `fetch failed`, then `getaddrinfo ENOTFOUND aws-0-ap-south-1.pooler.supabase.com` on every retry. Resume 14 exhausted its 4 attempts, then the worker process exited (started 17:05:12, `[ERROR]` at 17:20:40). All ten resumes stayed `pending`.
- **Causes:** (1) a network/DNS outage of about 100 s on my machine (cause not established); (2) a bug in my `failed` handler: on the final failure it awaited a DB update with no try/catch, the DB was unreachable, and the unhandled rejection killed the process. The same bug existed in the execution worker.
- **Also observed:** the retry budget (5 s + 10 s + 20 s of backoff) was shorter than the outage.
- **Fix:** try/catch around the status update in both workers, with the failure logged. <If used: attempts raised to 6 with a 10 s backoff base.>
- **Result after fix:** restarted worker processed resumes 16–23 and C02 (15) finished too; resume 14 (C01) was dead (its status update failed during the outage) and was re-uploaded as resume 24. All ten resumes were ready. Queue history afterwards: failed 4, completed 17 (includes older test jobs).
- **Known gap:** if the DB is down at the moment a job finally fails, its row stays `pending` even though the job failed. A periodic reconciler would fix this. Not built.

### Extraction check (resumes 15–24; C01 re-uploaded as 24)
| Candidate | Resume id | Skills | Projects | Experience |
|---|---|---|---|---|
|    C01    |     24    |   10   |     2    |      2     |
|    C02    |     15    |   10   |     2    |      2     |
|    C03    |     16    |   10   |     2    |      2     |
|    C04    |     17    |   10   |     2    |      2     |
|    C05    |     18    |   10   |     2    |      2     |
|    C06    |     19    |   10   |     2    |      2     |
|    C07    |     20    |   10   |     2    |      2     |
|    C08    |     21    |   20   |     1    |      1     |
|    C09    |     22    |    8   |     2    |      1     |
|    C10    |     23    |   10   |     2    |      2     |

**Leakage check:** narrowed regex (`dataset note|synthetic|intentional|deliberate|negative-control|keyword-stuffer|fictional`) over resumes 15–24: 0 rows. Manual read of the non-skill entities for C06/C07/C08: no entity describes the test design. Caveat: C08's project entity is the text "No completed projects with implementation details or measurable outcomes…" (a statement of absence extracted from the resume body, not a label). The ranker takes the best entity per requirement regardless of type, so this row is unlikely to affect C08's score.

## Predictions (written before running npm run eval)

- Keyword baseline vs C08 (keyword stuffer):
  I expect C08 to rank unusually highly because it contains
  20 skill entities despite limited practical evidence.

- Embedding ranker vs C08:
  I expect C08 may also rank highly because semantic similarity
  does not automatically distinguish listed skills from
  demonstrated project experience.

- Hardest job for both rankers:
  J05 (Full-Stack Engineer), because its six requirements
  create a challenge for the percentage-based relevance
  rubric, particularly for backend-oriented candidates.

- Which method will have the higher MRR overall:
  I predict embeddings will perform slightly better than
  keyword matching because they may recognise alternative
  technology terminology in C06 and C07. My estimated
  improvement is approximately 0.05 MRR.

## Retrieval evaluation, run 1 (baseline)
- **Raw output:** `evaluation/results-2026-12-09T07-20-53-342Z.json`
- **Setup:** 10 fictional resumes, 5 jobs, labels frozen in a commit before any ranking (`evaluation/labels.json`); predictions committed before the run. Embeddings: per-requirement best-match similarity averaged across requirements. Keyword: count of required skills found literally (case-insensitive substring) in the resume text. Scores equal to 6 decimals are treated as tied and reported as a range (worst case - best case) instead of being broken by resume id.

|        Method       |     Hit@1     | Hit@3 |      MRR      | Jobs with tie ambiguity |
|---|---|---|---|---|
|      Embeddings     | 0.400 - 1.000 | 1.000 | 0.700 - 1.000 |            3            |
|   Keyword baseline  | 0.400 - 1.000 | 1.000 | 0.700 - 1.000 |            3            |
| Chance (calculated) |      0.22     | 0.545 |      0.439    |                         |

First relevant candidate's rank, both methods: J01 1–2, J02 1, J03 1, J04 1–2, J05 1–2.

### Predictions vs outcome
| Prediction | Outcome |
|---|---|
| Keyword baseline ranks C08 unusually high | Confirmed (top 2 on 4 of 5 jobs); stated reason was imprecise: the baseline counts literal skills, not entities |
| Embedding ranker also ranks C08 high |               Confirmed             |
|               J05 hardest            | Not supported (J01, J04, J05 equal) |
| Embeddings beat keyword by ~0.05 MRR |   Not supported (identical ranges)  |

### F11. The keyword stuffer is not separated by either method
- **Observed:** C08 (labelled relevant for no job; 20 skill entities, project entity "No completed projects with implementation details…") tied with the best relevant candidate at rank 1–2 on J01, J04 and J05 for both methods, ranked 2nd on J03, and 4th (tied with relevant C05) on J02.
- **Cause (hypothesis, not tested):** the resumes list the requirement's exact words, so the best match per requirement is the identical skill entry (similarity ~1.0); the ranker takes the best entity regardless of type, so a skills list scores as well as demonstrated experience.
- **Next:** corroboration experiment (separate run, baseline code unchanged). A uniform down-weight of skill matches was considered and rejected: it scales every candidate equally and cannot change the order.

### F12. The pre-registered metrics cannot distinguish the methods
- Hit@3 = 1.000 for both (chance 0.545), and the MRR ranges are identical, so no claim that either method is better is supported.
- Exploratory observation (not a pre-registered metric): on J01 the embedding ranker separated C05 (0.9415), C06 (0.9085) and the irrelevant junior C09 (0.7748) where the keyword baseline tied all three at 4.
- **Caveats:** 5 jobs and 10 resumes; wide tie ranges; labels were authored with the dataset, so results are indicative, not statistically meaningful. The keyword baseline matches exact lowercase strings ("REST APIs" does not match "REST API").

### F11 update: hypothesis check (scripts/diagnoseMatches.ts, jobs 4, 7, 8; exploratory)
- **Confirmed:** C08's best skill match is the identical string (similarity 0.998–1.000), same as relevant candidates who list the skill. On skills alone C08 is indistinguishable.
- **Evidence signal:** mean best project/experience similarity per candidate: relevant 0.647–0.712 (C01 0.674/0.661, C05 0.647/0.665, C06 0.670/0.656, C04 0.712), C08 0.541–0.550. Gap ≥ 0.097 on every comparison. Per requirement, C08's range was 0.490–0.603 (mostly its "No completed projects…" / "Engaged in independent learning…" entries); relevant candidates fall into that range only on requirements they lack (C05/Redis 0.585, C01/React 0.607, C06/React 0.600).
- **Also observed:** the embedding ranker gives synonym credit that the literal baseline cannot (C06: "Postgres" 0.952, "Node runtime" 0.835, "HTTP JSON endpoints" 0.756); first-relevant metrics do not show it.
- **Caveats:** all evidence similarities lie in 0.49–0.77 (a narrow band); diagnosis done on the evaluation set itself.

## Experiment 1 (pre-registered): corroborated scoring

- **Method:** Per requirement, score = 0.5 × best skill-entity similarity + 0.5 × best project/experience-entity similarity (a missing side counts as 0). Candidate score = mean over requirements. Alpha = 0.5 is fixed; no other value will be tried.

- **Primary metric:** Number of relevant candidates scoring below or tied with the keyword stuffer C08, summed over all five jobs (11 relevant candidates in total).

- **Run-1 baseline:** Embeddings: 4 below, 4 tied. Keyword: 4 below, 4 tied.

- **Secondary metrics:** Hit@1, Hit@3 and MRR ranges.

- **My predictions:**
  - J01: C01 ≈ 0.837, C05 ≈ 0.794, C06 ≈ 0.789, C08 ≈ 0.770. All three relevant candidates should rank above C08.
  - J04: C04 ≈ 0.856, C08 ≈ 0.775. C04 should rank above C08.
  - J05: C05 ≈ 0.832, C01 ≈ 0.805, C08 ≈ 0.771, C06 ≈ 0.763. C08 should rank below the two stronger relevant candidates, but may still outrank C06.
  - Expected primary metric: 1 relevant candidate below C08 and 1 tied, out of 11. This assumes the existing J02 tie remains and no new intrusion appears on J03. The undiagnosed jobs may change this prediction.
  - I expect the first relevant candidate to rank first on J01, J04 and J05.

- **Success:** C08 no longer ties with or outranks the best relevant candidate on J01, J04 and J05, AND no job's first relevant candidate ranks worse than in run 1.

- **Failure / neutral:** If C08 still ties with or outranks the best relevant candidate, or if any job's first relevant candidate ranks worse than run 1, the experiment does not meet its success criteria.

- **Caveats:** The same 10 resumes and 5 jobs were used to design the method. This is an exploratory demonstration, not independent validation. A keyword-stuffer that also pads project descriptions could defeat the method, and genuine candidates with thin project descriptions could be penalized.

## Experiment 1 result (run 2): corroborated scoring, alpha = 0.5
- **Raw output:** `evaluation/results-2026-12-12T08-37-03-184Z.json`
- **Regression check:** the embeddings row reproduced run 1 (Hit@1 0.400–1.000, Hit@3 1.000, MRR 0.700–1.000; stuffer 4 below / 4 tied of 11). Scores differ from run 1 in the 3rd–4th decimal (up to ~0.0015, e.g. J02 C05 0.9349 → 0.9334) because the embedding API returns slightly different vectors for the same requirement text across calls; tie structure was unchanged.

| Method | Hit@1 | Hit@3 | MRR | Jobs with tie ambiguity | Relevant below stuffer | Relevant tied with stuffer |
|---|---|---|---|---|---|---|
| Embeddings (run 1 method) | 0.400 – 1.000 | 1.000 | 0.700 – 1.000 | 3 | 4 | 4 |
| Corroborated (alpha 0.5) | 1.000 | 1.000 | 1.000 | 0 | 1 | 0 |
| Keyword baseline | 0.400 – 1.000 | 1.000 | 0.700 – 1.000 | 3 | 4 | 4 |

(11 relevant candidates in total.)

### Against the pre-registered criteria
- Stuffer no longer ties with or outranks the best relevant candidate on J01, J04, J05: **met** (C01 0.8368 vs C08 0.7701; C04 0.8556 vs 0.7746; C05 0.8319 vs 0.7711).
- No job's first relevant candidate ranks worse than in run 1: **met** (rank 1 on all five jobs).
- Remaining intrusion: J05, relevant candidate C06 (0.7626) scores below C08 (0.7711), a margin of 0.0085. C06 uses alternative terminology ("Node runtime", "HTTP JSON endpoints"), resulting in partial skill-side similarity. Its J05 relevance label is also debatable because it does not claim React experience.
- My predictions versus actual results:
    -> J01: Predicted C01 ≈ 0.837, C05 ≈ 0.794, C06 ≈ 0.789 and C08 ≈ 0.770. Actual: 0.8368, 0.7940, 0.7893 and 0.7701. Prediction confirmed.

    -> J04: Predicted C04 ≈ 0.856 and C08 ≈ 0.775. Actual: 0.8556 and 0.7746. Prediction confirmed.

    -> J05: Predicted C05 ≈ 0.832, C01 ≈ 0.805, C08 ≈ 0.771 and C06 ≈ 0.763. Actual: 0.8319, 0.8045, 0.7711 and 0.7626. Predicted ordering confirmed, including C08 remaining above C06.

    -> Primary metric: Predicted 1 relevant candidate below and 1 tied with C08. Actual: 1 below and 0 tied.

### Interpretation and caveats
- Designed on the same data it was tested on; my hand arithmetic from the diagnosis predicted the J01/J05 scores to 3 decimals. This confirms the implementation, not generalization.
- Margin between C08 and the lowest relevant candidate above it: J01 0.019, J02 0.043, J04 0.081, J05 −0.0085 (C08 above C06). Small margins are fragile.
- Cost: candidates who express skills in different words are penalised on the skill side (C06).
- Not tested: a stuffer that also pads its project text with the same keywords; genuine candidates with thin project descriptions.
- n = 5 jobs, 10 resumes, one stuffer.


## Successfull Tests: tests executed to check if system is secure and protected

### Ranking Regression Test (`npm run test:unit`)
- **Regression test:** `tests/ranking.test.ts` (`npm run test:unit`): 3 of 3 passed, ~300 ms, on <17th November, 2026>. It covers: full coverage ranks above a tie on one generic skill, a missing requirement is penalised, and ties break deterministically.
- **Scope of this test:** it exercises only the pure aggregation and sorting function (`rankCandidates`) with hand-built inputs (the 0.71 / 0.35 / 0.80 similarities come from the real resume 9 vs 10 case). It does not exercise the SQL retrieval, which is where the original bug lived. The end-to-end check is re-running `GET /matches/<jobId>` on the 9-vs-10 pair and the Part C evaluation.

### Sandbox attack suite (`npm run test:sandbox`)
Run on <18th November, 2026>: **10 of 10 passed** on the first run (12.68s total, Vitest 5.0.4). 
Limits under test: 128 MB memory with no swap, 0.5 CPU, 50 PIDs, no network, read-only root filesystem and bind mount, all capabilities dropped, output capped at 10,000 chars.

|           Test            |            Expected             |Result|  Time   |
|---|---|---|---|
|    Normal program (sum)   |          ok, output `5`         | pass | 1193 ms |
|       Multi-line output   |     `a\nb` (CRLF normalised)    | pass | 815 ms  |
|       Crash (`1/0`)       | runtime_error, not wrong answer | pass | 337 ms  |
| Infinite loop (2 s limit) |             timeout             | pass | 2558 ms |
|         Memory bomb       |           memory_limit          | pass | 675 ms  |
|    Fork bomb (3 s limit)  |    not `ok`; worker survives    | pass | 2764 ms |
|       Network access      |           runtime_error         | pass | 886 ms  |
|       Filesystem write    |           runtime_error         | pass | 493 ms  |
|      Huge output (5 MB)   |        output ≤ 10,100 chars    | pass | 1125 ms |
| No containers left behind |                0                | pass |  46 ms  |

**Observations**
- Container start-up plus teardown costs roughly 300–800 ms per run. This is wall-clock overhead, not program runtime.
- The memory bomb died in 675 ms, long before any timeout, so the 128 MB cap does the work, not the timer.
- The fork bomb finished in 2764 ms, under its 3000 ms limit, so it did not end by timeout. The verdict was either `runtime_error` (fork refused by the PID limit) or `memory_limit`. <Record which, see check 2 below.>
- No test failed on the first run, so this run produced no new bug findings. The Phase 2 gaps this phase fixed (exit-code handling, CRLF, orphaned containers) were identified by reading the code, not by a failing test.

**Verification that the tests can fail**
- [Pass] Network: changed `NetworkMode` to `'bridge'`; the network test failed as expected. Restored.
- [Pass] Filesystem: removed `ReadonlyRootfs: true`; the filesystem test failed as expected. Restored.

### Duplicate Enqueue Test
- | Duplicate enqueue (same jobId twice) | second add ignored | both adds returned `submission-999999`; 1 job waiting; stored payload = first add | n/a |
- Scope of the dedupe test: scratch queue (`dedupe-test`), script `scripts/dedupeTest.ts`. It verifies BullMQ's jobId idempotency. It does not prevent two separate user submissions of the same code (different rows, different ids); that would need a client idempotency key. Not built.


## Load test: burst of 50 simultaneous submissions

**Setup:** Lenovo Yoga Slim 7 14IMH9, Intel Core Ultra 7 155H, 16 cores (22 logical processors), 32 GB RAM (31.4 GB detected); Docker Desktop (WSL2); API, execution worker and Redis (container) on the same machine; Postgres on Supabase (ap-south-1), pool max 5 per process; each sandbox container capped at 0.5 CPU / 128 MB; problem 1 (sum of two numbers); client polls every 250 ms; rate limit raised to 1000/min for the test. **One run per setting (n = 1).**

| Worker concurrency | Wall time | Throughput | Peak queue waiting* | Enqueue p50 / p95 | Verdict p50 / p95 | Accepted |
|---|---|---|---|---|---|---|
|         1          |   28.6 s  |    1.75/s  |         49          |   1383 / 1684 ms  |  12862 / 27929 ms |   50/50  |
|         2          |   13.3 s  |    3.76/s  |         48          |   2239 / 2831 ms  |  8266 / 12991 ms  |   50/50  |
|         4          |    9.1 s  |    5.47/s  |         46          |   2146 / 2622 ms  |  6098 / 8900 ms   |   50/50  |

*Sampled every 500 ms via `/health/deep`, which is itself under load; approximate.

**Observed**
- 150/150 submissions accepted across the three runs. No errors, no rate-limit rejections.
- Throughput scaled 2.15× at 2 workers and 3.13× at 4 workers (1.45× from 2 to 4): diminishing returns by 4 workers.
- Verdict p95 fell from 27.9 s to 8.9 s (1 → 4 workers). Verdict latency tracked queue drain speed, as expected for a FIFO queue.
- Derived worker time per job (wall × concurrency ÷ 50, assumes workers busy throughout): ~0.57 s, ~0.53 s, ~0.73 s. Jobs were ~35% slower at 4 workers than at 2. The data does not identify the cause.
- Enqueue latency stayed at roughly 1.4–2.8 s in all runs while verdict p95 varied 3×, so a backed-up queue did not slow request acceptance. In absolute terms 1.4–2.8 s is slow.

**Not established**
- Why enqueue takes ~2 s. Hypothesis: sequential round trips to hosted Postgres + 5-connection pool + the test's own polling. N=1 baseline: <580s in enqueueP50ms>.
- Why per-job time rose at 4 workers (CPU, Docker daemon, or DB).
- Behaviour beyond 4 workers, or on a server instead of a laptop.
- Run-to-run variance (single run per setting).

