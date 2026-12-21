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
| `POST /api/matches/:id/simulate` | Admin only. `{ action: "start" \| "stop" \| "reset" \| "speed", intervalMs? }` |

Auth is a bearer token: `Authorization: Bearer <token>`. Overs are 1-based (`over: 1` is the first over).

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth and roles | Done |
| M2 Live feed and scorecard | Done (server) |
| M3 Realtime WebSocket | Not started |
| M4 Predictions | Not started |
| M5 Fan chat | Not started |
| M6 AI commentary and Ask the match | Not started |
| M7 Web client | Not started |

## AI usage log

| Date | Tool | Used for |
| --- | --- | --- |
| 2026-12-21 | Claude Code | Problem analysis, design doc, Phase 1 server scaffold, cricket engine and tests |
