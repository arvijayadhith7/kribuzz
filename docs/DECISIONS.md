# Decisions, interpretations and deviations

## Interpretations the blueprint asked us to document
* **Adjacent buckets (§9).** "3 for the next bucket" is implemented as: 10 points for the exact bucket, **3 points when the prediction is one
  bucket away from the actual bucket in either direction** (0-5↔6-10, 6-10↔11+), otherwise 0. `0-5` vs `11+` scores 0. It is one function
  (`predictionPoints` in `packages/shared`) with tests; change it there if the evaluation contract means "only the next higher bucket".
* **What an "over total" is.** Runs off the bat plus wides and no-balls for every delivery with that over number (illegal deliveries belong to the
  over they are bowled in). Byes/leg-byes are not modelled.
* **Which overs can be predicted.** Any not-yet-started over of the *current* innings up to the over limit. An over locks on its first delivery,
  even a wide. An innings that ends mid-over scores that over with its partial total; overs that can no longer happen are `void`.
* **Strike/bowlers.** Odd runs off the bat rotate strike, strike swaps at the end of an over, bowlers rotate through five without bowling consecutive overs.
  A wide gives 1 extra, a no-ball 1 extra plus bat runs, and neither is a legal ball. Run-outs are not credited to the bowler.
* **Cycles.** After the second innings the match instantly starts a new cycle with the teams alternating who bats first, so the feed never pauses.
  The ball sequence continues; `latestSeq` is global to the match. `MAX_OVERS` defaults to 5 so a full cycle takes about 3 minutes.
* **Ask the match** is public but rate limited; unsupported questions return `200` with `refused:true` and a refusal message.
* **Unknown-time questions** ("who will win?") are refused rather than speculated on.

## Deviations from the proposed stack
* **Plain SQL + `pg` instead of Prisma.** The build sandbox blocks Prisma's engine download (`binaries.prisma.sh`), so Prisma could not be
  generated or tested. The schema is in `apps/api/src/db/migrations/001_init.sql` with all constraints the blueprint asks for. `apps/api/prisma/`
  from the proposed layout is `apps/api/src/db/`. A Prisma schema can be introspected from it (`prisma db pull`) on a machine with network access.
* **Moderation without a key** is rule based (profanity, slurs, threats, direct insults, masked profanity, links, spam). With `GROQ_API_KEY` a
  second LLM pass runs and failures fail closed. Rule lists are intentionally conservative ("stupid shot" passes, "you stupid" does not).
* **Admin provisioning** comes from `ADMIN_EMAIL`/`ADMIN_PASSWORD` at seed time. In development a default password is used and printed; production never gets one.

## Delivery semantics
Outbox → Redis is at-least-once; the hub and client dedupe balls by `seq`. Non-ball events (commentary, chat, leaderboard) may repeat after a
crash between publish and mark; the client dedupes chat by id and commentary by `ballSeq`.

## Scaling to 100,000 fans: first likely bottleneck
Measured here (single host): ball message ≈ **660 bytes** (max 680), commentary ≈ **157 bytes** (the blueprint assumed 500 bytes per ball).
50 clients: max commit→receipt 10 ms. These are the only *measured* numbers; the rest are stated assumptions.

* **Bandwidth.** 100,000 × 660 B ≈ 66 MB per ball; with commentary ≈ 82 MB. At one ball per 2.5 s ≈ 26–33 MB/s (≈ 210–260 Mbit/s) sustained egress
  before TLS/TCP/WebSocket framing, chat, leaderboard and reconnect replays. A single NIC/instance and the platform's egress price/limits get hit first.
* **Per-process fan-out CPU.** A Node process doing `ws.send` to 100k sockets per ball is on the order of a second of CPU (assuming ~10 µs per send; **not measured**),
  which would break the 1 s target. Mitigation: shard to ~10–20 API instances of 5–10k sockets each (each receives one Redis message per ball), and
  serialise once per event (already done: raw JSON is forwarded, not re-encoded per client).
* **PostgreSQL is not on the per-fan path.** Per ball it takes one write transaction, plus one reconcile read per active room per instance every 1.5 s, not per client.
  The risk is a **reconnect storm** (e.g. a deploy or network blip): thousands of clients replaying from PostgreSQL at once. Mitigations in place: replay cap of 5000 balls
  then `resync`, paged replay, client backoff with jitter. Next steps: cache the last N balls in Redis and serve replays from it, and add admission control.
* **Redis Pub/Sub** carries one small message per event per instance (not per fan), so it is not the first limit; it is a single hop, so use a managed Redis with failover.
* **Other levers** (not built): regional hubs behind a CDN/edge for static reads, `permessage-deflate` (trades CPU for bandwidth), binary frames, delta payloads,
  and per-client backpressure policies. Validate with the included load client at increasing `--clients`, ideally from several machines.
