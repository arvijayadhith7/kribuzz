# API reference

Errors are JSON: `{ "error": "<code>", "message": "...", ...extra }`. Protected routes need `Authorization: Bearer <token>`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | – | `{status:"ok"}` |
| GET | `/api/health/ready` | – | database + Redis, 503 when degraded |
| GET | `/api/metrics` | admin | publish delay, ws connections, replay gaps, AI failures… |
| POST | `/api/auth/signup` `{email,password,name}` | – | 201 `{token,user}`; always role `fan`; 409 `email_taken`; password ≥ 8 |
| POST | `/api/auth/login` `{email,password}` | – | 200 `{token,user}`; 401 generic; 429 after 10 tries/min |
| GET | `/api/auth/me` | user | `{user}` |
| GET | `/api/matches` | – | `{matches:[…]}` each with score, target/required, `nextOver` |
| GET | `/api/matches/:id` | – | `{match}` snapshot |
| GET | `/api/matches/:id/balls?since=<seq>&limit=` | – | `{balls:[…], latestSeq, hasMore}` ascending; `since` exclusive |
| GET | `/api/matches/:id/scorecard` | – | batting, bowling, extras, fall of wickets per innings of the current cycle |
| GET | `/api/matches/:id/commentary` | – | latest commentary lines |
| GET | `/api/matches/:id/summaries` | – | innings highlights (3 each) |
| POST | `/api/matches/:id/predictions` `{innings,over,bucket}` | user | 201; 409 `already_predicted` / `over_locked` / `innings_over`; 400 validation |
| GET | `/api/matches/:id/predictions/me` | user | your predictions + scoring rules |
| GET | `/api/matches/:id/leaderboard` | optional | `{leaderboard:[…], me}` |
| POST | `/api/matches/:id/chat` `{text}` | user | 201 `{message}`; 429 + `Retry-After` (5 / 10 s); 422 `message_rejected`; 503 `moderation_unavailable` |
| GET | `/api/matches/:id/chat` | – | approved history |
| POST | `/api/matches/:id/ask` `{question}` | optional | `{answer, intent, refused, source}`; 20/min |
| POST | `/api/matches/:id/simulate` `{action}` | **admin** | `ball`, `over`, `pause`, `resume`, `speed` (+`intervalMs`), `reset`; fans get 403 |
| GET | `/api/matches/:id/simulator` | admin | lease owner, fence token, heartbeat age, paused, interval |

## WebSocket `/ws?matchId=<id>&since=<seq>`
Messages (JSON): `hello`, `ball`, `replay_done`, `resync`, `commentary`, `leaderboard`, `over_result`, `chat`, `innings_end`,
`innings_summary`, `match_status`, `wicket`, `pong`. Only `ball` has a top-level `seq`.

```json
{"type":"ball","matchId":"demo","seq":131,"ball":{"over":3,"ballInOver":2,"batter":"…","bowler":"…","runs":4,"extras":0,"wicket":false,"legal":true,"score":{"runs":42,"wickets":1,"legalBalls":14,"overs":"2.2","runRate":18}},"score":{…},"createdAt":"2026-12-26T07:00:00.000Z"}
```
Replayed balls carry `replay:true`. Omit `since` to receive live events only. Client may send `{"type":"ping"}`.
Handshake errors: 400 (bad params), 403 (origin not allowed); unknown match closes with code 4404.
