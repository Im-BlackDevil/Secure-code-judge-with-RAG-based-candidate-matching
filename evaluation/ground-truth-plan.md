# Step 16 - Synthetic retrieval evaluation set

## Dataset integrity
- 10 fictional, text-based PDF resumes in `test-resumes/`.
- 5 distinct recruiter job profiles in `job-payloads.json`.
- No real people, real contact details, or real employment histories are used.
- PDFs contain selectable text so the existing `pdf-parse` route can extract content; they are not scanned images.

## Candidate roster

| Code | Candidate | Intended profile |
|---|---|---|
| C01 | Asha Menon | Backend Software Engineer |
| C02 | Rohan Das | Frontend Engineer |
| C03 | Mira Sen | Machine Learning Engineer |
| C04 | Kabir Rao | DevOps / Platform Engineer |
| C05 | Isha Verma | Full-Stack Software Engineer |
| C06 | Neel Banerjee | Backend Developer |
| C07 | Tara Joseph | UI Engineer |
| C08 | Arin Kapoor | Technology Enthusiast | Seeking Software Opportunity |
| C09 | Dev Malhotra | Junior Backend Developer |
| C10 | Zoe Matthews | Mobile Application Developer |

## Job roster

| Code | Title | Required skills |
|---|---|---|
| J01 | Backend Developer | Node.js, PostgreSQL, REST APIs, Docker, Redis |
| J02 | Frontend Engineer | React, TypeScript, JavaScript, CSS, Accessibility |
| J03 | Machine Learning Engineer | Python, PyTorch, scikit-learn, ML pipelines, model evaluation |
| J04 | DevOps Engineer | Linux, Docker, Kubernetes, CI/CD, Terraform |
| J05 | Full-Stack Engineer | React, Node.js, PostgreSQL, REST APIs, TypeScript, Docker |

## Ground-truth rubric (freeze before ranking)

Relevant means hands-on evidence in a project or experience entry for at least 60% of a job's required skills. Skills-list-only claims do not count. Coursework without implementation evidence does not count as hands-on project evidence.

The candidate-code labels below are based on the resume text before any ranking run. They are not database IDs. Do not tune them to match the ranker output.

| Job | Relevant candidate codes |
|---|---|
| J01 | C01, C05, C06 |
| J02 | C02, C05, C07 |
| J03 | C03 |
| J04 | C04 |
| J05 | C01, C05, C06 |

## Important interpretation note

Applied exactly the guide's 60% evidence threshold to six requirements (at least four evidenced). C01 and C06 demonstrate five of six; they are backend-oriented and do not claim React experience. This is a useful limitation of a percentage-only rubric and should be retained transparently.

These labels are frozen before ranking. Do not change them after seeing model output. After database insertion, map candidate codes and job codes to the actual database IDs returned by the API; do not assume IDs.

## Upload notes

- Resume route: `POST /resumes`.
- Multipart field name: `resume`.
- Upload using a student JWT because `student_id` is set from the authenticated user.
- Resume worker must be running; wait until every uploaded resume reports `ready` through `GET /resumes/:id`.
- Job route: `POST /jobs`.
- Create jobs using the recruiter JWT; the route takes `title`, `description`, and `required_skills`.
- Record the IDs returned by the database/API in a separate mapping before creating the final `evaluation/labels.json`.
- Do not commit JWTs or API keys.
