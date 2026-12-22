# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

**Live:** https://krikbuzz-live-qkwk.onrender.com (health: `/api/health`, matches: `/api/matches`)

> Work in progress. Feature status and the AI usage log are kept up to date below.

## Stack

- **Server:** Node + TypeScript, Express, native WebSockets (`ws`), PostgreSQL (`pg`)
- **Database:** Supabase Postgres (free tier)
- **Hosting:** Render free web service (see `render.yaml`)

## Run locally

Requires Node 20+ and a Postgres database (a Supabase project works).

```bash
npm install
cp .env.example .env    # then fill in DATABASE_URL and the other values
npm run dev             # runs migrations, seeds the demo match, starts the simulator
npm test
```

The server listens on `http://localhost:8080`.

## API (required contract)

| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` `{email, password, name}` | `{ token, user }`, role is always `fan` |
| `POST /api/auth/login` `{email, password}` | `{ token, user }` |
| `GET /api/matches` | All matches with the live score |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`, every ball with `seq > since`, ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Every ball with `seq > since`, then live balls. Without `since`, live balls only |
| `POST /api/matches/:id/simulate` | Admin only. `{ action: "start" \| "stop" \| "reset" \| "speed", intervalMs? }` |

Auth is a bearer token: `Authorization: Bearer <token>`. Overs are 1-based (`over: 1` is the first over).

### WebSocket messages

| `type` | When | Fields |
| --- | --- | --- |
| `welcome` | Once, on connect | `matchId`, `lastSeq` |
| `ball` | Each delivery, same shape as `GET /balls` | `seq` (goes up by 1), `over`, `ballInOver`, `runsBat`, `extras`, `wicket`, `score`, ... |
| `cycle` | The demo match restarts | `matchId`, `cycle` (`seq` keeps increasing) |

To reconnect, open the socket again with `since` set to the last `seq` you received. The last 3 demo matches are kept, so a fan away for longer than that gets the oldest ball still stored onwards.

## Check the live feed

```bash
npm run load -- http://localhost:8080 50 30    # url, fans, seconds
```

Connects 50 fans, keeps cutting some of them off, and fails if any fan misses a ball, gets one twice or gets one out of order.

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth and roles | Done |
| M2 Live feed and scorecard | Done (server) |
| M3 Realtime WebSocket | Done (server) |
| M4 Predictions | Not started |
| M5 Fan chat | Not started |
| M6 AI commentary and Ask the match | Not started |
| M7 Web client | Not started |

## AI usage log

| Date | Tool | Used for |
| --- | --- | --- |
| 2026-12-21 | Claude Code | Problem analysis, design doc, Phase 1 server scaffold, cricket engine and tests |
| 2026-12-22 | Claude Code | WebSocket hub, safe handover between instances, reconnect tests, load script |
