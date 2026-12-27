# Distributed Online Judge

A production-grade, distributed code execution engine (Mini LeetCode) built with **Node.js, TypeScript, Fastify, BullMQ, Redis, PostgreSQL (Neon), and hardened Docker sandboxes**, deployed end-to-end on **$0/month** infrastructure.

**🔗 Live Demo:** [code.anishprime.in](https://code.anishprime.in)

---

## 📑 Table of Contents

- [Architecture](#-architecture)
- [Key Engineering Highlights](#-key-engineering-highlights)
- [Load Test Benchmarks](#-load-test-benchmarks-k6)
- [Tech Stack](#-tech-stack)
- [Local Development](#-local-development)
- [Testing](#-testing)

---

## 🏗 Architecture

```text
                        ┌──────────────────────────────┐
                        │   Cloudflare Pages (React)   │
                        │     code.anishprime.in       │
                        └──────────────┬───────────────┘
                                       │ HTTPS / SSE
                        ┌──────────────▼───────────────┐
                        │      Cloudflare Tunnel       │
                        │   api-judge.anishprime.in    │
                        └──────────────┬───────────────┘
                                       │
┌──────────────────────────────────────▼──────────────────────────────────────┐
│                     Azure VM (Standard_B2ats_v2 · PM2)                      │
│                                                                             │
│  ┌─────────────────────────┐          ┌──────────────────────────────────┐  │
│  │  Fastify API (Port 3000)│          │   BullMQ Worker + Dockerode      │  │
│  │  • Redis Rate Limiter   │          │   • Single-container reuse       │  │
│  │  • SSE Verdict Stream   │          │   • Strategy Pattern (C++/Py/JS) │  │
│  └──────┬───────────┬──────┘          └─────────▲──────────────────┬─────┘  │
│         │           │                           │                  │        │
│         │ Enqueue   │ Pub/Sub           Consume │                  │ Exec   │
│         ▼           ▼                           │                  ▼        │
│  ┌─────────────────────────┐                    │     ┌──────────────────┐  │
│  │     Redis 7 (Local)     ├────────────────────┘     │ Hardened Docker  │  │
│  │  BullMQ + Rate Limits   │                          │   Sandboxes      │  │
│  └─────────────────────────┘                          │ (g++ / py / node)│  │
│         │                                             └──────────────────┘  │
└─────────┼───────────────────────────────────────────────────────────────────┘
          │ Drizzle ORM (SSL)
          ▼
┌──────────────────────────────┐
│  Neon Serverless PostgreSQL  │
│   Problems · Cases · Runs    │
└──────────────────────────────┘
```

---

## ✨ Key Engineering Highlights

| Feature | Details |
| :--- | :--- |
| **Hardened Multi-Language Sandboxing** | Executes untrusted C++20, Python 3, and JavaScript (Node.js) inside ephemeral Docker containers |
| **Single-Container Reuse** | Compiles once and runs all test cases via `docker exec` inside a single container lifecycle, avoiding repeated cold-start overhead |
| **Asynchronous Decoupling** | Fastify validates, persists (`PENDING`), and enqueues submissions into BullMQ (`202 Accepted`), keeping API latency sub-10 ms even under heavy Docker CPU contention |
| **Real-Time Verdicts** | Streams live verdicts over Server-Sent Events (SSE), which are unidirectional, firewall-friendly over Cloudflare Tunnel, and lower overhead than full-duplex WebSockets |
| **Distributed Rate Limiting** | Redis-backed `@fastify/rate-limit` with `trustProxy: true` to throttle per-client IP behind Cloudflare Tunnel |
| **Automated CI/CD** | GitHub Actions builds the frontend and runs an 8-test adversarial sandbox suite on every push; green `main` builds deploy to Azure via SSH + PM2 |

### 🔒 Sandbox Security Controls

| Control | Setting | Purpose |
| :--- | :--- | :--- |
| Network | `--network=none` | No network access |
| Filesystem | Read-only rootfs, 64 MB `tmpfs` at `/tmp` | Limits writes |
| Process limit | `PidsLimit: 64` | Fork-bomb protection |
| Memory | Matching `Memory` and `MemorySwap` cgroup limits | No swap escape |
| Capabilities | `CapDrop: ['ALL']` | Drops all Linux capabilities |
| Privileges | `no-new-privileges` | Blocks privilege escalation |
| User | UID 1001 | Non-root execution |

### 🧾 Verdict Codes

| Code | Meaning |
| :---: | :--- |
| `AC` | Accepted |
| `WA` | Wrong Answer |
| `TLE` | Time Limit Exceeded |
| `MLE` | Memory Limit Exceeded |
| `RE` | Runtime Error |
| `CE` | Compilation Error |

---

## 📊 Load Test Benchmarks (k6)

Tested locally with `grafana/k6`, ramping up to **15 concurrent virtual users** submitting mixed C++20 and Python 3 solutions over a **40-second window** ([`loadtest/k6-submissions.js`](loadtest/k6-submissions.js)).

| Metric | Result |
| :--- | :--- |
| Submissions Completed | 84 / 84 (100% Accepted) |
| HTTP Failure Rate | 0.00% (0 / 789 requests) |
| API Enqueue Latency (p95) | 9.44 ms (avg 6.48 ms, median 4.63 ms) |
| End-to-End Verdict Latency (avg / p95) | 4.23 s / 7.97 s (queue + compile + Docker exec) |
| Sustained Throughput (1 Worker) | 1.92 submissions/sec (~115/min) |

---

## 🛠 Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React, TypeScript, Vite, Monaco Editor, Tailwind CSS (Cloudflare Pages) |
| **API & Queue** | Node.js 22, Fastify, BullMQ, Redis 7 |
| **Execution Engine** | Dockerode, Custom Alpine/GCC Hardened Images |
| **Database** | PostgreSQL (Neon Serverless), Drizzle ORM |
| **Infra & CI/CD** | Azure VM (Standard_B2ats_v2), PM2, Cloudflare Tunnel, GitHub Actions, k6 |

---

## 💻 Local Development

### 1. Start local PostgreSQL and Redis

```bash
docker compose up -d
```

### 2. Install dependencies

```bash
npm install
cd packages/worker && npm install && cd ../..
```

### 3. Build hardened sandbox images

```bash
docker build -t judge-cpp -f docker/cpp.Dockerfile docker/
docker build -t judge-python -f docker/python.Dockerfile docker/
docker build -t judge-js -f docker/js.Dockerfile docker/
```

### 4. Push schema and seed DSA problems

```bash
npx drizzle-kit push
npx tsx packages/shared/src/db/seed.ts
```

### 5. Run the services (each in a separate terminal)

```bash
# Terminal 1: API
npx tsx packages/api/src/server.ts
```

```bash
# Terminal 2: Worker
npx tsx packages/worker/src/worker.ts
```

```bash
# Terminal 3: Frontend
cd packages/web && npm run dev
```

---

## 🧪 Testing

### Adversarial security tests

The 8-test suite covers fork bomb, network exfiltration, filesystem write, TLE, MLE, CE, RE, and AC.

```bash
npx tsx packages/worker/src/test-adversarial.ts
```

### Load tests

> **Note:** Start the API with `RATE_LIMIT_MAX=2000` first.

```bash
docker run --rm -i --network=host grafana/k6 run - < loadtest/k6-submissions.js
```
