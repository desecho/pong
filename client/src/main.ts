import {
  GAME_HEIGHT,
  GAME_WIDTH,
  INPUT_SEND_HZ,
  PADDLE_HEIGHT,
  PADDLE_MARGIN,
  PADDLE_WIDTH,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH
} from "@shared/constants";
import type {
  ClientToServerEvents,
  ServerToClientEvents
} from "@shared/protocol";
import type {
  GameSnapshot,
  InputState,
  PlayerSide,
  RematchView,
  RoomView
} from "@shared/types";
import { io, type Socket } from "socket.io-client";

interface Session {
  roomCode: string;
  playerId: string;
  side: PlayerSide;
}

const SESSION_STORAGE_KEY = "pong-session";

const homeScreen = getById<HTMLElement>("home-screen");
const roomScreen = getById<HTMLElement>("room-screen");

const createGameBtn = getById<HTMLButtonElement>("create-game-btn");
const joinForm = getById<HTMLFormElement>("join-form");
const roomCodeInput = getById<HTMLInputElement>("room-code-input");
const copyCodeBtn = getById<HTMLButtonElement>("copy-code-btn");
const leaveRoomBtn = getById<HTMLButtonElement>("leave-room-btn");
const rematchBtn = getById<HTMLButtonElement>("rematch-btn");

const roomCodeLabel = getById<HTMLElement>("room-code-label");
const roleLabel = getById<HTMLElement>("role-label");
const statusBanner = getById<HTMLElement>("status-banner");
const scoreLeft = getById<HTMLElement>("score-left");
const scoreRight = getById<HTMLElement>("score-right");
const rematchStatus = getById<HTMLElement>("rematch-status");
const errorBanner = getById<HTMLElement>("error-banner");
const countdownOverlay = getById<HTMLElement>("countdown-overlay");

const canvas = getById<HTMLCanvasElement>("game-canvas");
const canvasContext = canvas.getContext("2d");
if (!canvasContext) {
  throw new Error("Canvas 2D context is unavailable.");
}
const context = canvasContext;

const socketOrigin = import.meta.env.VITE_SERVER_ORIGIN ?? window.location.origin;

const socket = io(socketOrigin, {
  autoConnect: true,
  transports: ["websocket"]
}) as Socket<ServerToClientEvents, ClientToServerEvents>;

let session: Session | null = readSession();
let roomView: RoomView | null = null;
let rematchView: RematchView = { leftReady: false, rightReady: false };
let countdownSeconds: number | null = null;
let connectionLost = false;
let pendingAutoRejoin = false;

let previousSnapshot: GameSnapshot | null = null;
let latestSnapshot: GameSnapshot | null = null;
let renderSnapshot: GameSnapshot | null = null;
let snapshotTransitionStart = 0;
const snapshotTransitionMs = 1000 / 60;

const inputState: InputState = {
  up: false,
  down: false,
  touchYNorm: null,
  seq: 0
};
let lastInputKey = "";
let activePointerId: number | null = null;

if (session) {
  showRoom();
  setBanner("Reconnecting to room...");
  renderSessionInfo();
} else {
  showHome();
}

wireSocketEvents();
wireUiEvents();
wireInputEvents();

window.setInterval(() => {
  sendInput(false);
}, Math.round(1000 / INPUT_SEND_HZ));

requestAnimationFrame(renderFrame);

function wireSocketEvents(): void {
  socket.on("connect", () => {
    connectionLost = false;
    setError("");
    updateStatusText();

    if (session) {
      pendingAutoRejoin = true;
      socket.emit("room:rejoin", {
        roomCode: session.roomCode,
        playerId: session.playerId
      });
    }
  });

  socket.on("disconnect", () => {
    connectionLost = true;
    updateStatusText();
  });

  socket.on("room:created", (payload) => {
    pendingAutoRejoin = false;
    setSession({
      roomCode: payload.roomCode,
      playerId: payload.playerId,
      side: payload.side
    });
    showRoom();
    renderSessionInfo();
    resetRematchUi();
    setError("");
  });

  socket.on("room:joined", (payload) => {
    pendingAutoRejoin = false;
    setSession({
      roomCode: payload.roomCode,
      playerId: payload.playerId,
      side: payload.side
    });
    showRoom();
    renderSessionInfo();
    resetRematchUi();
    setError("");
  });

  socket.on("room:rejoined", (payload) => {
    pendingAutoRejoin = false;
    setSession({
      roomCode: payload.roomCode,
      playerId: payload.playerId,
      side: payload.side
    });
    showRoom();
    renderSessionInfo();
    setError("");
  });

  socket.on("room:update", (payload) => {
    roomView = payload;
    scoreLeft.textContent = String(payload.score.left);
    scoreRight.textContent = String(payload.score.right);

    if (payload.state !== "countdown") {
      countdownSeconds = null;
      hideCountdown();
    }

    if (payload.state !== "game_over") {
      rematchBtn.disabled = false;
      rematchBtn.textContent = "Request Rematch";
    }

    updateStatusText();
    updateRematchUi();
  });

  socket.on("game:countdown", (payload) => {
    countdownSeconds = payload.secondsLeft;
    showCountdown(payload.secondsLeft);
    updateStatusText();
  });

  socket.on("game:snapshot", (payload) => {
    if (!latestSnapshot) {
      previousSnapshot = payload;
      latestSnapshot = payload;
      renderSnapshot = payload;
      snapshotTransitionStart = performance.now();
      return;
    }

    previousSnapshot = renderSnapshot ?? latestSnapshot;
    latestSnapshot = payload;
    snapshotTransitionStart = performance.now();
  });

  socket.on("game:over", (_payload) => {
    updateStatusText();
    updateRematchUi();
  });

  socket.on("rematch:update", (payload) => {
    rematchView = payload;
    updateRematchUi();
  });

  socket.on("rematch:start", () => {
    rematchBtn.disabled = false;
    rematchBtn.textContent = "Request Rematch";
    rematchStatus.textContent = "";
    countdownSeconds = null;
    hideCountdown();
  });

  socket.on("room:error", (payload) => {
    setError(payload.message);

    if (pendingAutoRejoin) {
      pendingAutoRejoin = false;
      clearSession();
      roomView = null;
      showHome();
      updateStatusText();
    }
  });
}

function wireUiEvents(): void {
  createGameBtn.addEventListener("click", () => {
    setError("");
    socket.emit("room:create", {});
  });

  joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setError("");

    const roomCode = sanitizeCode(roomCodeInput.value);
    roomCodeInput.value = roomCode;

    if (!isValidCode(roomCode)) {
      setError(`Enter a valid ${ROOM_CODE_LENGTH}-character room code.`);
      return;
    }

    socket.emit("room:join", { roomCode });
  });

  roomCodeInput.addEventListener("input", () => {
    roomCodeInput.value = sanitizeCode(roomCodeInput.value);
  });

  copyCodeBtn.addEventListener("click", async () => {
    if (!session) {
      return;
    }
    try {
      await navigator.clipboard.writeText(session.roomCode);
      setBanner("Code copied. Share it with your friend.");
    } catch {
      setError("Clipboard access failed. Copy the code manually.");
    }
  });

  leaveRoomBtn.addEventListener("click", () => {
    clearSession();
    window.location.reload();
  });

  rematchBtn.addEventListener("click", () => {
    if (!roomView || roomView.state !== "game_over") {
      return;
    }
    rematchBtn.disabled = true;
    rematchBtn.textContent = "Requested";
    socket.emit("rematch:request");
    updateRematchUi();
  });
}

function wireInputEvents(): void {
  window.addEventListener("keydown", (event) => {
    if (!session) {
      return;
    }

    const key = event.key.toLowerCase();
    let changed = false;

    if (key === "arrowup" || key === "w") {
      if (!inputState.up) {
        inputState.up = true;
        changed = true;
      }
      event.preventDefault();
    }

    if (key === "arrowdown" || key === "s") {
      if (!inputState.down) {
        inputState.down = true;
        changed = true;
      }
      event.preventDefault();
    }

    if (changed) {
      sendInput(true);
    }
  });

  window.addEventListener("keyup", (event) => {
    if (!session) {
      return;
    }

    const key = event.key.toLowerCase();
    let changed = false;

    if (key === "arrowup" || key === "w") {
      if (inputState.up) {
        inputState.up = false;
        changed = true;
      }
      event.preventDefault();
    }

    if (key === "arrowdown" || key === "s") {
      if (inputState.down) {
        inputState.down = false;
        changed = true;
      }
      event.preventDefault();
    }

    if (changed) {
      sendInput(true);
    }
  });

  canvas.addEventListener("pointerdown", (event) => {
    if (!session || activePointerId !== null) {
      return;
    }

    const pos = getCanvasPoint(event);
    if (!isPointOnOwnHalf(pos.x)) {
      return;
    }

    activePointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    inputState.touchYNorm = pos.y;
    sendInput(true);
    event.preventDefault();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (activePointerId !== event.pointerId) {
      return;
    }

    const pos = getCanvasPoint(event);
    inputState.touchYNorm = pos.y;
    sendInput(true);
    event.preventDefault();
  });

  const releasePointer = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) {
      return;
    }

    activePointerId = null;
    inputState.touchYNorm = null;
    sendInput(true);
  };

  canvas.addEventListener("pointerup", releasePointer);
  canvas.addEventListener("pointercancel", releasePointer);
}

function sendInput(force: boolean): void {
  if (!session || !socket.connected) {
    return;
  }

  const key = `${inputState.up}:${inputState.down}:${inputState.touchYNorm ?? "n"}`;
  if (!force && key === lastInputKey) {
    return;
  }

  inputState.seq += 1;
  socket.emit("input:update", {
    up: inputState.up,
    down: inputState.down,
    touchYNorm: inputState.touchYNorm,
    seq: inputState.seq
  });

  lastInputKey = key;
}

function renderFrame(now: number): void {
  const snapshot = interpolateSnapshot(now) ?? fallbackSnapshot();
  draw(snapshot);
  requestAnimationFrame(renderFrame);
}

function interpolateSnapshot(now: number): GameSnapshot | null {
  if (!latestSnapshot) {
    return null;
  }

  if (!previousSnapshot) {
    renderSnapshot = latestSnapshot;
    return latestSnapshot;
  }

  const alpha = clamp((now - snapshotTransitionStart) / snapshotTransitionMs, 0, 1);
  const from = previousSnapshot;
  const to = latestSnapshot;

  const blended: GameSnapshot = {
    tick: to.tick,
    score: {
      left: to.score.left,
      right: to.score.right
    },
    paddles: {
      left: {
        y: lerp(from.paddles.left.y, to.paddles.left.y, alpha)
      },
      right: {
        y: lerp(from.paddles.right.y, to.paddles.right.y, alpha)
      }
    },
    ball: {
      x: lerp(from.ball.x, to.ball.x, alpha),
      y: lerp(from.ball.y, to.ball.y, alpha),
      vx: to.ball.vx,
      vy: to.ball.vy,
      radius: to.ball.radius
    }
  };

  renderSnapshot = blended;
  return blended;
}

function fallbackSnapshot(): GameSnapshot {
  const left = roomView?.score.left ?? 0;
  const right = roomView?.score.right ?? 0;
  const centeredY = (GAME_HEIGHT - PADDLE_HEIGHT) / 2;

  return {
    tick: 0,
    score: { left, right },
    paddles: {
      left: { y: centeredY },
      right: { y: centeredY }
    },
    ball: {
      x: GAME_WIDTH / 2,
      y: GAME_HEIGHT / 2,
      vx: 0,
      vy: 0,
      radius: 10
    }
  };
}

function draw(snapshot: GameSnapshot): void {
  const ctx = context;
  ctx.clearRect(0, 0, GAME_WIDTH, GAME_HEIGHT);

  ctx.fillStyle = "#121212";
  ctx.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);

  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  ctx.moveTo(GAME_WIDTH / 2, 0);
  ctx.lineTo(GAME_WIDTH / 2, GAME_HEIGHT);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = "#f4f4f4";
  ctx.fillRect(PADDLE_MARGIN, snapshot.paddles.left.y, PADDLE_WIDTH, PADDLE_HEIGHT);
  ctx.fillRect(
    GAME_WIDTH - PADDLE_MARGIN - PADDLE_WIDTH,
    snapshot.paddles.right.y,
    PADDLE_WIDTH,
    PADDLE_HEIGHT
  );

  ctx.beginPath();
  ctx.arc(snapshot.ball.x, snapshot.ball.y, snapshot.ball.radius, 0, Math.PI * 2);
  ctx.fill();
}

function updateStatusText(): void {
  if (!session) {
    setBanner("Create or join a room to start.");
    return;
  }

  if (connectionLost) {
    setBanner("Connection lost. Reconnecting...");
    return;
  }

  if (!roomView) {
    setBanner("Waiting for server state...");
    return;
  }

  if (!roomView.players.left.connected || !roomView.players.right.connected) {
    setBanner("Waiting for second player...");
    return;
  }

  if (roomView.state === "countdown") {
    const text = countdownSeconds !== null ? `Starting in ${countdownSeconds}...` : "Get ready...";
    setBanner(text);
    return;
  }

  if (roomView.state === "playing") {
    setBanner("Match in progress");
    return;
  }

  if (roomView.state === "game_over") {
    if (roomView.winnerSide) {
      setBanner(`${capitalize(roomView.winnerSide)} player wins!`);
    } else {
      setBanner("Game over");
    }
    return;
  }

  setBanner("Waiting...");
}

function updateRematchUi(): void {
  if (!roomView || roomView.state !== "game_over") {
    rematchBtn.classList.add("hidden");
    rematchStatus.textContent = "";
    return;
  }

  rematchBtn.classList.remove("hidden");
  const mySide = session?.side;
  if (!mySide) {
    rematchStatus.textContent = "";
    return;
  }

  const meReady = mySide === "left" ? rematchView.leftReady : rematchView.rightReady;
  const oppReady = mySide === "left" ? rematchView.rightReady : rematchView.leftReady;

  if (!meReady && !oppReady) {
    rematchStatus.textContent = "Waiting for rematch requests.";
  } else if (meReady && !oppReady) {
    rematchStatus.textContent = "Rematch requested. Waiting for opponent.";
  } else if (!meReady && oppReady) {
    rematchStatus.textContent = "Opponent requested rematch.";
  } else {
    rematchStatus.textContent = "Both ready. Restarting...";
  }
}

function showCountdown(seconds: number): void {
  countdownOverlay.textContent = String(seconds);
  countdownOverlay.classList.remove("hidden");
}

function hideCountdown(): void {
  countdownOverlay.classList.add("hidden");
}

function resetRematchUi(): void {
  rematchView = { leftReady: false, rightReady: false };
  rematchBtn.disabled = false;
  rematchBtn.textContent = "Request Rematch";
  rematchStatus.textContent = "";
  rematchBtn.classList.add("hidden");
}

function setSession(next: Session): void {
  session = next;
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
  renderSessionInfo();
}

function clearSession(): void {
  session = null;
  localStorage.removeItem(SESSION_STORAGE_KEY);
  roomView = null;
  countdownSeconds = null;
  previousSnapshot = null;
  latestSnapshot = null;
  renderSnapshot = null;
  rematchView = { leftReady: false, rightReady: false };
}

function readSession(): Session | null {
  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (
      typeof parsed.roomCode === "string" &&
      typeof parsed.playerId === "string" &&
      (parsed.side === "left" || parsed.side === "right")
    ) {
      return {
        roomCode: parsed.roomCode,
        playerId: parsed.playerId,
        side: parsed.side
      };
    }
  } catch {
    return null;
  }

  return null;
}

function renderSessionInfo(): void {
  if (!session) {
    roomCodeLabel.textContent = "Code: ------";
    roleLabel.textContent = "Role: -";
    return;
  }

  roomCodeLabel.textContent = `Code: ${session.roomCode}`;
  roleLabel.textContent = `Role: ${capitalize(session.side)} paddle`;
}

function showHome(): void {
  homeScreen.classList.remove("hidden");
  roomScreen.classList.add("hidden");
}

function showRoom(): void {
  homeScreen.classList.add("hidden");
  roomScreen.classList.remove("hidden");
}

function sanitizeCode(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, ROOM_CODE_LENGTH);
}

function isValidCode(value: string): boolean {
  if (value.length !== ROOM_CODE_LENGTH) {
    return false;
  }
  for (const char of value) {
    if (!ROOM_CODE_ALPHABET.includes(char)) {
      return false;
    }
  }
  return true;
}

function getCanvasPoint(event: PointerEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  const y = clamp((event.clientY - rect.top) / rect.height, 0, 1);
  return { x, y };
}

function isPointOnOwnHalf(normX: number): boolean {
  if (!session) {
    return false;
  }
  if (session.side === "left") {
    return normX <= 0.5;
  }
  return normX >= 0.5;
}

function setBanner(message: string): void {
  statusBanner.textContent = message;
}

function setError(message: string): void {
  if (!message) {
    errorBanner.textContent = "";
    errorBanner.classList.add("hidden");
    return;
  }

  errorBanner.textContent = message;
  errorBanner.classList.remove("hidden");
}

function getById<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Element with id ${id} not found.`);
  }
  return element as T;
}

function capitalize(value: string): string {
  if (value.length === 0) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(from: number, to: number, alpha: number): number {
  return from + (to - from) * alpha;
}
