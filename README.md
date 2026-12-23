# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

**Live:** https://krikbuzz-live-qkwk.onrender.com

> Work in progress. Feature status and the AI usage log are kept up to date below.

## Stack

- **Server:** Node + TypeScript, Express, native WebSockets (`ws`), PostgreSQL (`pg`)
- **Web page:** React + TypeScript, built with Vite and served by the same server
- **Database:** Supabase Postgres (free tier)
- **Hosting:** Render free web service (see `render.yaml`)

## Run locally

Requires Node 20+ and a Postgres database (a Supabase project works).

```bash
npm install
cp .env.example .env    # then fill in DATABASE_URL and the other values
npm run dev             # server on :8080: migrations, demo match, simulator
npm run dev:web         # web page on http://localhost:5173 (second terminal)
npm test
```

To run it as deployed, use `npm run build && npm start` and open `http://localhost:8080`.

## API (required contract)

| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` `{email, password, name}` | `{ token, user }`, role is always `fan` |
| `POST /api/auth/login` `{email, password}` | `{ token, user }` |
| `GET /api/matches` | All matches with the live score |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`, every ball with `seq > since`, ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Every ball with `seq > since`, then live balls. Without `since`, live balls only |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | Login needed. `bucket` is `0-5`, `6-10` or `11+`. 409 `over_locked` once the over's first ball is bowled, 409 `already_predicted` for a second try |
| `GET /api/matches/:id/predictions` | Login needed. Your predictions for the match being played now |
| `GET /api/matches/:id/leaderboard?scope=all\|current` | `{ leaderboard: [...] }`, top 20. `all` (default) covers every demo match, `current` only this one |
| `POST /api/matches/:id/chat` `{text}` | Login needed, up to 300 characters. 422 if moderation blocks it, 429 after 5 messages in 10 seconds |
| `GET /api/matches/:id/chat` | The latest 50 messages |
| `POST /api/matches/:id/simulate` | Admin only. `{ action: "start" \| "stop" \| "reset" \| "speed", intervalMs? }` |

Auth is a bearer token: `Authorization: Bearer <token>`. Overs are 1-based (`over: 1` is the first over).

### WebSocket messages

| `type` | When | Fields |
| --- | --- | --- |
| `welcome` | Once, on connect | `matchId`, `lastSeq`, `paused` |
| `status` | An admin pauses or resumes the match | `matchId`, `paused` |
| `ball` | Each delivery, same shape as `GET /balls` | `seq` (goes up by 1), `over`, `ballInOver`, `runsBat`, `extras`, `wicket`, `score`, ... |
| `cycle` | The demo match restarts | `matchId`, `cycle` (`seq` keeps increasing) |
| `leaderboard` | An over ends and points change | `matchId`, `current`, `all` |
| `chat` | A fan's message passes moderation | `id`, `user`, `text`, `createdAt` |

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
| M2 Live feed and scorecard | Done |
| M3 Realtime WebSocket | Done |
| M4 Predictions and leaderboard | Done: 10 points for the right range, 3 for the one next to it |
| M5 Fan chat | Done with a word filter; the AI moderation check comes with M6 |
| M6 AI commentary and Ask the match | Not started |
| M7 Web client | Scoreboard, feed, scorecard, predictions, leaderboard, chat, login and admin controls done; AI to follow |

## AI usage log

| Date | Tool | Used for |
| --- | --- | --- |
| 2026-12-21 | Claude Code | Problem analysis, design doc, Phase 1 server scaffold, cricket engine and tests |
| 2026-12-22 | Claude Code | WebSocket hub, safe handover between instances, reconnect tests, load script, web page design and build |
| 2026-12-23 | Claude Code | Predictions, leaderboard, chat, rate limit and word filter, with tests and the page for them |
