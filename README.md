# Classic Pong Multiplayer

Classic 2-player Pong built with TypeScript, Canvas, Vite, and Socket.IO.

## Features

- Multiplayer only (exactly 2 players per room)
- Server-authoritative gameplay simulation
- Room code matchmaking (`Create Game` then `Join` by code)
- Keyboard controls (`ArrowUp`, `ArrowDown`, `W`, `S`)
- Touch controls (drag on your half of the canvas)
- First-to-11 scoring with rematch flow
- Auto-rejoin support after temporary disconnects

## Tech Stack

- Frontend: Vite + TypeScript + Canvas + Socket.IO client
- Backend: Node.js + Express + Socket.IO
- Shared contracts: TypeScript types/events in `shared/`

## Project Structure

- `client/` Vite frontend
- `server/` multiplayer server and simulation engine
- `shared/` constants, protocol, and types used by both sides

## Environment

Copy `.env.example` if needed. Defaults:

- `PORT=8000`
- `ROOM_CODE_LENGTH=6`
- `REJOIN_GRACE_MS=20000`
- `TICK_RATE=60`
- `VITE_SERVER_ORIGIN=http://localhost:8000`

## Run

```bash
npm install
npm run dev
```

- Server: `http://localhost:8000`
- Vite client dev: `http://localhost:5173`

For dev mode, client connects to `VITE_SERVER_ORIGIN` (default `http://localhost:8000`).

## Production Build

```bash
npm run build
npm run start
```

The production Node server serves:

- Socket.IO realtime endpoint
- static Vite build from `dist/client`

## Docker

Build the image:

```bash
docker build -t pong .
```

Run the container on port `8000`:

```bash
docker run --rm -p 8000:8000 --name pong pong
```

Optional runtime overrides:

```bash
docker run --rm -p 8000:8000 \
  -e PORT=8000 \
  -e ROOM_CODE_LENGTH=6 \
  -e REJOIN_GRACE_MS=20000 \
  -e TICK_RATE=60 \
  --name pong pong
```

## Gameplay Flow

1. Player A clicks `Create Game` and gets a room code.
2. Player A shares the code.
3. Player B enters code and clicks `Join`.
4. Countdown starts, then game begins.
5. First player to 11 wins.
6. Both players can request rematch.
