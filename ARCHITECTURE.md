# Architecture

Krikbuzz Live shows one always-live simulated cricket match to every fan at once. This document covers how it is put together, what is stored, and the trade-offs behind it. Setup and the API are in [README.md](README.md).

## Overview

```mermaid
flowchart LR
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
    Fans["Predictions and chat"]
    AI["AI services<br/>ask, commentary, summary"]
  end

  DB[("PostgreSQL<br/>Supabase")]
  LLM["Gemini"]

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
```

One server process does everything. The page, the API and the WebSocket share one address, so there is no cross-origin setup and one thing to deploy.

| Part | Where | Job |
| --- | --- | --- |
| Cricket engine | `server/src/cricket` | Pure rules: applies a ball to the match, builds the scorecard, scores predictions. No I/O |
| Match service | `server/src/match` | The only code that writes balls. Keeps the live state and recent balls in memory |
| Simulator | `server/src/match/simulator.ts` | Bowls a ball every 2.5 s and starts a new match when one ends |
| WebSocket hub | `server/src/ws/hub.ts` | Replays missed balls, then sends live ones to every fan |
| Fans | `server/src/fans` | Predictions, leaderboard, chat, moderation |
| AI | `server/src/ai` | Facts, Ask the match, commentary, innings summaries, and the checks on AI text |
| Page | `client/src` | Works out the board and scorecard from the balls it receives, with the server's own engine |

## The life of a ball

1. The simulator picks an outcome and the engine applies it to the match.
2. One database transaction raises `matches.last_seq` by 1, stores the ball under that number and, if the ball ends an over, awards the prediction points.
3. Only after the commit is the ball published. No fan can see a ball that isn't stored.
4. The hub turns it into text once and sends it to every fan.
5. Commentary, leaderboard and summary follow as separate messages. None of them can delay a ball.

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
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes

  users {
    uuid id PK
    text email UK
    text password_hash
    text role "fan or admin"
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
    text status "ok or blocked"
  }
  innings_summaries {
    text match_id PK
    int cycle PK
    int innings PK
    text summary
    jsonb highlights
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

## Security

- Passwords are hashed with bcrypt. Login gives a signed token that lasts 7 days.
- Roles are checked on the server for every request. Signup always creates a fan; admins come only from the server's environment settings.
- All input is validated, and all SQL uses parameters.
- Chat is limited to 5 messages per 10 seconds, and Ask to 10 questions a minute.
- Questions and chat messages are passed to the model as quoted text, and the model has no tools or access to data beyond the match facts.
- Secrets live only in `.env` (git-ignored) and in Render's settings.

## Trade-offs

| Choice | Instead of | Why | What it costs |
| --- | --- | --- | --- |
| WebSocket | Server-Sent Events | Required by the contract | We handle reconnecting ourselves. SSE would hold one connection per fan too, so it would not scale further |
| One server process | Separate services | One thing to deploy and debug, and free hosting fits it | Parts can't be scaled separately |
| Save, then publish | Publish first | A fan never sees a ball that could vanish | Each ball waits for one database write |
| Rebuild state from balls | Store running totals | A restart gives exactly the same match | A short replay at startup |
| Same engine in page and server | Send the full scorecard with each ball | Small messages, and the two can't disagree | The page carries the rules code |
| Commentary in groups | One AI call per ball | The match bowls about 34,000 balls a day, far beyond a free quota | Lines arrive a few seconds late |
| Tokens that aren't stored | Login sessions in the database | No database read on each request | A token can't be cancelled before it expires |
| Moderation lets messages through if the AI is down | Blocking all chat | Chat keeps working, and the word filter still applies | A cleverly worded insult could get through |

## Deploys and restarts

During a deploy the old and new servers run together for a while. Only one may bowl. Each ball is saved on the condition that nothing changed since the server last looked, so if both try, one fails, steps back and follows the other's balls from the database. If the bowling server goes quiet, the other takes over. Fans whose connection drops reconnect with their last `seq`.

## Scaling

**Now:** one instance. The event bus is inside the process.

**What breaks first at 100,000 fans: chat.** Every message goes to every fan, so 100 messages a second becomes 10 million sends a second. Balls are gentle in comparison: one every 2.5 seconds is 40,000 sends a second. Open connections cost memory, about 7 KB each in a bare test with our WebSocket library and more in real use, which is solved by adding servers.

| Step | Change | Effect |
| --- | --- | --- |
| 1 | Several instances joined by Redis pub/sub | Connections are shared out. Redis only carries messages; PostgreSQL stays the record, so a lost message is recovered by `seq` |
| 2 | Send chat in batches, a few times a second | Far fewer sends |
| 3 | Chat rooms of about 500 fans | 100 messages a second becomes about 50,000 sends, not 10 million |
| 4 | Serve missed balls and the leaderboard from a cache or CDN | A mass reconnect doesn't reach the database |
| 5 | Kafka and a dedicated messaging cluster | For tens of millions of fans, beyond this project |

Steps 1 to 5 are not built yet. Rate limits and AI quotas are also counted per process, so they would move to Redis in step 1.

## Testing

- **Rules:** the engine, prediction scoring and AI checks are tested without a database.
- **Database:** predictions, chat, AI features and two servers running at once, each in its own schema.
- **Contract:** `server/test/contract.test.ts` starts the real server on an empty schema and calls every required endpoint over HTTP and WebSocket, including delivery to 40 fans within 1 second and a reconnect.
- **Real AI:** `npm run check:ai` asks the live model fair, tricky and hostile questions.
