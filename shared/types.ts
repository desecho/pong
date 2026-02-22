export type PlayerSide = "left" | "right";

export type GamePhase = "waiting" | "countdown" | "playing" | "game_over";

export interface Score {
  left: number;
  right: number;
}

export interface PaddleState {
  y: number;
}

export interface BallState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

export interface GameSnapshot {
  tick: number;
  paddles: Record<PlayerSide, PaddleState>;
  ball: BallState;
  score: Score;
}

export interface PlayerPresence {
  connected: boolean;
  name?: string;
}

export interface RoomView {
  roomCode: string;
  state: GamePhase;
  players: Record<PlayerSide, PlayerPresence>;
  score: Score;
  winnerSide: PlayerSide | null;
}

export interface RematchView {
  leftReady: boolean;
  rightReady: boolean;
}

export interface InputState {
  up: boolean;
  down: boolean;
  touchYNorm: number | null;
  seq: number;
}
