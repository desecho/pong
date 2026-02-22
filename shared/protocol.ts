import type { GameSnapshot, InputState, PlayerSide, RematchView, RoomView } from "./types";

export type RoomErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_IN_PROGRESS"
  | "INVALID_CODE";

export interface RoomCreatePayload {
  playerName?: string;
}

export interface RoomCreateResult {
  roomCode: string;
  playerId: string;
  side: PlayerSide;
}

export interface RoomJoinPayload {
  roomCode: string;
  playerName?: string;
}

export interface RoomJoinResult {
  roomCode: string;
  playerId: string;
  side: PlayerSide;
}

export interface RoomRejoinPayload {
  roomCode: string;
  playerId: string;
}

export interface RoomRejoinResult {
  roomCode: string;
  playerId: string;
  side: PlayerSide;
}

export interface RoomErrorPayload {
  code: RoomErrorCode;
  message: string;
}

export interface CountdownPayload {
  secondsLeft: number;
}

export interface GameOverPayload {
  winnerSide: PlayerSide;
  finalScore: {
    left: number;
    right: number;
  };
}

export interface ServerToClientEvents {
  "room:created": (payload: RoomCreateResult) => void;
  "room:joined": (payload: RoomJoinResult) => void;
  "room:rejoined": (payload: RoomRejoinResult) => void;
  "room:update": (payload: RoomView) => void;
  "room:error": (payload: RoomErrorPayload) => void;
  "game:countdown": (payload: CountdownPayload) => void;
  "game:snapshot": (payload: GameSnapshot) => void;
  "game:over": (payload: GameOverPayload) => void;
  "rematch:update": (payload: RematchView) => void;
  "rematch:start": () => void;
}

export interface ClientToServerEvents {
  "room:create": (payload: RoomCreatePayload) => void;
  "room:join": (payload: RoomJoinPayload) => void;
  "room:rejoin": (payload: RoomRejoinPayload) => void;
  "input:update": (payload: InputState) => void;
  "rematch:request": () => void;
}
