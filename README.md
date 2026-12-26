# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

**Live:** https://krikbuzz-live-qkwk.onrender.com

How it works, the data model and the trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md).

## Test logins

| Role | Email | Password |
| --- | --- | --- |
| Fan | `fan@krikbuzz.test` | `howzat-demo-2026` |
| Admin | Shared privately with the reviewers | Never kept in this repo |

The scoreboard, feed and Ask the match need no login. You can also create your own fan account on the page. When you run it locally, the admin is whatever you set as `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`.

## Stack

- **Server:** Node + TypeScript, Express, native WebSockets (`ws`), PostgreSQL (`pg`)
- **Web page:** React + TypeScript, built with Vite and served by the same server
- **Database:** Supabase Postgres (free tier)
- **Between servers:** Redis pub/sub (Redis Cloud free plan). Optional: without `REDIS_URL`, one server works on its own
- **Hosting:** Render free web service (see `render.yaml`)

## Run locally

Requires Node 22.12+ and a Postgres database (a Supabase project works).

```bash
npm install
cp .env.example .env    # then fill in DATABASE_URL and the other values
npm run dev             # server on :8080: migrations, demo match, simulator
npm run dev:web         # web page on http://localhost:5173 (second terminal)
npm test
npm run check:ai        # optional: tests the real AI, needs GEMINI_API_KEY
```

To run it as deployed, use `npm run build && npm start` and open `http://localhost:8080`.

### Two servers

With `REDIS_URL` set in `.env`:

```bash
npm run build && npm run two
```

Open `http://localhost:8080` and `http://localhost:8081`. Both show the same match, and a chat message sent on one appears on the other. `server/test/cluster.test.ts` checks this with two real servers, and cuts Redis off in the middle of a match.

## API (required contract)

| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` `{email, password, name}` | `{ token, user }`, role is always `fan`. 400 for a reserved name such as "Admin", 429 after 40 sign-ups an hour from one address |
| `POST /api/auth/login` `{email, password}` | `{ token, user }`. 429 after 10 wrong passwords in 15 minutes |
| `GET /api/matches` | All matches with the live score |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`, every ball with `seq > since`, ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Every ball with `seq > since`, then live balls. Without `since`, live balls only |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | Login needed. `bucket` is `0-5`, `6-10` or `11+`. 409 `over_locked` once the over's first ball is bowled, 409 `already_predicted` for a second try |
| `GET /api/matches/:id/predictions` | Login needed. Your predictions for the match being played now |
| `GET /api/matches/:id/leaderboard?scope=all\|current` | `{ leaderboard: [...] }`, top 20. `all` (default) covers every demo match, `current` only this one |
| `POST /api/matches/:id/chat` `{text, room?}` | Login needed, up to 300 characters. `room` defaults to 1. 422 if moderation blocks it, 429 after 5 messages in 10 seconds |
| `GET /api/matches/:id/chat?room=1` | The latest 50 messages in a chat room |
| `POST /api/matches/:id/ask` `{question}` | `{ answer, source, facts }`. `facts` are the stored facts behind the answer. No login needed, 10 questions a minute |
| `GET /api/matches/:id/commentary?since=<seq>` | `{ commentary: [{ seq, text, source }] }`. Also on each ball from `GET /balls` as `commentary` |
| `GET /api/matches/:id/summaries` | `{ summaries: [...] }`, the latest innings reports with 3 highlights each |
| `POST /api/matches/:id/simulate` | Admin only. `{ action: "start" \| "stop" \| "reset" \| "speed", intervalMs? }` |
| `POST /api/matches/:id/chat/:messageId/hide` | Admin only. Hides one message from everyone |
| `POST /api/matches/:id/bans` `{userId, banned}` | Admin only. Bans a fan from chat and predictions, or lifts the ban |
| `GET /api/matches/:id/bans` | Admin only. Lists the banned fans |
| `GET /api/push-key` | `{ publicKey }`, which a browser needs to turn on wicket alerts |
| `POST /api/matches/:id/notifications` `{endpoint, keys}` | Turns on wicket alerts for this match, or for the next one between matches. No login needed. The body is the browser's own push subscription |
| `POST /api/matches/:id/notifications/stop` `{endpoint}` | Turns them off |

Auth is a bearer token: `Authorization: Bearer <token>`. Overs are 1-based (`over: 1` is the first over).

### WebSocket messages

| `type` | When | Fields |
| --- | --- | --- |
| `welcome` | Once, on connect | `matchId`, `lastSeq`, `paused`, `room` (this fan's chat room) |
| `status` | An admin pauses or resumes the match | `matchId`, `paused` |
| `ball` | Each delivery, same shape as `GET /balls` | `seq` (goes up by 1), `over`, `ballInOver`, `runsBat`, `extras`, `wicket`, `score`, ... |
| `cycle` | The demo match restarts | `matchId`, `cycle` (`seq` keeps increasing) |
| `leaderboard` | An over ends and points change | `matchId`, `current`, `all` |
| `chat` | A fan's message passes moderation | `id`, `room`, `user`, `text`, `createdAt` |
| `chats` | Several messages arrive within a quarter of a second | `matchId`, `messages` (each as in `chat`) |
| `chat_removed` | An admin hides a message or bans a fan | `matchId`, and `id` (one message) or `userId` (all of that fan's messages) |
| `commentary` | A few seconds after the balls it describes | `matchId`, `lines: [{ seq, text, source }]` |
| `summary` | An innings ends | `cycle`, `innings`, `summary`, `highlights` (3), `source` |

To reconnect, open the socket again with `since` set to the last `seq` you received. The last 3 demo matches are kept, so a fan away for longer than that gets the oldest ball still stored onwards.

Chat is split into rooms of about 500 fans. Everyone is in room 1 until it fills up. Add `&room=<n>` when reconnecting to return to the same room.

## How the AI is kept honest

The code works out the facts from stored balls, and the AI only puts them into words.

- **Ask the match:** the AI gets a numbered list of facts about the current match and must say which ones it used. The server then checks that every number and player in the answer appears in those facts. A failed answer is sent back once; if it fails again, the fan sees the stored facts instead. If the facts don't hold the answer, it refuses in fixed words.
- **Commentary:** balls go out first and the line follows, so a slow AI never delays the score. Lines are checked the same way, and any that mention something the data doesn't hold (shot direction, fielders, the crowd) are replaced by a rule-based line, marked `source: "template"`.
- **Free quota:** several balls share one request, and the AI is only called while someone is watching. A fan who has just arrived gets AI lines every few seconds. After 15 minutes with nobody new, the AI writes one group about every 5 minutes and plain lines fill in, so a forgotten tab can't use up the day's quota. Commentary uses a different model from Ask, so it can't use up what Ask needs.
- **If the AI is down:** the match, chat (word filter only) and plain questions such as "top scorer" keep working.

The check covers numbers and player names, not every possible wording mistake. `npm run check:ai` puts fair, tricky and hostile questions to the real model (about 15 requests).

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
| M5 Fan chat | Done: word filter first, then an AI check. Blocked messages get 422. Admins can hide a message or ban a fan |
| M6 AI commentary and Ask the match | Done |
| M7 Web client | Done: scoreboard with a live win chance, runs graph, feed, scorecard, predictions, leaderboard, chat, Ask, commentary, innings reports, login and admin controls. Phone and desktop layouts, keyboard use, and no violations in an axe scan (WCAG 2.2 AA rules) |
| G1 Two instances with Redis pub/sub | Done and tested with two real servers. The free host runs one instance, so use `npm run two` to see it |
| G2 Innings summary with 3 highlights | Done |
| Bonus: wicket notifications | Done: the bell in the header. They arrive with the site closed, show the win chance before and after, and stop when the match ends. On iPhone, add the site to the Home Screen first |
| Bonus: offline scorecard (opens without a signal, with the last score and its time) | Done |
| Bonus: voice Ask | Done: the microphone in the Ask tab. It uses the browser's own speech recognition, so it needs no key. Browsers without it, such as Firefox, don't show the button |

## AI usage log

| Date | Tool | Used for |
| --- | --- | --- |
| 2026-12-21 | Claude Code | Problem analysis, design doc, Phase 1 server scaffold, cricket engine and tests |
| 2026-12-22 | Claude Code | WebSocket hub, safe handover between instances, reconnect tests, load script, web page design and build |
| 2026-12-23 | Claude Code | Predictions, leaderboard, chat, rate limit and word filter, with tests and the page for them |
| 2026-12-24 | Claude Code | Ask the match, commentary, innings reports and AI moderation, with the fact checks and tests; endpoint tests, accessibility fixes, ARCHITECTURE.md; Redis between servers, chat rooms and batching; final checks and AI commentary pacing; page redesign built around a calculated win chance, runs graph, phone layout and scrolling fixes; stronger chat filter, and hiding messages and banning fans; login and sign-up limits, admin badge and security headers |
| 2026-12-25 | Claude Code | Wicket notifications, with their tests and a check in a real browser; layouts for foldables, upright tablets, phones on their side, small laptops and large monitors |
| 2026-12-26 | Claude Code | Offline scorecard, with its tests and a check in a real browser with the server cut off; asking by voice, with its tests and a check of Chrome's speech recognition |
