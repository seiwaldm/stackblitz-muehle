import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyGameAction,
  createInitialGameState,
  GameRuleError,
} from '../src/lib/game/engine.ts'

test('a mill requires a capture before the turn changes', () => {
  let state = createInitialGameState()

  state = applyGameAction(state, { type: 'place', point: 0 })
  state = applyGameAction(state, { type: 'place', point: 3 })
  state = applyGameAction(state, { type: 'place', point: 1 })
  state = applyGameAction(state, { type: 'place', point: 4 })
  state = applyGameAction(state, { type: 'place', point: 2 })

  assert.equal(state.currentPlayer, 'white')
  assert.equal(state.mustRemove, true)
  assert.equal(state.phase, 'removing')

  state = applyGameAction(state, { type: 'remove', point: 3 })

  assert.equal(state.currentPlayer, 'black')
  assert.equal(state.mustRemove, false)
  assert.equal(state.piecesOnBoard.black, 1)
  assert.equal(state.phase, 'placing')
})

test('a rejected move leaves the persisted game state unchanged', () => {
  const state = createInitialGameState()
  const before = structuredClone(state)

  assert.throws(
    () => applyGameAction(state, { type: 'move', from: 0, to: 1 }),
    GameRuleError,
  )
  assert.deepEqual(state, before)
})

test('capturing a third piece ends the game after the capture', () => {
  const state = {
    board: Array.from({ length: 24 }, (_, point) => {
      if ([0, 1, 9].includes(point)) return 'white'
      if ([3, 4, 5].includes(point)) return 'black'
      return null
    }),
    currentPlayer: 'white',
    phase: 'flying',
    piecesToPlace: { white: 0, black: 0 },
    piecesOnBoard: { white: 3, black: 3 },
    mustRemove: false,
    winner: null,
  }

  const millFormed = applyGameAction(state, { type: 'move', from: 9, to: 2 })
  assert.equal(millFormed.mustRemove, true)
  assert.equal(millFormed.winner, null)

  const finished = applyGameAction(millFormed, { type: 'remove', point: 3 })
  assert.equal(finished.piecesOnBoard.black, 2)
  assert.equal(finished.winner, 'white')
  assert.equal(finished.phase, 'gameover')
})
