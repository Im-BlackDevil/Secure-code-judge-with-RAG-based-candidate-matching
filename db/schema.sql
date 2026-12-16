-- Secure Code Judge: database schema (PostgreSQL + pgvector).
-- Safe to run more than once. On Supabase, run it in the SQL editor.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'recruiter')),
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jobs (
  id SERIAL PRIMARY KEY,
  recruiter_id INTEGER REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  required_skills TEXT[],
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS problems (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS test_cases (
  id SERIAL PRIMARY KEY,
  problem_id INTEGER REFERENCES problems(id),
  input TEXT NOT NULL,
  expected_output TEXT NOT NULL
);

-- status: pending | Accepted | Wrong Answer | Runtime Error | Time Limit Exceeded
--         | Memory Limit Exceeded | System Error
-- execution_ms: wall-clock time including container start-up, summed over test cases
CREATE TABLE IF NOT EXISTS submissions (
  id SERIAL PRIMARY KEY,
  student_id INTEGER REFERENCES users(id),
  problem_id INTEGER REFERENCES problems(id),
  code TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT NOW(),
  execution_ms INTEGER
);

-- status: pending | ready | failed
-- parsed: structured JSON extracted by the LLM (skills, projects, experience)
CREATE TABLE IF NOT EXISTS resume_profiles (
  id SERIAL PRIMARY KEY,
  student_id INTEGER REFERENCES users(id),
  raw_text TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  parsed JSONB,
  status TEXT DEFAULT 'pending'
);

-- One row per skill / project / experience entry; embedding dimension must match
-- the embedding model's configured output (768 for gemini-embedding-2 as used here).
CREATE TABLE IF NOT EXISTS resume_entities (
  id SERIAL PRIMARY KEY,
  resume_id INTEGER REFERENCES resume_profiles(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('skill', 'project', 'experience')),
  text TEXT NOT NULL,
  embedding vector(768)
);

CREATE INDEX IF NOT EXISTS resume_entities_embedding_idx
  ON resume_entities USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- Seed: one sample problem so a submission can be tested immediately
INSERT INTO problems (id, title, description)
VALUES (1, 'Sum two numbers', 'Read two integers, print their sum')
ON CONFLICT (id) DO NOTHING;

INSERT INTO test_cases (id, problem_id, input, expected_output)
VALUES (1, 1, '2 3', '5')
ON CONFLICT (id) DO NOTHING;

-- Keep the serial counters ahead of the explicit seed ids
SELECT setval(pg_get_serial_sequence('problems', 'id'), GREATEST((SELECT MAX(id) FROM problems), 1));
SELECT setval(pg_get_serial_sequence('test_cases', 'id'), GREATEST((SELECT MAX(id) FROM test_cases), 1));
