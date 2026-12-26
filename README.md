# Krikbuzz Live

A full-stack live cricket demo using React + Vite, Express, MongoDB, JWT, native WebSockets (`ws`) and an optional Groq-compatible LLM endpoint.

## Requirements
- Node.js 20+
- MongoDB running locally, or a MongoDB Atlas connection string

## Run locally
1. Copy `server/.env.example` to `server/.env` and set `MONGO_URI` and `JWT_SECRET`.
2. From this folder run:
   ```bash
   npm install
   npm run install:all
   npm run dev
   ```
3. Open http://localhost:5173. API runs on http://localhost:4000.

The server creates the `demo` match and starts its simulator automatically. It creates a ball at least every 2 seconds. Signup creates fan accounts. Set `ADMIN_EMAIL` in `.env`; that email receives the admin role when it signs up. Admin can call `POST /api/matches/demo/simulate`.

## Environment
See `server/.env.example`. AI is optional. Set `LLM_API_KEY` and optionally `LLM_BASE_URL` / `LLM_MODEL` for a Groq/OpenAI-compatible chat-completions endpoint. Without a key, commentary and grounded Q&A use deterministic local fallbacks. Moderation always includes local abuse checks; with an LLM key it also asks the model to classify the message.

## API contract
- `GET /api/health`
- `POST /api/auth/signup` `{email,password,name}`
- `POST /api/auth/login` `{email,password}`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- `GET /api/matches/:id/score`
- `POST /api/matches/:id/predictions` `{innings,over,bucket}`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}`
- `POST /api/matches/:id/simulate` (admin only)
- WebSocket: `ws://localhost:4000/ws?matchId=demo&since=0`

## Reconnect design
The browser stores the latest received sequence number. On reconnect it supplies `since`. The server subscribes the socket first, buffers new live events while it queries persisted balls after `since`, sends the replay in sequence order, then flushes buffered events. The client ignores duplicate sequence numbers. This closes the replay/live race for a single server instance.

## Important production notes
This is an evaluation-ready single-instance baseline, not a 100k-fan production deployment. For multiple instances, publish ball/chat events through Redis Pub/Sub and use a shared event stream; add indexes, a durable queue for AI jobs, horizontal API scaling, observability, TLS, refresh-token/session management, and load testing. The demo simulator is intentionally synthetic, not a real cricket data provider.
