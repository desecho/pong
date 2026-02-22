import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import express from "express";
import { Server } from "socket.io";
import { SERVER_TICK_RATE } from "../shared/constants";
import type { ClientToServerEvents, ServerToClientEvents } from "../shared/protocol";
import { GameServer } from "./gameServer";

const port = Number(process.env.PORT ?? 8000);
const roomCodeLength = Number(process.env.ROOM_CODE_LENGTH ?? 6);
const rejoinGraceMs = Number(process.env.REJOIN_GRACE_MS ?? 20_000);
const tickRate = Number(process.env.TICK_RATE ?? SERVER_TICK_RATE);

const app = express();
const httpServer = createServer(app);

const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: {
    origin: true,
    credentials: false
  }
});

const gameServer = new GameServer(io, {
  roomCodeLength,
  rejoinGraceMs
});

io.on("connection", (socket) => {
  gameServer.registerSocket(socket);
});

const tickMs = Math.floor(1000 / tickRate);
setInterval(() => {
  gameServer.tick(tickMs);
}, tickMs);

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true });
});

const clientDistPath = path.resolve(__dirname, "../client");

if (existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(clientDistPath, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.type("text/plain").send("Client assets not built. Run `npm run build` first.");
  });
}

httpServer.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`Pong server listening on http://localhost:${port}`);
});
