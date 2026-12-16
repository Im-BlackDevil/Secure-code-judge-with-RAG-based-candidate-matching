# Secure Code Judge with RAG-Based Candidate Matching

![CI](https://github.com/Im-BlackDevil/secure-code-judge/actions/workflows/ci.yml/badge.svg)

A backend for an online code judge with candidate matching. Students submit Python solutions that run in isolated Docker containers behind a job queue. Recruiters post jobs and get a ranked list of candidates from résumés that an LLM parses and pgvector searches, each ranked candidate with an explanation generated from the retrieved evidence.

The two hard problems this project is about: **running untrusted code safely**, and **ranking candidates honestly** (including finding out where the ranker is fooled).

## Project status

- **Built:** a REST API (TypeScript/Express) and two background workers (code execution, résumé processing).
- **Not built:** a user interface (the API is the product; try it with the PowerShell examples below), languages other than Python.
- Everything under *Benchmarks*, *Reliability* and *Retrieval evaluation* is measured on my machine. The raw logs are in [`docs/results.md`](docs/results.md) and `evaluation/`.

## Architecture

```mermaid
flowchart LR
  C["Client (curl / PowerShell today)"] --> API["Express API (TypeScript)"]
  API --> PG[("Postgres + pgvector")]
  API --> Q[("Redis / BullMQ")]
  Q --> EW["Execution worker"]
  EW --> D["Docker sandbox (Python)"]
  EW --> PG
  Q --> RW["Resume worker"]
  RW --> G["Gemini API"]
  RW --> PG
  API --> G
```

**Code submission.** `POST /submissions` validates the body, stores a `pending` row, enqueues a job (`submission-<id>`, so the same submission cannot be enqueued twice) and returns `202`. The execution worker runs each test case in a fresh container, stores the verdict, and the client polls `GET /submissions/:id`.

**Résumé processing.** `POST /resumes` accepts a PDF, extracts the text, stores a `pending` row and enqueues a job. The résumé worker asks the LLM for structured JSON (skills, projects, experience), validates it, embeds every entry separately, and stores the vectors. Status becomes `ready`.

**Matching.** `GET /matches/:jobId` embeds each required skill, takes each résumé's best match per requirement, averages over the requirements, and ranks. The top 5 candidates get a short LLM explanation built only from the retrieved evidence. If the LLM is unavailable the ranking is still returned, with `explanationAvailable: false`.

## Tech stack

Node.js, TypeScript, Express, PostgreSQL (Supabase) with pgvector, node-postgres, Redis, BullMQ, ioredis, Docker (dockerode), Google Gemini API (`@google/genai`: generation `gemini-3.5-flash`, embeddings `gemini-embedding-2` at 768 dimensions), zod, helmet, express-rate-limit, pino, jsonwebtoken, bcrypt, multer, pdf-parse, Vitest.

## Run it locally

**Prerequisites:** Node.js (developed on 24), Docker Desktop, a Postgres database with the pgvector extension (a free Supabase project works), a Gemini API key.

1. `npm install`
2. Copy `.env.example` to `.env` and fill it in. On Supabase use the **session pooler** connection string. The direct connection is IPv6-only.
3. Run [`db/schema.sql`](db/schema.sql) in your database's SQL editor. It enables pgvector, creates the tables and seeds problem 1 ("sum two numbers").
4. `docker pull python:3.11-slim` (sandbox image), then `docker compose up -d` (Redis). If you already started Redis by hand as `redis-server`, run `docker rm -f redis-server` first.
5. Start three processes in separate terminals: `npm run dev`, `npm run worker`, `npm run resume-worker`.
6. Check it: `Invoke-RestMethod http://localhost:5000/health/deep` should show the database `ok` and the queue counts.

**Try it (PowerShell):**

```powershell
$api = 'http://localhost:5000'
Invoke-RestMethod -Method Post -Uri "$api/auth/signup" -ContentType 'application/json' `
  -Body (@{ name='Demo'; email='demo@example.com'; password='demo-password-1'; role='student' } | ConvertTo-Json)

$login = Invoke-RestMethod -Method Post -Uri "$api/auth/login" -ContentType 'application/json' `
  -Body (@{ email='demo@example.com'; password='demo-password-1' } | ConvertTo-Json)
$h = @{ Authorization = "Bearer $($login.token)" }

$sub = Invoke-RestMethod -Method Post -Uri "$api/submissions" -Headers $h -ContentType 'application/json' `
  -Body (@{ problem_id = 1; code = "a, b = map(int, input().split())`nprint(a + b)" } | ConvertTo-Json)
Start-Sleep -Seconds 3
Invoke-RestMethod -Uri "$api/submissions/$($sub.id)" -Headers $h    # status: Accepted
```

Recruiters sign up with `role='recruiter'` plus `inviteCode` equal to `RECRUITER_INVITE_CODE` from `.env`.

## API

| Endpoint | Who | Notes |
|---|---|---|
| `POST /auth/signup`, `POST /auth/login` | anyone | rate limited per IP; recruiter signup needs the invite code |
| `GET /health`, `GET /health/deep` | anyone | deep check shows DB status and queue counts (would sit behind auth or an internal network in production) |
| `POST /jobs` | recruiter | |
| `GET /jobs` | anyone | |
| `POST /submissions` | student | returns `202`; body `{ problem_id, code }` |
| `GET /submissions/:id` | owner or any recruiter | others get `404` |
| `POST /resumes` | authenticated | multipart field `resume`, PDF only, max 5 MB; returns `202` |
| `GET /resumes/:id` | owner or any recruiter | includes the parsed JSON |
| `GET /matches/:jobId` | the recruiter who created the job | ranked candidates with per-requirement evidence |

## Design decisions and trade-offs

**Postgres with pgvector instead of a separate vector database.** One system holds the relational data and the vectors, so there is nothing to keep in sync. The cost is that my matching query scans every entity row and does not use the ANN index. That is fine at this size and would not be at scale.

**A queue and separate worker processes.** Running untrusted code and calling an LLM are slow and bursty. With a queue, request acceptance does not depend on how backed up the workers are (see Benchmarks). The cost is eventual consistency (clients poll) and a Redis dependency; if Redis is down, submissions fail fast with `503` instead of hanging.

**Program outcomes are verdicts; infrastructure failures are retried.** A timeout, crash or memory kill is a verdict and is never retried. Docker, Redis and database failures throw, and the job is retried with exponential backoff before the status becomes `System Error`.

**Per-requirement retrieval instead of "top-N nearest entities".** My first ranker took the 10 nearest entities and grouped them by résumé. A tie on one generic skill ("REST APIs") put a weaker candidate first. The ranker now takes each résumé's best match per requirement and averages across all requirements. A regression test covers the case.

**Retrieval is deterministic; generation is optional.** The LLM only writes the explanation, from the evidence retrieval found. An LLM outage costs the explanation, not the ranking.

**Defence in depth for the sandbox.** A host-side timer enforces the time limit, an in-container `timeout` is a backstop if the worker dies, and the worker removes stale labelled containers when it starts.

**Ties are reported as ranges.** Scores equal to six decimals are treated as tied, and metrics are given as worst case to best case instead of letting an arbitrary order (such as résumé id) decide.

## Security model

| Control | Setting | Evidence |
|---|---|---|
| Memory | 128 MB, swap disabled | memory-bomb test returns `memory_limit` |
| Processes | 50 PIDs | fork-bomb test is never `ok` |
| Network | none | network test fails inside the container |
| Filesystem | read-only root, 16 MB `noexec` tmpfs at `/tmp`, code mounted read-only | write test fails inside the container |
| Time | 5 s host timer plus in-container `timeout` backstop | infinite-loop test returns a timeout verdict |
| Output | capped at 10,000 characters; Docker log size capped at 1 MB | 5 MB-output test stays under the cap |
| Privileges | all capabilities dropped, `no-new-privileges` | configured; not tested separately |
| CPU | 0.5 CPU per container | configured; not tested separately |
| Cleanup | container and temp files removed in `finally`; orphan reaper at worker start | orphan reaper exercised; `orphans_reaped count: 1` |

The attack suite is `npm run test:sandbox`, 10 tests, all passing on my machine (it needs Docker running and the Python image pulled).

**API:** request bodies for auth and submissions are validated with zod; helmet; 100 KB JSON limit; code limited to 10,000 characters; PDF uploads only, max 5 MB; rate limits of 30 requests per 15 minutes per IP on `/auth` and 20 submissions per minute per user; bcrypt password hashing; JWT login; ownership checks return `404` for other people's records. Recruiters can read any submission or résumé, which is deliberate: that is their job.

**Known limitations:**
- Docker containers share the host kernel and are not a hardened boundary. For hostile multi-tenant use I would add gVisor or Firecracker.
- Recruiter signup by invite code is a stopgap, not role management. Tokens last 7 days with no refresh or revocation.
- Rate-limit counters are in memory, so they are per process.

## Reliability: failures I tested

| Failure | Behaviour | Evidence |
|---|---|---|
| Redis down at submit time | API returns `503` in about 1 s | observed |
| Gemini returns 503 during résumé extraction | job is retried with exponential backoff (4 attempts, 5 s base) | observed; the first version retried too quickly and exhausted its attempts |
| Network outage while a job exhausts its retries | worker crashed because the status update to a down database was unhandled; fixed with try/catch | observed, then fixed |
| Gemini unavailable at match time | `200` with the ranking and `explanationAvailable: false` | observed |
| Same submission enqueued twice | second add ignored | `scripts/dedupeTest.ts` |
| Worker killed mid-job | BullMQ recovered the stalled job; final verdict was `Time Limit Exceeded` | observed; orphan reaper reported `orphans_reaped count: 1`; kill-to-verdict duration not recorded |
| Sandbox cannot start (e.g. image missing) | Three attempts with retry gaps of 2.134 s and 4.197 s; final status `System Error`; normal submission accepted after restoring the image | observed |

**Known gap:** if the database is unreachable at the moment a job finally fails, its row stays `pending`. A periodic reconciler would fix this; it is not built.

## Benchmarks

Burst of 50 simultaneous submissions of a trivial program, the client polling every 250 ms, rate limit raised for the test. **Setup:** Lenovo Yoga Slim 7 14IMH9, Intel Core Ultra 7 155H, 16 cores (22 logical processors), 32 GB RAM (31.4 GB detected); Windows 11, Docker Desktop (WSL2), API, worker and Redis on the same machine, Postgres on Supabase (ap-south-1), 5 database connections per process, sandbox containers capped at 0.5 CPU / 128 MB. **One run per setting.**

| Worker concurrency | Wall time | Throughput | Enqueue p50 / p95 | Verdict p50 / p95 | Accepted |
|---|---|---|---|---|---|
| 1 | 28.6 s | 1.75 jobs/s | 1383 / 1684 ms | 12862 / 27929 ms | 50/50 |
| 2 | 13.3 s | 3.76 jobs/s | 2239 / 2831 ms | 8266 / 12991 ms | 50/50 |
| 4 | 9.1 s | 5.47 jobs/s | 2146 / 2622 ms | 6098 / 8900 ms | 50/50 |

A single uncontended submission took 580 ms to be accepted and 1545 ms to reach a verdict.

- Verdict p95 fell from 27.9 s to 8.9 s as workers went from 1 to 4, and throughput rose 3.1×, with diminishing returns after two workers (1.45× from 2 to 4).
- Request acceptance stayed at roughly 1.4 to 2.8 s in every run while verdict latency varied 3×, so a backed-up queue did not slow down accepting new work. Absolute acceptance latency is high, and I have not isolated why.
- Verdict latency includes container start-up (about 0.3 to 0.8 s per run in the sandbox tests), not just program runtime.
- **Not established:** why per-job time rose at four workers, behaviour beyond four workers or on a server instead of a laptop, and run-to-run variance.

## Retrieval evaluation

**Data:** 10 fictional résumés and 5 jobs, labelled before any ranking was run (labels committed first, predictions committed before the first run). One résumé is a deliberate keyword stuffer (long skills list, no project evidence) and is relevant to no job.
**Methods:** *embeddings* (best match per requirement across all entity types, averaged), a *keyword baseline* (required skills found literally in the text), and *corroborated* (an experiment: 0.5 × skill-list match + 0.5 × best project/experience match).
**Metrics:** Hit@1, Hit@3, MRR. Tied scores are reported as ranges (worst case – best case).

| Method | Hit@1 | Hit@3 | MRR | Relevant candidates below / tied with the stuffer (of 11) |
|---|---|---|---|---|
| Embeddings | 0.400 – 1.000 | 1.000 | 0.700 – 1.000 | 4 / 4 |
| Keyword baseline | 0.400 – 1.000 | 1.000 | 0.700 – 1.000 | 4 / 4 |
| Corroborated | 1.000 | 1.000 | 1.000 | 1 / 0 |
| Chance (calculated) | 0.22 | 0.545 | 0.439 | |

- **Embeddings and the keyword baseline cannot be told apart** on these metrics. My prediction that embeddings would win was not supported.
- **Both are fooled by the keyword stuffer:** it ties with the best relevant candidate on three of five jobs. A skills list that repeats the job's exact words scores about 1.0 whether or not any project backs it up.
- A diagnosis confirmed this: the stuffer's skill-list similarity was 0.998–1.000, and its project/experience similarity was 0.541–0.550 against 0.647–0.712 for relevant candidates.
- **Corroborated scoring removes the ties**, but I designed it on this same data, so this is a demonstration, not validation. One genuine candidate still scores below the stuffer (margin 0.0085), because she words skills differently and the method penalizes that. A stuffer who also pads project text with keywords is untested.
- 5 jobs and 10 résumés is a small sample. Treat the numbers as indicative.

## Known limitations

- Python only. A new container is started per test case, so start-up overhead dominates short programs.
- Match explanations depend on a free-tier LLM; a request took 44 s in one run when Gemini was overloaded (retrieval itself took 1.5 s).
- `pdf-parse` 1.1.x is unmaintained; PDFs are passed to it as a `Uint8Array` because a Node `Buffer` failed intermittently in my tests.
- The corroborated scoring is an evaluation experiment, not wired into the API. The API uses the embeddings method.
- No transactional outbox: a row can be written while its job fails to enqueue; that case is handled by marking the row `System Error`, but only because the enqueue error is caught.

## What I would do next

Multi-language support; a container pool to cut start-up cost; an ANN shortlist before the per-requirement aggregation; a transactional outbox and a reconciler; a held-out evaluation including a stuffer that pads project text; wiring the corroborated scoring in behind a flag; replacing `pdf-parse`; a minimal frontend.

## Repository layout

```
server.ts                 API entry point
src/routes/               auth, jobs, submissions, resumes, matches, health
src/workers/              execution worker, résumé worker, Docker sandbox
src/services/             matching, ranking, embeddings, LLM client, evaluation metrics
src/queues/               Redis connections and BullMQ queues
db/schema.sql             database schema and seed
tests/                    unit tests and the sandbox attack suite
scripts/                  load test, evaluation, diagnosis, helper scripts
evaluation/               labels, job payloads, raw run results
test-resumes/             ten fictional résumés used for the evaluation
docs/results.md           measurement log: bugs found, experiments, raw numbers
```

## Tests

```
npm run test:unit      # 18 tests; no Docker or network needed
npm run test:sandbox   # 10 attack tests; needs Docker running and python:3.11-slim pulled
npm run loadtest       # needs the API and an execution worker running, plus $env:TOKEN
npm run eval           # needs the database and a Gemini key
```
