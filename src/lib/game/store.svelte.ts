import { ADJACENCY, MILLS, TOTAL_POINTS } from "./board";
import { getRemovablePieces } from "./rules";
import {
  applyGameAction,
  createInitialGameState,
  GameRuleError,
  toGameState,
  type GameAction,
  type PersistedGameState,
} from "./engine";
import type { GameState, Player } from "./types";

const STORAGE_KEY = "muehle-game-state";

function createInitialState(): GameState {
  return toGameState(createInitialGameState());
}

function opponent(player: Player): Player {
  return player === "white" ? "black" : "white";
}

function isPlayer(value: unknown): value is Player {
  return value === "white" || value === "black";
}

function isPieceCount(
  value: unknown,
): value is { white: number; black: number } {
  if (typeof value !== "object" || value === null) return false;
  const counts = value as Record<string, unknown>;
  return (
    Number.isInteger(counts.white) &&
    (counts.white as number) >= 0 &&
    Number.isInteger(counts.black) &&
    (counts.black as number) >= 0
  );
}

function loadSavedState(): GameState {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return createInitialState();

    const saved: unknown = JSON.parse(stored);
    if (typeof saved !== "object" || saved === null)
      return createInitialState();

    const candidate = saved as Partial<GameState>;
    const validPhase =
      candidate.phase === "placing" ||
      candidate.phase === "moving" ||
      candidate.phase === "flying" ||
      candidate.phase === "removing" ||
      candidate.phase === "gameover";
    const validWinner =
      candidate.winner === null ||
      candidate.winner === "white" ||
      candidate.winner === "black" ||
      candidate.winner === "draw";

    if (
      !Array.isArray(candidate.board) ||
      candidate.board.length !== TOTAL_POINTS ||
      !candidate.board.every((cell) => cell === null || isPlayer(cell)) ||
      !isPlayer(candidate.currentPlayer) ||
      !validPhase ||
      !isPieceCount(candidate.piecesToPlace) ||
      !isPieceCount(candidate.piecesOnBoard) ||
      candidate.selectedPoint === undefined ||
      (candidate.selectedPoint !== null &&
        (!Number.isInteger(candidate.selectedPoint) ||
          candidate.selectedPoint < 0 ||
          candidate.selectedPoint >= TOTAL_POINTS)) ||
      typeof candidate.mustRemove !== "boolean" ||
      !validWinner
    ) {
      return createInitialState();
    }

    const validState = candidate as GameState;
    const restored: PersistedGameState = {
      board: [...validState.board],
      currentPlayer: validState.currentPlayer,
      phase: validState.phase,
      piecesToPlace: { ...validState.piecesToPlace },
      piecesOnBoard: { ...validState.piecesOnBoard },
      mustRemove: validState.mustRemove,
      winner: validState.winner,
    };
    return toGameState(restored, validState.selectedPoint);
  } catch {
    return createInitialState();
  }
}

export function createGameStore() {
  let state = $state<GameState>(loadSavedState());

  $effect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage can be unavailable in restricted browser contexts.
    }
  });

  function reset(): void {
    state = createInitialState();
  }

  function dispatch(action: GameAction): void {
    try {
      state = toGameState(applyGameAction(toPersistedState(state), action));
    } catch (error) {
      if (error instanceof GameRuleError) return;
      throw error;
    }
  }

  function getCurrentMillsForPlayer(player: Player): Set<number> {
    const result = new Set<number>();
    MILLS.forEach((mill, i) => {
      if (mill.every((p) => state.board[p] === player)) result.add(i);
    });
    return result;
  }

  function handlePointClick(point: number): void {
    if (state.winner) return;

    if (state.mustRemove) {
      removePiece(point);
      return;
    }

    if (state.phase === "placing") {
      placePiece(point);
    } else {
      handleMovePhase(point);
    }
  }

  function placePiece(point: number): void {
    if (state.board[point] !== null) return;
    dispatch({ type: "place", point });
  }

  function handleMovePhase(point: number): void {
    const player = state.currentPlayer;

    if (state.selectedPoint === null) {
      if (state.board[point] === player) {
        state.selectedPoint = point;
      }
      return;
    }

    if (state.selectedPoint === point) {
      state.selectedPoint = null;
      return;
    }

    if (state.board[point] === player) {
      state.selectedPoint = point;
      return;
    }

    if (state.board[point] === null) {
      tryMove(state.selectedPoint, point);
    }
  }

  function tryMove(from: number, to: number): void {
    const isFlying = state.phase === "flying";

    if (!isFlying && !ADJACENCY[from].includes(to)) return;
    dispatch({ type: "move", from, to });
  }

  function removePiece(point: number): void {
    const opp = opponent(state.currentPlayer);
    const removable = getRemovablePieces(state.board, opp);

    if (!removable.includes(point)) return;
    dispatch({ type: "remove", point });
  }

  function getRemovableTargets(): number[] {
    if (!state.mustRemove) return [];
    return getRemovablePieces(state.board, opponent(state.currentPlayer));
  }

  function getValidDestinations(): number[] {
    if (state.selectedPoint === null) return [];
    const player = state.currentPlayer;
    const isFlying =
      state.phase === "flying" && state.piecesOnBoard[player] <= 3;

    if (isFlying) {
      const empty: number[] = [];
      for (let i = 0; i < state.board.length; i++) {
        if (state.board[i] === null) empty.push(i);
      }
      return empty;
    }

    return ADJACENCY[state.selectedPoint].filter(
      (p) => state.board[p] === null,
    );
  }

  return {
    get state() {
      return state;
    },
    reset,
    handlePointClick,
    getCurrentMillsForPlayer,
    getRemovableTargets,
    getValidDestinations,
  };
}

export type GameStore = ReturnType<typeof createGameStore>;

function toPersistedState(state: GameState): PersistedGameState {
  return {
    board: state.board,
    currentPlayer: state.currentPlayer,
    phase: state.phase,
    piecesToPlace: state.piecesToPlace,
    piecesOnBoard: state.piecesOnBoard,
    mustRemove: state.mustRemove,
    winner: state.winner,
  };
}
