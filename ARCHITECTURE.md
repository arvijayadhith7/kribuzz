# Architecture

```
Browser (Next.js PWA) ── REST + WebSocket ──► API instances (Express + ws hub)  ×N
                                                │         ▲
                                   PostgreSQL ◄─┘         │ Redis Pub/Sub  km:m:<matchId>
                                   (source of truth)      │
Worker: simulator (lease owner) → commit txn ─► outbox ─► outbox publisher
        BullMQ: commentary, innings summary ──► Groq (optional) / deterministic fallback
```

## One transaction per ball (`apps/api/src/engine/commit.ts`)
Under `SELECT … FROM matches FOR UPDATE` the commit: (1) verifies the simulator fencing token, (2) applies the pure scoring rules,
(3) inserts the ball with `seq = matches.latest_seq + 1`, (4) updates the innings row and `latest_seq`, (5) writes the `ball` outbox
event (and `wicket`), (6) locks predictions for an over on its first delivery, (7) scores predictions when the over completes (or the
innings ends), updating the leaderboard and emitting `over_result` / `leaderboard`, (8) rolls the innings or the match cycle over.
Either all of it commits or none of it does. AI jobs are enqueued only *after* commit, so AI can never delay or break the feed.

## Outbox → Redis → sockets
`OutboxPublisher` reads pending rows in id order inside a transaction guarded by a transaction-scoped advisory lock (so at most one
batch is publishing cluster-wide, preserving order), publishes to Redis, then marks rows published. Delivery is at-least-once: clients
and the hub dedupe balls by `seq`. The commit hook kicks the publisher immediately; a 200 ms poll is the safety net.
Every API instance pattern-subscribes to `km:m:*` and hands events to local match rooms.

## WebSocket hub (`websocket/hub.ts`)
`GET /ws?matchId=<id>&since=<seq>`. On connect the client is registered and **buffering starts first**; a per-client serial queue then
runs: capture the durable high-water mark → replay `(since, latest]` from PostgreSQL in pages → emit `replay_done` → drain buffered live
events in order. Rules: balls with `seq ≤ lastSent` are dropped (dedupe); `seq > lastSent+1` triggers a gap fill from PostgreSQL before
delivery; non-ball events never touch the ball sequence. Pub/Sub is not durable, so every 1.5 s each room is reconciled against
`matches.latest_seq`. Slow clients are protected: per-client queue cap (1000) and socket send-buffer cap (1 MB); offenders are closed with
code 1013 and simply replay on reconnect. Ping/pong heartbeat every 20 s terminates dead sockets. A client whose `since` is ahead of the
server, or more than 5000 balls behind, receives `resync` and refetches via REST.

## Simulator ownership
`simulator_leases(match_id, owner, fence, expires_at)`. Acquire/renew is a single upsert that succeeds only for the current owner or after
expiry; a takeover increments `fence`. Every commit re-checks `owner + fence + not expired` inside the ball transaction, so a paused or
partitioned "zombie" owner is rejected (`LeaseLostError`) and cannot produce duplicate balls. The sequence lives on the match row and is
never reset by innings changes, new cycles, resets or restarts.

## Predictions
Unique `(user_id, innings_id, over)` in the database (`innings_id` identifies innings number + match cycle). `POST /predictions` takes the same
innings row lock as the ball commit, so a prediction either lands before the over's first delivery (and is locked by that commit) or sees
`last_over_started ≥ over` and gets `409 over_locked`. No client time or points are trusted. Scoring runs once, guarded by
`status='locked'` under row locks. Predictions for overs that can no longer be bowled become `void`.

## AI (`modules/ai`)
* **Commentary**: one BullMQ job per ball (`jobId = c-<match>-<seq>`, idempotent), 3 attempts with exponential backoff, validated LLM output
  (≤220 chars, numbers must exist in the delivery facts, must name a player of that delivery), deterministic factual fallback on final failure.
  A DB reconciler re-enqueues any ball still missing commentary.
* **Ask the match**: rule-based intent → statistics computed from stored balls → optional LLM *rephrasing* of the verified answer. The model output
  is discarded unless every number it contains is in the verified facts. Speculation, off-topic and prompt-injection questions are refused.
* **Moderation**: rules first, optional LLM second. LLM configured but failing ⇒ fail closed (`503`, retryable). Chat text is wrapped as data.
* **Innings summary**: three highlights from the scorecard, cached by `(innings_id, data_version)`.

## Frontend
Zustand store is updated only from ordered events; REST gives the initial snapshot and recovery. `LiveSocket` reconnects with jittered backoff using
`since = last applied seq` (persisted in localStorage), refuses to apply out-of-order balls (closes and replays instead), and shows
Connecting / Live / Reconnecting / Offline. Offline: the last snapshot is shown with a clear "cached" banner; a service worker caches the app shell.
Accessibility: skip link, tab roles with arrow-key navigation, `aria-live` for the score/feed/chat, labelled forms, visible focus, reduced motion.
