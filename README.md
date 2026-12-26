# Krikbuzz Live

Real-time, mobile-first cricket match centre: ball-by-ball scoring, over predictions, leaderboard, moderated fan chat and grounded AI.
Built to the *Krikbuzz Live System Architecture* blueprint. The always-live demo match has the id **`demo`**.

| Layer | Tech |
|---|---|
| Web | Next.js 15, TypeScript, Tailwind CSS, Zustand (PWA) |
| API | Node.js, Express 5, Zod |
| Realtime | native WebSocket (`ws`) |
| Storage | PostgreSQL 16 (plain SQL migrations, `pg`) |
| Jobs / fan-out | Redis, BullMQ, Redis Pub/Sub |
| AI | Groq (OpenAI-compatible API) with deterministic fallbacks |
| Auth | JWT + bcrypt, roles enforced on the server |
| Tests | Vitest, Supertest, custom 50-client WebSocket load client |

## Quick start

Requirements: Node 20+, PostgreSQL 16, Redis 7 (`docker compose up -d` starts both).

```bash
cp .env.example .env            # set JWT_SECRET; GROQ_API_KEY is optional
npm install
npm run db:migrate              # also done automatically on server start
npm run db:seed                 # demo match + admin (dev default: admin@krikbuzz.live / admin12345)
npm run dev:api                 # API + WebSocket + simulator + workers on :4000
npm run dev:web                 # web client on :3000
```

Open http://localhost:3000. The demo match is already bowling a ball every 2.5 s.

Run API and worker as separate processes (production shape):

```bash
EMBED_WORKERS=false npm run dev:api     # HTTP + WebSocket only (scale this horizontally)
npm run dev:worker                      # outbox publisher, AI jobs, the single simulator owner
```

## Tests and verification

```bash
npm test                 # 104 tests: unit, integration (real Postgres + Redis), contract
npm run typecheck
npm run load -- --clients 50 --balls 10      # 50-client WebSocket load test against a running API
npm run load -- --api https://your-api.example.com   # same, against a deployed URL
```

Integration tests create a throw-away `krikbuzz_test` database and Redis db 1; development data is never touched.
The load client reports min/p50/p95/p99/max commit-to-receipt latency, disconnects several clients, generates more balls,
reconnects them with their last sequence and verifies there are no gaps, duplicates or reordering (exit code 1 on failure).
It uses the database commit timestamp as the start of the clock; when client and server are on different hosts, run it on
a host with NTP-synchronised time or read the clock offset estimate it derives from `hello.serverTime`.

## Environment

See `.env.example`. Required: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET` (required in production), `FRONTEND_URL` (CORS and
WebSocket origin allow-list, comma separated), `PORT`, `SIMULATOR_ENABLED`. Optional: `GROQ_API_KEY`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`
(an admin is provisioned only from these; production never gets a default password), `BALL_INTERVAL_MS` (default 2500, must stay ≤ 3000
for the "one ball every three seconds" requirement), `MAX_OVERS` (default 5). Web: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`.
Secrets stay on the backend; logs redact passwords, tokens and keys.

## Deployment

* **Web**: Vercel (or any Node host). Set `NEXT_PUBLIC_API_URL` to the API origin.
* **API + worker**: any host with *persistent* processes and long-lived WebSockets (Fly.io, Railway, Render, a VM). **Not** serverless:
  the simulator and sockets must stay up. Run N API instances (`EMBED_WORKERS=false`) behind a load balancer plus one or more workers;
  the database lease guarantees only one simulator generates balls even if several workers run.
* **Data**: managed PostgreSQL and Redis. Run `npm run db:migrate` on deploy (it is advisory-locked and idempotent) and seed the demo match
  and admin with `ADMIN_PASSWORD` set.
* Health: `GET /api/health` (liveness), `GET /api/health/ready` (database + Redis), admin-only `GET /api/metrics`.

## What was verified (in the build sandbox)

* 104 automated tests pass; both packages typecheck; `next build` succeeds.
* Headless-browser walkthrough of the production build against the live stack: signup, live feed, prediction, chat (clean and abusive),
  Ask, offline then reconnect, admin guard.
* 50 clients on one instance: 0 gaps, 0 duplicates, 0 reordering, max commit-to-receipt 10 ms (single host); 10 clients disconnected and replayed in order.
* Two API instances plus a standalone worker all trying to simulate: exactly one lease owner, 165 contiguous sequence numbers, clients on
  the second instance served through Redis fan-out.
* Every ball had commentary and innings summaries were generated (with no Groq key, via the deterministic path).

**Not verified here:** the live Groq call path (the sandbox cannot reach `api.groq.com`; the provider code is exercised with mocked
providers in tests, including hallucination rejection), and a deployment on a public host. Both need your keys and hosting account.
See `docs/DECISIONS.md` for deviations and interpretations.

## Test logins

- **Admin**: `admin@krikbuzz.live` / `admin12345` (dev default; set `ADMIN_PASSWORD` in production)
- **Fan**: Sign up via `/signup` or `POST /api/auth/signup`

## Feature status

| Feature | Status | Notes |
|---|---|---|
| Live ball-by-ball WebSocket feed | Working | Native `ws` + Redis Pub/Sub fan-out, sequence-numbered replay on reconnect |
| Over predictions & leaderboard | Working | Server-validated predictions, live leaderboard updates |
| Moderated fan chat | Working | Profanity/abuse filtering on server |
| Grounded AI commentary & Ask | Working | Groq API with deterministic fallback; grounded against match state |
| Admin simulator & controls | Working | Role-guarded (`admin`), DB lease for single simulator owner |
| PWA / offline reconnect | Working | Reconnects with last sequence number, no gaps or duplicates |

## AI usage log

| Area | Tool / Model | Purpose | Author review |
|---|---|---|---|
| Architecture & implementation | AI coding assistant | Monorepo scaffolding, API, WebSocket fan-out, Next.js UI, tests | Reviewed & verified |
| Runtime AI features | Groq (OpenAI-compatible) | Ball-by-ball commentary, innings summaries, grounded Ask Q&A | Deterministic fallback verified; live Groq requires `GROQ_API_KEY` |

More: `ARCHITECTURE.md`, `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/DECISIONS.md`.
