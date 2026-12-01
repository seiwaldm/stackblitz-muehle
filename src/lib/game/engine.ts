import { ADJACENCY, MILLS, PIECES_PER_PLAYER, TOTAL_POINTS } from './board.ts'
import { formsNewMill, getRemovablePieces, hasValidMoves } from './rules.ts'
import type { CellValue, GameState, Phase, Player, Winner } from './types.ts'

export interface PersistedGameState {
  board: CellValue[]
  currentPlayer: Player
  phase: Phase
  piecesToPlace: { white: number; black: number }
  piecesOnBoard: { white: number; black: number }
  mustRemove: boolean
  winner: Winner
}

export type GameAction =
  | { type: 'place'; point: number }
  | { type: 'move'; from: number; to: number }
  | { type: 'remove'; point: number }

export class GameRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GameRuleError'
  }
}

export function createInitialGameState(): PersistedGameState {
  return {
    board: new Array<CellValue>(TOTAL_POINTS).fill(null),
    currentPlayer: 'white',
    phase: 'placing',
    piecesToPlace: { white: PIECES_PER_PLAYER, black: PIECES_PER_PLAYER },
    piecesOnBoard: { white: 0, black: 0 },
    mustRemove: false,
    winner: null,
  }
}

export function toGameState(
  persisted: PersistedGameState,
  selectedPoint: number | null = null,
): GameState {
  const mills = new Set<number>()
  MILLS.forEach((mill, index) => {
    const first = persisted.board[mill[0]]
    if (first && mill.every((point) => persisted.board[point] === first)) {
      mills.add(index)
    }
  })

  return {
    ...persisted,
    board: [...persisted.board],
    piecesToPlace: { ...persisted.piecesToPlace },
    piecesOnBoard: { ...persisted.piecesOnBoard },
    selectedPoint,
    mills,
  }
}

export function applyGameAction(
  source: PersistedGameState,
  action: GameAction,
): PersistedGameState {
  assertState(source)
  const state = cloneState(source)

  if (state.winner) throw new GameRuleError('This game has already ended.')
  if (!state.board.every((cell) => cell === null || isPlayer(cell))) {
    throw new GameRuleError('The game state is invalid.')
  }

  switch (action.type) {
    case 'place': {
      assertPoint(action.point)
      if (state.mustRemove || state.phase !== 'placing') {
        throw new GameRuleError('A piece cannot be placed right now.')
      }
      if (state.board[action.point] !== null) {
        throw new GameRuleError('That point is already occupied.')
      }

      const player = state.currentPlayer
      state.board[action.point] = player
      state.piecesToPlace[player] -= 1
      state.piecesOnBoard[player] += 1
      break
    }
    case 'move': {
      assertPoint(action.from)
      assertPoint(action.to)
      if (
        state.mustRemove ||
        (state.phase !== 'moving' && state.phase !== 'flying')
      ) {
        throw new GameRuleError('A piece cannot be moved right now.')
      }
      if (state.board[action.from] !== state.currentPlayer) {
        throw new GameRuleError('Choose one of your own pieces.')
      }
      if (state.board[action.to] !== null) {
        throw new GameRuleError('That destination is occupied.')
      }
      if (
        state.phase !== 'flying' &&
        !ADJACENCY[action.from].includes(action.to)
      ) {
        throw new GameRuleError('That piece cannot move to this point.')
      }

      state.board[action.from] = null
      state.board[action.to] = state.currentPlayer
      break
    }
    case 'remove': {
      assertPoint(action.point)
      if (!state.mustRemove) {
        throw new GameRuleError('There is no opponent piece to remove.')
      }

      const target = opponent(state.currentPlayer)
      if (!getRemovablePieces(state.board, target).includes(action.point)) {
        throw new GameRuleError('That opponent piece cannot be removed.')
      }

      state.board[action.point] = null
      state.piecesOnBoard[target] -= 1
      state.mustRemove = false
      endTurn(state)
      return state
    }
  }

  if (formsNewMill(state.board, action.type === 'move' ? action.to : action.point, state.currentPlayer)) {
    state.mustRemove = true
    state.phase = 'removing'
    return state
  }

  endTurn(state)
  return state
}

function assertState(state: PersistedGameState): void {
  if (
    !Array.isArray(state.board) ||
    state.board.length !== TOTAL_POINTS ||
    !isPlayer(state.currentPlayer) ||
    !isPhase(state.phase) ||
    typeof state.mustRemove !== 'boolean' ||
    !isPieceCount(state.piecesToPlace) ||
    !isPieceCount(state.piecesOnBoard) ||
    !isWinner(state.winner)
  ) {
    throw new GameRuleError('The game state is invalid.')
  }

  for (const player of ['white', 'black'] as const) {
    const onBoard = state.board.filter((cell) => cell === player).length
    if (
      onBoard !== state.piecesOnBoard[player] ||
      onBoard + state.piecesToPlace[player] > PIECES_PER_PLAYER
    ) {
      throw new GameRuleError('The game state is invalid.')
    }
  }
}

function cloneState(state: PersistedGameState): PersistedGameState {
  return {
    ...state,
    board: [...state.board],
    piecesToPlace: { ...state.piecesToPlace },
    piecesOnBoard: { ...state.piecesOnBoard },
  }
}

function endTurn(state: PersistedGameState): void {
  state.currentPlayer = opponent(state.currentPlayer)
  state.mustRemove = false

  if (state.piecesToPlace.white === 0 && state.piecesToPlace.black === 0) {
    if (state.piecesOnBoard.white < 3) state.winner = 'black'
    else if (state.piecesOnBoard.black < 3) state.winner = 'white'
    else if (
      !hasValidMoves(
        state.board,
        state.currentPlayer,
        state.piecesOnBoard[state.currentPlayer],
      )
    ) {
      state.winner = opponent(state.currentPlayer)
    }
  }

  if (state.winner) {
    state.phase = 'gameover'
    return
  }

  if (state.piecesToPlace.white > 0 || state.piecesToPlace.black > 0) {
    state.phase = 'placing'
  } else {
    state.phase =
      state.piecesOnBoard[state.currentPlayer] <= 3 ? 'flying' : 'moving'
  }
}

function assertPoint(point: number): void {
  if (!Number.isInteger(point) || point < 0 || point >= TOTAL_POINTS) {
    throw new GameRuleError('That board point is invalid.')
  }
}

function isPlayer(value: unknown): value is Player {
  return value === 'white' || value === 'black'
}

function isPhase(value: unknown): value is Phase {
  return (
    value === 'placing' ||
    value === 'moving' ||
    value === 'flying' ||
    value === 'removing' ||
    value === 'gameover'
  )
}

function isWinner(value: unknown): value is Winner {
  return value === null || isPlayer(value) || value === 'draw'
}

function isPieceCount(
  value: unknown,
): value is { white: number; black: number } {
  if (typeof value !== 'object' || value === null) return false
  const counts = value as Record<string, unknown>
  return (
    Number.isInteger(counts.white) &&
    (counts.white as number) >= 0 &&
    Number.isInteger(counts.black) &&
    (counts.black as number) >= 0
  )
}

function opponent(player: Player): Player {
  return player === 'white' ? 'black' : 'white'
}
