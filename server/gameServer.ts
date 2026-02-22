import { randomUUID } from "node:crypto";
import {
  BALL_RADIUS,
  BASE_BALL_SPEED,
  COUNTDOWN_SECONDS,
  GAME_HEIGHT,
  GAME_WIDTH,
  MAX_BALL_SPEED,
  MAX_BOUNCE_ANGLE_RAD,
  PADDLE_HEIGHT,
  PADDLE_MARGIN,
  PADDLE_SPEED,
  PADDLE_WIDTH,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  WIN_SCORE
} from "../shared/constants";
import type {
  ClientToServerEvents,
  RoomCreatePayload,
  RoomErrorCode,
  RoomJoinPayload,
  RoomRejoinPayload,
  ServerToClientEvents
} from "../shared/protocol";
import type {
  BallState,
  GamePhase,
  InputState,
  PlayerSide,
  RematchView,
  RoomView,
  Score
} from "../shared/types";
import type { Server, Socket } from "socket.io";

const LEFT_PADDLE_X = PADDLE_MARGIN;
const RIGHT_PADDLE_X = GAME_WIDTH - PADDLE_MARGIN - PADDLE_WIDTH;

interface PlayerSlot {
  playerId: string | null;
  socketId: string | null;
  connected: boolean;
  name?: string;
  disconnectedAt: number | null;
  input: InputState;
}

interface Room {
  code: string;
  state: GamePhase;
  winnerSide: PlayerSide | null;
  players: Record<PlayerSide, PlayerSlot>;
  score: Score;
  paddles: Record<PlayerSide, { y: number }>;
  ball: BallState;
  tick: number;
  countdownEndsAt: number | null;
  lastCountdownSecond: number | null;
  rematch: RematchView;
}

interface SocketRef {
  roomCode: string;
  side: PlayerSide;
}

interface ServerConfig {
  roomCodeLength: number;
  rejoinGraceMs: number;
}

type PongSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createEmptyInput(): InputState {
  return {
    up: false,
    down: false,
    touchYNorm: null,
    seq: 0
  };
}

function createEmptySlot(): PlayerSlot {
  return {
    playerId: null,
    socketId: null,
    connected: false,
    disconnectedAt: null,
    input: createEmptyInput()
  };
}

function centeredPaddleY(): number {
  return (GAME_HEIGHT - PADDLE_HEIGHT) / 2;
}

function createBaseRoom(code: string): Room {
  return {
    code,
    state: "waiting",
    winnerSide: null,
    players: {
      left: createEmptySlot(),
      right: createEmptySlot()
    },
    score: {
      left: 0,
      right: 0
    },
    paddles: {
      left: { y: centeredPaddleY() },
      right: { y: centeredPaddleY() }
    },
    ball: {
      x: GAME_WIDTH / 2,
      y: GAME_HEIGHT / 2,
      vx: BASE_BALL_SPEED,
      vy: 0,
      radius: BALL_RADIUS
    },
    tick: 0,
    countdownEndsAt: null,
    lastCountdownSecond: null,
    rematch: {
      leftReady: false,
      rightReady: false
    }
  };
}

function randomCode(length: number): string {
  let code = "";
  for (let index = 0; index < length; index += 1) {
    const randomIndex = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[randomIndex] ?? "A";
  }
  return code;
}

function isCodeValid(code: string, expectedLength: number): boolean {
  if (code.length !== expectedLength) {
    return false;
  }
  for (const char of code) {
    if (!ROOM_CODE_ALPHABET.includes(char)) {
      return false;
    }
  }
  return true;
}

function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase();
}

function bothPlayersConnected(room: Room): boolean {
  return room.players.left.connected && room.players.right.connected;
}

function directionForSide(side: PlayerSide): number {
  return side === "left" ? -1 : 1;
}

export class GameServer {
  private readonly io: Server<ClientToServerEvents, ServerToClientEvents>;

  private readonly config: ServerConfig;

  private readonly rooms = new Map<string, Room>();

  private readonly sockets = new Map<string, SocketRef>();

  constructor(
    io: Server<ClientToServerEvents, ServerToClientEvents>,
    config: Partial<ServerConfig>
  ) {
    this.io = io;
    this.config = {
      roomCodeLength: config.roomCodeLength ?? ROOM_CODE_LENGTH,
      rejoinGraceMs: config.rejoinGraceMs ?? 20_000
    };
  }

  registerSocket(socket: PongSocket): void {
    socket.on("room:create", (payload) => {
      this.handleRoomCreate(socket, payload);
    });

    socket.on("room:join", (payload) => {
      this.handleRoomJoin(socket, payload);
    });

    socket.on("room:rejoin", (payload) => {
      this.handleRoomRejoin(socket, payload);
    });

    socket.on("input:update", (payload) => {
      this.handleInput(socket, payload);
    });

    socket.on("rematch:request", () => {
      this.handleRematchRequest(socket);
    });

    socket.on("disconnect", () => {
      this.handleDisconnect(socket.id);
    });
  }

  tick(deltaMs: number): void {
    const now = Date.now();

    for (const room of this.rooms.values()) {
      const changedByCleanup = this.cleanupExpiredReservations(room, now);

      if (!room.players.left.connected && !room.players.right.connected) {
        this.rooms.delete(room.code);
        continue;
      }

      this.updatePaddles(room, deltaMs / 1000);

      if (room.state === "countdown") {
        this.tickCountdown(room, now);
      } else if (room.state === "playing") {
        this.tickPlaying(room, deltaMs / 1000);
      }

      room.tick += 1;
      this.emitSnapshot(room);

      if (changedByCleanup) {
        this.emitRoomUpdate(room);
      }
    }
  }

  private handleRoomCreate(socket: PongSocket, payload: RoomCreatePayload): void {
    this.detachSocketIfBound(socket.id);

    const roomCode = this.createUniqueRoomCode();
    const room = createBaseRoom(roomCode);
    const leftSlot = room.players.left;

    const playerId = randomUUID();
    leftSlot.playerId = playerId;
    leftSlot.socketId = socket.id;
    leftSlot.connected = true;
    leftSlot.disconnectedAt = null;
    leftSlot.name = payload.playerName?.trim() || undefined;

    this.rooms.set(roomCode, room);
    this.sockets.set(socket.id, { roomCode, side: "left" });
    socket.join(roomCode);

    socket.emit("room:created", {
      roomCode,
      playerId,
      side: "left"
    });

    this.emitRoomUpdate(room);
    this.emitRematchUpdate(room);
  }

  private handleRoomJoin(socket: PongSocket, payload: RoomJoinPayload): void {
    this.detachSocketIfBound(socket.id);

    const roomCode = normalizeRoomCode(payload.roomCode);
    if (!isCodeValid(roomCode, this.config.roomCodeLength)) {
      this.emitRoomError(socket, "INVALID_CODE", "Room code is invalid.");
      return;
    }

    const room = this.rooms.get(roomCode);
    if (!room) {
      this.emitRoomError(socket, "ROOM_NOT_FOUND", "Room code not found.");
      return;
    }

    const now = Date.now();
    this.cleanupExpiredReservations(room, now);

    const side = this.pickJoinSide(room);
    if (!side) {
      const hasReservedSlot =
        this.isReserved(room.players.left, now) || this.isReserved(room.players.right, now);
      if (hasReservedSlot) {
        this.emitRoomError(
          socket,
          "ROOM_IN_PROGRESS",
          "A player is reconnecting. Try again shortly."
        );
      } else {
        this.emitRoomError(socket, "ROOM_FULL", "Room already has two players.");
      }
      return;
    }

    const slot = room.players[side];
    const playerId = randomUUID();
    slot.playerId = playerId;
    slot.socketId = socket.id;
    slot.connected = true;
    slot.disconnectedAt = null;
    slot.name = payload.playerName?.trim() || undefined;
    slot.input = createEmptyInput();

    this.sockets.set(socket.id, { roomCode, side });
    socket.join(roomCode);

    socket.emit("room:joined", {
      roomCode,
      playerId,
      side
    });

    this.resetRoundBall(room);
    this.maybeStartCountdown(room);
    this.emitRoomUpdate(room);
    this.emitRematchUpdate(room);
  }

  private handleRoomRejoin(socket: PongSocket, payload: RoomRejoinPayload): void {
    this.detachSocketIfBound(socket.id);

    const roomCode = normalizeRoomCode(payload.roomCode);
    if (!isCodeValid(roomCode, this.config.roomCodeLength)) {
      this.emitRoomError(socket, "INVALID_CODE", "Room code is invalid.");
      return;
    }

    const room = this.rooms.get(roomCode);
    if (!room) {
      this.emitRoomError(socket, "ROOM_NOT_FOUND", "Room is no longer active.");
      return;
    }

    const now = Date.now();
    this.cleanupExpiredReservations(room, now);

    const side = this.findSideByPlayerId(room, payload.playerId);
    if (!side) {
      this.emitRoomError(socket, "ROOM_NOT_FOUND", "Session expired. Join with code again.");
      return;
    }

    const slot = room.players[side];
    if (slot.connected) {
      this.emitRoomError(socket, "ROOM_FULL", "This player is already connected.");
      return;
    }

    if (slot.disconnectedAt && now - slot.disconnectedAt > this.config.rejoinGraceMs) {
      this.clearSlot(slot);
      this.emitRoomError(socket, "ROOM_IN_PROGRESS", "Reconnect window expired. Join again.");
      this.emitRoomUpdate(room);
      return;
    }

    slot.socketId = socket.id;
    slot.connected = true;
    slot.disconnectedAt = null;

    this.sockets.set(socket.id, { roomCode, side });
    socket.join(roomCode);

    socket.emit("room:rejoined", {
      roomCode,
      playerId: slot.playerId ?? payload.playerId,
      side
    });

    this.maybeStartCountdown(room);
    this.emitRoomUpdate(room);
    this.emitRematchUpdate(room);
  }

  private handleInput(socket: PongSocket, input: InputState): void {
    const socketRef = this.sockets.get(socket.id);
    if (!socketRef) {
      return;
    }

    const room = this.rooms.get(socketRef.roomCode);
    if (!room) {
      return;
    }

    const slot = room.players[socketRef.side];
    if (!slot.connected) {
      return;
    }

    const touchYNorm =
      typeof input.touchYNorm === "number" && Number.isFinite(input.touchYNorm)
        ? clamp(input.touchYNorm, 0, 1)
        : null;

    slot.input = {
      up: Boolean(input.up),
      down: Boolean(input.down),
      touchYNorm,
      seq: Number(input.seq) || slot.input.seq + 1
    };
  }

  private handleRematchRequest(socket: PongSocket): void {
    const socketRef = this.sockets.get(socket.id);
    if (!socketRef) {
      return;
    }

    const room = this.rooms.get(socketRef.roomCode);
    if (!room || room.state !== "game_over") {
      return;
    }

    room.rematch[`${socketRef.side}Ready` as "leftReady" | "rightReady"] = true;
    this.emitRematchUpdate(room);

    if (room.rematch.leftReady && room.rematch.rightReady) {
      this.resetMatch(room);
      this.io.to(room.code).emit("rematch:start");
      this.maybeStartCountdown(room);
      this.emitRoomUpdate(room);
      this.emitRematchUpdate(room);
    }
  }

  private handleDisconnect(socketId: string): void {
    const socketRef = this.sockets.get(socketId);
    if (!socketRef) {
      return;
    }
    this.sockets.delete(socketId);

    const room = this.rooms.get(socketRef.roomCode);
    if (!room) {
      return;
    }

    const slot = room.players[socketRef.side];
    slot.connected = false;
    slot.socketId = null;
    slot.disconnectedAt = Date.now();
    slot.input = createEmptyInput();

    if (!room.players.left.connected && !room.players.right.connected) {
      this.rooms.delete(room.code);
      return;
    }

    this.resetMatch(room);
    room.state = "waiting";
    room.countdownEndsAt = null;
    room.lastCountdownSecond = null;

    this.emitRoomUpdate(room);
    this.emitRematchUpdate(room);
  }

  private detachSocketIfBound(socketId: string): void {
    const existing = this.sockets.get(socketId);
    if (!existing) {
      return;
    }

    const room = this.rooms.get(existing.roomCode);
    if (room) {
      const slot = room.players[existing.side];
      if (slot.socketId === socketId) {
        slot.connected = false;
        slot.socketId = null;
        slot.disconnectedAt = Date.now();
        slot.input = createEmptyInput();
      }
    }

    this.sockets.delete(socketId);
  }

  private pickJoinSide(room: Room): PlayerSide | null {
    if (room.players.left.playerId === null) {
      return "left";
    }
    if (room.players.right.playerId === null) {
      return "right";
    }
    return null;
  }

  private createUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 10_000; attempt += 1) {
      const code = randomCode(this.config.roomCodeLength);
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error("Failed to generate a unique room code.");
  }

  private emitRoomError(socket: PongSocket, code: RoomErrorCode, message: string): void {
    socket.emit("room:error", { code, message });
  }

  private findSideByPlayerId(room: Room, playerId: string): PlayerSide | null {
    if (room.players.left.playerId === playerId) {
      return "left";
    }
    if (room.players.right.playerId === playerId) {
      return "right";
    }
    return null;
  }

  private clearSlot(slot: PlayerSlot): void {
    slot.playerId = null;
    slot.socketId = null;
    slot.connected = false;
    slot.disconnectedAt = null;
    slot.name = undefined;
    slot.input = createEmptyInput();
  }

  private isReserved(slot: PlayerSlot, now: number): boolean {
    return (
      !slot.connected &&
      slot.playerId !== null &&
      slot.disconnectedAt !== null &&
      now - slot.disconnectedAt < this.config.rejoinGraceMs
    );
  }

  private cleanupExpiredReservations(room: Room, now: number): boolean {
    let changed = false;

    for (const side of ["left", "right"] as const) {
      const slot = room.players[side];
      if (
        !slot.connected &&
        slot.playerId !== null &&
        slot.disconnectedAt !== null &&
        now - slot.disconnectedAt >= this.config.rejoinGraceMs
      ) {
        this.clearSlot(slot);
        changed = true;
      }
    }

    return changed;
  }

  private maybeStartCountdown(room: Room): void {
    if (!bothPlayersConnected(room)) {
      return;
    }
    if (room.state !== "waiting") {
      return;
    }

    room.state = "countdown";
    room.countdownEndsAt = Date.now() + COUNTDOWN_SECONDS * 1000;
    room.lastCountdownSecond = null;
    this.emitRoomUpdate(room);
  }

  private tickCountdown(room: Room, now: number): void {
    if (!bothPlayersConnected(room)) {
      room.state = "waiting";
      room.countdownEndsAt = null;
      room.lastCountdownSecond = null;
      this.emitRoomUpdate(room);
      return;
    }

    if (!room.countdownEndsAt) {
      room.countdownEndsAt = now + COUNTDOWN_SECONDS * 1000;
    }

    const msLeft = room.countdownEndsAt - now;
    const secondsLeft = Math.max(0, Math.ceil(msLeft / 1000));

    if (secondsLeft !== room.lastCountdownSecond) {
      room.lastCountdownSecond = secondsLeft;
      this.io.to(room.code).emit("game:countdown", { secondsLeft });
    }

    if (msLeft <= 0) {
      room.state = "playing";
      room.countdownEndsAt = null;
      room.lastCountdownSecond = null;
      this.emitRoomUpdate(room);
    }
  }

  private tickPlaying(room: Room, deltaSeconds: number): void {
    if (!bothPlayersConnected(room)) {
      room.state = "waiting";
      this.emitRoomUpdate(room);
      return;
    }

    const ball = room.ball;
    ball.x += ball.vx * deltaSeconds;
    ball.y += ball.vy * deltaSeconds;

    if (ball.y - ball.radius <= 0) {
      ball.y = ball.radius;
      ball.vy = Math.abs(ball.vy);
    } else if (ball.y + ball.radius >= GAME_HEIGHT) {
      ball.y = GAME_HEIGHT - ball.radius;
      ball.vy = -Math.abs(ball.vy);
    }

    if (ball.vx < 0) {
      this.tryPaddleCollision(room, "left");
    } else {
      this.tryPaddleCollision(room, "right");
    }

    if (ball.x + ball.radius < 0) {
      this.scorePoint(room, "right");
      return;
    }

    if (ball.x - ball.radius > GAME_WIDTH) {
      this.scorePoint(room, "left");
    }
  }

  private tryPaddleCollision(room: Room, side: PlayerSide): void {
    const ball = room.ball;
    const paddleY = room.paddles[side].y;
    const paddleX = side === "left" ? LEFT_PADDLE_X : RIGHT_PADDLE_X;

    const overlapsX =
      ball.x + ball.radius >= paddleX &&
      ball.x - ball.radius <= paddleX + PADDLE_WIDTH;
    const overlapsY =
      ball.y + ball.radius >= paddleY &&
      ball.y - ball.radius <= paddleY + PADDLE_HEIGHT;

    if (!overlapsX || !overlapsY) {
      return;
    }

    const direction = directionForSide(side === "left" ? "right" : "left");

    if (side === "left") {
      ball.x = paddleX + PADDLE_WIDTH + ball.radius;
    } else {
      ball.x = paddleX - ball.radius;
    }

    const normalizedOffset = clamp(
      (ball.y - (paddleY + PADDLE_HEIGHT / 2)) / (PADDLE_HEIGHT / 2),
      -1,
      1
    );
    const angle = normalizedOffset * MAX_BOUNCE_ANGLE_RAD;

    const currentSpeed = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
    const nextSpeed = Math.min(MAX_BALL_SPEED, Math.max(BASE_BALL_SPEED, currentSpeed * 1.05));

    ball.vx = Math.cos(angle) * nextSpeed * direction;
    ball.vy = Math.sin(angle) * nextSpeed;
  }

  private scorePoint(room: Room, scorer: PlayerSide): void {
    room.score[scorer] += 1;

    if (room.score[scorer] >= WIN_SCORE) {
      room.state = "game_over";
      room.winnerSide = scorer;
      this.emitRoomUpdate(room);
      this.io.to(room.code).emit("game:over", {
        winnerSide: scorer,
        finalScore: {
          left: room.score.left,
          right: room.score.right
        }
      });
      return;
    }

    this.resetRoundBall(room, scorer === "left" ? "right" : "left");
    room.state = "countdown";
    room.countdownEndsAt = Date.now() + COUNTDOWN_SECONDS * 1000;
    room.lastCountdownSecond = null;
    this.emitRoomUpdate(room);
  }

  private updatePaddles(room: Room, deltaSeconds: number): void {
    for (const side of ["left", "right"] as const) {
      const slot = room.players[side];
      const paddle = room.paddles[side];
      if (!slot.connected) {
        continue;
      }

      if (slot.input.touchYNorm !== null) {
        const targetY = slot.input.touchYNorm * GAME_HEIGHT - PADDLE_HEIGHT / 2;
        paddle.y = clamp(targetY, 0, GAME_HEIGHT - PADDLE_HEIGHT);
        continue;
      }

      const upValue = slot.input.up ? 1 : 0;
      const downValue = slot.input.down ? 1 : 0;
      const velocity = (downValue - upValue) * PADDLE_SPEED;
      paddle.y = clamp(paddle.y + velocity * deltaSeconds, 0, GAME_HEIGHT - PADDLE_HEIGHT);
    }
  }

  private emitSnapshot(room: Room): void {
    this.io.to(room.code).emit("game:snapshot", {
      tick: room.tick,
      paddles: {
        left: { y: room.paddles.left.y },
        right: { y: room.paddles.right.y }
      },
      ball: { ...room.ball },
      score: {
        left: room.score.left,
        right: room.score.right
      }
    });
  }

  private emitRoomUpdate(room: Room): void {
    const payload: RoomView = {
      roomCode: room.code,
      state: room.state,
      players: {
        left: {
          connected: room.players.left.connected,
          name: room.players.left.name
        },
        right: {
          connected: room.players.right.connected,
          name: room.players.right.name
        }
      },
      score: {
        left: room.score.left,
        right: room.score.right
      },
      winnerSide: room.winnerSide
    };
    this.io.to(room.code).emit("room:update", payload);
  }

  private emitRematchUpdate(room: Room): void {
    this.io.to(room.code).emit("rematch:update", {
      leftReady: room.rematch.leftReady,
      rightReady: room.rematch.rightReady
    });
  }

  private resetRoundBall(room: Room, forceDirection?: PlayerSide): void {
    const directionSide: PlayerSide =
      forceDirection ?? (Math.random() < 0.5 ? "left" : "right");

    const launchAngle = (Math.random() * 2 - 1) * (MAX_BOUNCE_ANGLE_RAD * 0.35);
    room.ball.x = GAME_WIDTH / 2;
    room.ball.y = GAME_HEIGHT / 2;
    room.ball.vx = Math.cos(launchAngle) * BASE_BALL_SPEED * directionForSide(directionSide);
    room.ball.vy = Math.sin(launchAngle) * BASE_BALL_SPEED;
  }

  private resetMatch(room: Room): void {
    room.state = "waiting";
    room.winnerSide = null;
    room.score.left = 0;
    room.score.right = 0;
    room.paddles.left.y = centeredPaddleY();
    room.paddles.right.y = centeredPaddleY();
    room.rematch.leftReady = false;
    room.rematch.rightReady = false;
    room.countdownEndsAt = null;
    room.lastCountdownSecond = null;
    this.resetRoundBall(room);
  }
}
