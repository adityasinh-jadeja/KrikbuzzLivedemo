# Architecture

Krikbuzz Live shows one always-live simulated cricket match to every fan at once. This document covers how it is put together, what is stored, and the trade-offs behind it. Setup and the API are in [README.md](README.md).

## Overview

```mermaid
flowchart TB
  subgraph Browser
    UI["React page"]
    Engine1["Cricket engine<br/>(same code as the server)"]
    UI --- Engine1
  end

  subgraph Server["Node server (Render)"]
    API["REST API<br/>Express"]
    Hub["WebSocket hub"]
    Sim["Ball simulator"]
    Match["Match service<br/>+ cricket engine"]
    Bus(["Event bus"])
    Fans["Predictions, chat<br/>and wicket alerts"]
    AI["AI services<br/>ask, commentary, summary"]
  end

  DB[("PostgreSQL<br/>Supabase")]
  Redis(["Redis pub/sub"])
  Other["Other servers<br/>(same code)"]
  LLM["Gemini"]
  Push["Browser push services<br/>Google, Apple, Mozilla, Microsoft"]

  UI -- "login, predict, chat, ask" --> API
  Hub -- "balls, chat, leaderboard, commentary" --> UI
  Sim --> Match
  Match -- "1. save" --> DB
  Match -- "2. then publish" --> Bus
  API --> Match & Fans & AI
  Fans --> DB
  Fans --> Bus
  Bus --> Hub & Fans & AI
  AI --> DB
  AI --> Bus
  AI -- "facts in, words out" --> LLM
  Fans -- "wickets" --> Push
  Push -- "arrives with the site closed" --> UI
  Bus <--> Redis
  Redis <--> Other
```

Each server process does everything, and several can run side by side. The page, the API and the WebSocket share one address, so there is no cross-origin setup and one thing to deploy.

| Part | Where | Job |
| --- | --- | --- |
| Cricket engine | `server/src/cricket` | Pure rules: applies a ball to the match, builds the scorecard, scores predictions. No I/O |
| Match service | `server/src/match` | The only code that writes balls. Keeps the live state and recent balls in memory |
| Simulator | `server/src/match/simulator.ts` | Bowls a ball every 2.5 s and starts a new match when one ends |
| WebSocket hub | `server/src/ws/hub.ts` | Replays missed balls, then sends live ones to every fan. Sends chat to one room at a time |
| Redis relay | `server/src/lib/redis.ts` | Passes live events between servers |
| Fans | `server/src/fans` | Predictions, leaderboard, chat, moderation, wicket alerts |
| AI | `server/src/ai` | Facts, Ask the match, commentary, innings summaries, and the checks on AI text |
| Page | `client/src` | Works out the board and scorecard from the balls it receives, with the server's own engine |

## The life of a ball

1. The simulator picks an outcome and the engine applies it to the match.
2. One database transaction raises `matches.last_seq` by 1, stores the ball under that number and, if the ball ends an over, awards the prediction points.
3. Only after the commit is the ball published. No fan can see a ball that isn't stored.
4. The hub turns it into text once and sends it to every fan.
5. Commentary, leaderboard and summary follow as separate messages. None of them can delay a ball.

On the other servers, a short Redis message says the match changed. Each one then reads the new ball from the database and sends it to its own fans.

## Reconnecting without missing a ball

Every ball has a `seq` that goes up by 1 and never resets, even when a new match starts. A fan reconnects with the last `seq` they saw.

```mermaid
sequenceDiagram
  participant F as Fan
  participant H as Hub
  participant M as Match service
  Note over F: Has balls up to 105, then loses network
  F->>H: connect, since=105
  H->>H: Join the live room, hold new balls
  H->>M: Balls after 105?
  M-->>H: 106, 107, 108
  Note over H: Ball 109 is bowled and held
  H->>F: 106, 107, 108
  H->>F: 109, then live
```

The order matters. Joining the room **before** reading the missed balls means a ball bowled in between is held, not lost. The hub also remembers the last `seq` sent to each fan, so a ball that is both replayed and held goes out once. The page checks too: if a number is ever skipped, it reconnects from its last good ball.

Replays come from memory for the latest 2,000 balls and from the database beyond that. The last 3 matches are kept.

## Data model

```mermaid
erDiagram
  matches ||--o{ players : has
  matches ||--o{ balls : has
  balls ||--o| commentary : "described by"
  matches ||--o{ innings_summaries : has
  matches ||--o{ predictions : on
  matches ||--o{ chat_messages : in
  matches ||--o{ push_subscriptions : "alerts for"
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes

  users {
    uuid id PK
    text email UK
    text password_hash
    text role "fan or admin"
    timestamptz banned_at "null unless banned"
  }
  matches {
    text id PK
    int current_cycle "which replay of the demo"
    bigint last_seq
    bool sim_paused
  }
  players {
    int id PK
    text match_id FK
    text team "A or B"
    int batting_order
  }
  balls {
    text match_id PK
    bigint seq PK
    int cycle
    int innings
    int over
    int runs_bat
    text extras_type
    bool is_legal
    text wicket_type
    int total_runs "after this ball"
  }
  commentary {
    text match_id PK
    bigint seq PK
    text text
    text source "ai or template"
  }
  predictions {
    bigint id PK
    uuid user_id FK
    int cycle
    int innings
    int over
    text bucket
    int points "null until the over ends"
  }
  chat_messages {
    bigint id PK
    uuid user_id FK
    text text
    int room
    text status "ok or blocked"
  }
  innings_summaries {
    text match_id PK
    int cycle PK
    int innings PK
    text summary
    jsonb highlights
  }
  push_subscriptions {
    text endpoint PK "the browser's push address"
    text match_id FK
    int cycle "alerts end with this match"
  }
```

- **Balls are the source of truth.** The score, scorecard and AI facts are all worked out from them. Nothing keeps a separate total that could drift.
- **The database enforces the rules that matter.** `(match_id, seq)` is the primary key, so a ball can't be stored twice. A unique key on match, cycle, fan, innings and over allows one prediction per over, even if a fan double-taps.
- **Late predictions are stopped in the database.** The insert only succeeds if the match is still at the ball the server just checked, so a guess can't slip in while the first ball of the over is being saved.
- **`cycle`** counts how many times the demo match has restarted. Old balls are deleted; predictions are kept for the all-time leaderboard.

## AI: facts first, words second

The model never works out a statistic.

1. **Code writes the facts.** About 100 short statements are built from the stored balls, including common rankings such as "most expensive bowler".
2. **The model answers and cites.** It returns the numbers of the facts it used, or says the facts don't hold the answer.
3. **Code checks the answer.** Every number and player name must appear in the cited facts. A failed answer is sent back once, then replaced by the facts themselves. Refusals use fixed wording.

| Feature | If the AI is slow, down or out of quota |
| --- | --- |
| Ask the match | Plain questions ("top scorer") are answered straight from the facts; others get "the AI is busy" and the score |
| Commentary | A rule-based line, marked `template` |
| Innings summary | Built from the scorecard |
| Chat moderation | The word filter decides alone |

**Why not tool calling?** One match's facts come to about 4,000 tokens, so they all fit in one request. That is one call instead of two or more, which is faster, uses less of the free quota, and gives the check a definite list to compare with.

**Limit of the check:** it proves that numbers and names came from the facts, not that every sentence joins them correctly. The page therefore shows the facts behind each answer.

## Asking by voice

`client/src/voice.ts` uses the browser's own speech recognition and sends the words to the same `/ask` endpoint as a typed question. So the limits, the fact checks and the refusals are the same, and no audio reaches our server.

- **Who hears the audio:** the browser's maker may. Chrome, for example, sends it to Google to turn it into text. The microphone is only on after a tap, for 20 seconds at most, and goes off when the fan leaves the tab or the page.
- **Half a question is never sent.** If listening fails, the fan is told what to do and can type instead.
- **Why not our own AI:** sending recordings to it would use the free quota that answers need, and take longer.

## Without a signal

Two things are kept in the browser, by two different parts:

- **The page itself**, by `client/public/sw.js`. It asks the server first, and uses its kept copy if there is no answer in 4 seconds or the answer is an error. A new release replaces the copy only after all its files have arrived.
- **The current match**, by `client/src/saved.ts`, every 10 seconds and when the page is closed. It stores the balls, so the scorecard is worked out by the same rules as a live one.

An old score is never shown as live. The scoreboard turns grey, the header says what time the score is from, and predicting, asking and chatting are switched off. That stays until the missed balls have arrived, not just until the connection is back. A drop shorter than 8 seconds says "Reconnecting" instead, unless the device itself reports that it is offline.

Chat, the leaderboard and innings reports are not kept. A copy could show a message that an admin has since hidden.

## Wicket alerts

A browser gives us an address at its maker's push service. When a wicket falls, `server/src/fans/push.ts` sends a short encrypted message there, and the browser wakes `client/public/sw.js` to show it, even with the site closed.

- **One match at a time.** The demo starts a new match every few minutes, so alerts that never stopped would be a nuisance. The last one carries the result and says that alerts are off.
- **Balls never wait for alerts.** They are sent in the background, up to 50 at a time.
- **One alert per wicket with several servers.** Only the server that bowled the ball sends it.
- **Late alerts are dropped.** The push service throws a message away after 60 seconds, and a new alert replaces the last one.
- **Devices that are gone are forgotten** when the push service answers 404 or 410.

At 100,000 subscribers one server would need far longer than the gap between wickets, so sending would move to a queue with its own workers. For now at most 5,000 devices can subscribe.

## Security

- Passwords are hashed with bcrypt. Login gives a signed token that lasts 7 days for a fan and 12 hours for an admin.
- Roles are checked on the server for every request. Signup always creates a fan; admins come only from the server's environment settings.
- All input is validated, and all SQL uses parameters.
- Chat is limited to 5 messages per 10 seconds, and Ask to 10 questions a minute.
- Ten wrong passwords for an account from one address, or 100 logins of any kind, mean a 15 minute wait. Sign-ups are limited to 40 an hour from one address. Limits count per address, so nobody can lock the admin out from elsewhere, and are set for a whole office or college sharing one.
- The address comes from Cloudflare's `CF-Connecting-IP`, because a visitor can write anything into `X-Forwarded-For`.
- Admin logins last 12 hours and are checked against the database on every request. Changing `ADMIN_PASSWORD` ends them all.
- Names such as "Admin" are reserved, and real admins get an "Official" badge set by the server.
- Every answer carries a Content Security Policy, which allows only our own scripts and stops other sites from showing ours in a frame.
- Bans are checked in the database on every chat message and prediction, because a login token stays valid for 7 days. Hidden messages and banned accounts are kept, not deleted, so a ban can be lifted.
- Questions and chat messages are passed to the model as quoted text, and the model has no tools or access to data beyond the match facts.
- Wicket alerts are only sent to the known push services of Google, Mozilla, Apple and Microsoft, so nobody can make the server call an address of their choice. The signing keys are made on first use and stay in the database.
- Secrets live only in `.env` (git-ignored) and in Render's settings.

## Trade-offs

| Choice | Instead of | Why | What it costs |
| --- | --- | --- | --- |
| WebSocket | Server-Sent Events | Required by the contract | We handle reconnecting ourselves. SSE would hold one connection per fan too, so it would not scale further |
| One program that does everything | Separate services | One thing to deploy and debug, and free hosting fits it | Parts can't be scaled separately |
| Save, then publish | Publish first | A fan never sees a ball that could vanish | Each ball waits for one database write |
| Rebuild state from balls | Store running totals | A restart gives exactly the same match | A short replay at startup |
| Same engine in page and server | Send the full scorecard with each ball | Small messages, and the two can't disagree | The page carries the rules code |
| Win chance calculated exactly from the simulator's own odds (`server/src/cricket/winChance.ts`), in the page | Playing sample matches, or asking the AI | Same number for every fan, no jitter, no server load, nothing invented | It treats all players as equal, as the simulator does, so it fits this match and not real cricket |
| Commentary in groups | One AI call per ball | The match bowls about 34,000 balls a day, far beyond a free quota | Lines arrive a few seconds late, and turn plainer when nobody new has come for 15 minutes |
| Tokens that aren't stored | Login sessions in the database | No database read on each request | A fan's token can't be cancelled before it expires. Admin tokens can: they are the exception and do cost a read |
| Moderation lets messages through if the AI is down | Blocking all chat | Chat keeps working, and the word filter still applies | A cleverly worded insult could get through |

## Several servers

**Redis carries messages and stores no match data.** Everything is saved in PostgreSQL first, so a lost Redis message costs a short delay, not data.

| What | How the servers share it |
| --- | --- |
| Balls, new match, pause | Redis says "something changed"; the ball comes from PostgreSQL in `seq` order. The servers that aren't bowling also check twice a second |
| Chat, commentary, innings reports | Sent in full through Redis |
| Leaderboard | Each server reads it from PostgreSQL when an over ends |
| Chat and Ask limits | Counted in Redis, so using two servers doesn't double the limit |
| Fans in each chat room | Each server reports its count |
| AI commentary | Only the server that bowled the ball asks the AI. If it dies, another fills in a plain line after 20 seconds |

**If Redis goes down,** the match carries on. Balls come from the database check, chat is read from the database every 2 seconds, and each server counts limits by itself. When Redis returns, servers read the last minute of chat again and the hub skips anything already sent.

**Why send only a signal for balls?** The database already puts them in order. Reading them from there means a late, repeated or missing Redis message can never cause a gap. It costs one small read per server per ball.

## Deploys and restarts

During a deploy the old and new servers run together for a while. Only one may bowl. Each ball is saved on the condition that nothing changed since the server last looked, so if both try, one fails, steps back and follows the other's balls from the database. If the bowling server goes quiet, the other takes over. Fans whose connection drops reconnect with their last `seq`.

## Scaling

**What breaks first at 100,000 fans: chat.** If every message went to every fan, 100 messages a second would become 10 million sends a second. Balls are gentle in comparison: one every 2.5 seconds is 40,000 sends a second. Open connections cost memory, about 7 KB each in a bare test with our WebSocket library and more in real use, which is solved by adding servers.

| Change | Effect | Status |
| --- | --- | --- |
| Several servers joined by Redis pub/sub | Connections are shared out | Built. The free host runs one, so it is tested locally |
| Chat rooms of about 500 fans | 100 messages a second becomes about 50,000 sends, not 10 million | Built |
| Chat sent in groups | A busy room gets at most 4 sends a second per fan | Built |
| Send each chat room only to the servers that hold it | Today every server receives all chat from Redis, and drops what it doesn't need | Next step |
| Serve missed balls and the leaderboard from a cache or CDN | A mass reconnect doesn't reach the database | Next step |
| Kafka and a dedicated messaging cluster | For tens of millions of fans | Beyond this project |

The rooms are "about" 500 because servers learn each other's counts with a short delay, so a sudden rush can overfill one a little. AI quotas are still counted per server.

This has not been tested with 100,000 fans. The figures above are calculations.

## Testing

- **Rules:** the engine, prediction scoring and AI checks are tested without a database.
- **Database:** predictions, chat, AI features and two servers running at once, each in its own schema.
- **Two servers:** `server/test/cluster.test.ts` runs two real servers with a real Redis. It checks balls, chat, limits and admin controls across both, then cuts Redis off mid-match, and finally kills the server that was bowling.
- **Contract:** `server/test/contract.test.ts` starts the real server on an empty schema and calls every required endpoint over HTTP and WebSocket, including delivery to 40 fans within 1 second and a reconnect.
- **Real AI:** `npm run check:ai` asks the live model fair, tricky and hostile questions.
