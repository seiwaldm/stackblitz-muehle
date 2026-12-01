<script lang="ts">
  import { onMount } from 'svelte'
  import type {
    RealtimeChannel,
    Session,
    SupabaseClient,
  } from '@supabase/supabase-js'
  import Board from './Board.svelte'
  import GameOverModal from './GameOverModal.svelte'
  import GameStatus from './GameStatus.svelte'
  import PlayerPanel from './PlayerPanel.svelte'
  import { ADJACENCY } from '../game/board'
  import { getMillIndicesForPlayer, getRemovablePieces } from '../game/rules'
  import {
    toGameState,
    type GameAction,
    type PersistedGameState,
  } from '../game/engine'
  import type { GameState, Player } from '../game/types'
  import { supabase, supabaseConfigured } from '../supabase'

  interface GameRow {
    id: string
    host_id: string
    guest_id: string | null
    visibility: 'public' | 'invite'
    invite_code: string | null
    status: 'waiting' | 'active' | 'finished'
    state: PersistedGameState
    version: number
    created_at: string
    updated_at: string
  }

  const client = supabase
  const gameColumns =
    'id, host_id, guest_id, visibility, invite_code, status, state, version, created_at, updated_at'

  let session = $state<Session | null>(null)
  let game = $state<GameRow | null>(null)
  let gameState = $state<GameState | null>(null)
  let inviteCode = $state('')
  let busy = $state(false)
  let connected = $state(false)
  let errorMessage = $state('')
  let notice = $state('')
  let gameChannel: RealtimeChannel | null = null

  const playerSide = $derived(
    game && session
      ? game.host_id === session.user.id
        ? 'white'
        : game.guest_id === session.user.id
          ? 'black'
          : null
      : null,
  )
  const yourTurn = $derived(
    game?.status === 'active' &&
      gameState?.currentPlayer === playerSide &&
      playerSide !== null,
  )
  const currentUserName = $derived(
    session?.user.user_metadata.user_name ??
      session?.user.user_metadata.preferred_username ??
      session?.user.email ??
      'Signed in',
  )

  onMount(() => {
    if (!client) return

    const { data } = client.auth.onAuthStateChange((_event, nextSession) => {
      const previousId = session?.user.id
      session = nextSession

      if (!nextSession) {
        clearGame()
      } else if (previousId && previousId !== nextSession.user.id) {
        clearGame()
        queueMicrotask(() => void restoreOngoingGame(nextSession.user.id))
      }
    })

    void client.auth
      .getSession()
      .then(({ data: sessionData, error }) => {
        if (error) throw error
        session = sessionData.session
        if (sessionData.session) {
          return restoreOngoingGame(sessionData.session.user.id)
        }
      })
      .catch((error: unknown) => setError(error))

    return () => {
      data.subscription.unsubscribe()
      clearSubscription()
    }
  })

  async function signIn(): Promise<void> {
    errorMessage = ''
    try {
      const auth = requireClient()
      const redirectTo = new URL(window.location.href)
      redirectTo.searchParams.set('mode', 'online')
      const { error } = await auth.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: redirectTo.toString() },
      })
      if (error) throw error
    } catch (error) {
      setError(error)
    }
  }

  async function signOut(): Promise<void> {
    errorMessage = ''
    try {
      const { error } = await requireClient().auth.signOut()
      if (error) throw error
    } catch (error) {
      setError(error)
    }
  }

  async function createInvite(): Promise<void> {
    await startGame({ action: 'create_invite' })
  }

  async function quickMatch(): Promise<void> {
    await startGame({ action: 'quick_match' })
  }

  async function joinInvite(): Promise<void> {
    await startGame({ action: 'join_invite', inviteCode })
  }

  async function startGame(body: Record<string, unknown>): Promise<void> {
    await withBusy(async () => {
      const result = await invokeGameApi(body)
      showGame(result)
    })
  }

  async function cancelWaitingGame(): Promise<void> {
    if (!game) return
    await withBusy(async () => {
      await invokeGameApi({ action: 'cancel_waiting', gameId: game?.id })
      clearGame()
    })
  }

  async function makeMove(move: GameAction): Promise<void> {
    if (!game) return
    await withBusy(async () => {
      const result = await invokeGameApi({
        action: 'make_move',
        gameId: game?.id,
        move,
      })
      showGame(result)
    })
  }

  async function handlePointClick(point: number): Promise<void> {
    const state = gameState
    if (!state || !yourTurn || busy || !playerSide) return

    if (state.mustRemove) {
      await makeMove({ type: 'remove', point })
      return
    }

    if (state.phase === 'placing') {
      await makeMove({ type: 'place', point })
      return
    }

    if (state.selectedPoint === null) {
      if (state.board[point] === playerSide) {
        gameState = { ...state, selectedPoint: point }
      }
      return
    }

    if (state.selectedPoint === point) {
      gameState = { ...state, selectedPoint: null }
      return
    }

    if (state.board[point] === playerSide) {
      gameState = { ...state, selectedPoint: point }
      return
    }

    if (state.board[point] === null) {
      await makeMove({ type: 'move', from: state.selectedPoint, to: point })
    }
  }

  async function copyInviteCode(): Promise<void> {
    if (!game?.invite_code) return
    try {
      await navigator.clipboard.writeText(game.invite_code)
      notice = 'Invite code copied.'
    } catch (error) {
      setError(error)
    }
  }

  async function restoreOngoingGame(userId: string): Promise<void> {
    const auth = client
    if (!auth) return

    const { data, error } = await auth
      .from('games')
      .select(gameColumns)
      .or(`host_id.eq.${userId},guest_id.eq.${userId}`)
      .in('status', ['waiting', 'active'])
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) {
      setError(error)
      return
    }
    if (data) showGame(data as unknown as GameRow)
  }

  async function invokeGameApi(
    body: Record<string, unknown>,
  ): Promise<GameRow> {
    const auth = requireClient()
    const currentSession = session
    if (!currentSession) throw new Error('Sign in to play online.')

    const { data, error } = await auth.functions.invoke<{
      game?: GameRow
      error?: string
    }>('game-api', {
      body,
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
      },
    })

    if (error) {
      if ('context' in error && error.context instanceof Response) {
        const responseBody = await error.context
          .clone()
          .json()
          .catch(() => null)
        if (
          responseBody &&
          typeof responseBody === 'object' &&
          'error' in responseBody &&
          typeof responseBody.error === 'string'
        ) {
          throw new Error(responseBody.error)
        }
      }
      throw error
    }
    if (!data?.game) throw new Error(data?.error ?? 'The game request failed.')
    return data.game
  }

  function showGame(nextGame: GameRow): void {
    game = nextGame
    gameState = toGameState(nextGame.state)
    errorMessage = ''
    notice = ''
    watchGame(nextGame.id)
  }

  function watchGame(gameId: string): void {
    clearSubscription()
    const auth = client
    if (!auth) return

    gameChannel = auth
      .channel(`game-${gameId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'games',
          filter: `id=eq.${gameId}`,
        },
        (payload) => {
          const nextGame = payload.new as unknown as GameRow
          if (nextGame.id !== gameId || nextGame.version < (game?.version ?? 0)) {
            return
          }
          game = nextGame
          gameState = toGameState(nextGame.state)
        },
      )
      .subscribe((status) => {
        connected = status === 'SUBSCRIBED'
      })
  }

  function clearSubscription(): void {
    const channel = gameChannel
    gameChannel = null
    connected = false
    if (channel && client) void client.removeChannel(channel)
  }

  function clearGame(): void {
    clearSubscription()
    game = null
    gameState = null
  }

  function returnToLobby(): void {
    clearGame()
    errorMessage = ''
    notice = ''
  }

  async function withBusy(task: () => Promise<void>): Promise<void> {
    busy = true
    errorMessage = ''
    notice = ''
    try {
      await task()
    } catch (error) {
      setError(error)
    } finally {
      busy = false
    }
  }

  function setError(error: unknown): void {
    errorMessage =
      error instanceof Error ? error.message : 'Something went wrong.'
  }

  function requireClient(): SupabaseClient {
    if (!client) {
      throw new Error('Online play is not configured for this app.')
    }
    return client
  }

  function getDestinations(state: GameState): number[] {
    if (state.selectedPoint === null) return []
    if (state.phase === 'flying' && state.piecesOnBoard[state.currentPlayer] <= 3) {
      return state.board.flatMap((cell, index) => (cell === null ? [index] : []))
    }
    return ADJACENCY[state.selectedPoint].filter(
      (point) => state.board[point] === null,
    )
  }

  function getRemovableTargets(state: GameState): number[] {
    if (!state.mustRemove) return []
    const opponent: Player = state.currentPlayer === 'white' ? 'black' : 'white'
    return getRemovablePieces(state.board, opponent)
  }

  function leaveFinishedGame(): void {
    returnToLobby()
  }

</script>

<section class="online-play">
  <div class="online-heading">
    <div>
      <h2>Online multiplayer</h2>
      <p>Sign in, find an opponent, or invite someone to a private game.</p>
    </div>
    {#if session}
      <div class="account">
        <span>{currentUserName}</span>
        <button class="secondary-button" onclick={() => void signOut()}>Sign out</button>
      </div>
    {/if}
  </div>

  {#if !supabaseConfigured}
    <div class="online-message">
      <h3>Connect this app to Supabase</h3>
      <p>
        Copy <code>.env.example</code> to <code>.env.local</code>, then set the
        project's publishable key. Restart the dev server after saving it.
      </p>
    </div>
  {:else if !session}
    <div class="online-message sign-in">
      <p>Sign in with GitHub to create a game and keep your progress in sync.</p>
      <button class="primary-button" disabled={busy} onclick={() => void signIn()}>
        Sign in with GitHub
      </button>
    </div>
  {:else if game && gameState}
    <div class="game-toolbar">
      <div class="connection-status" class:connected>
        <span class="connection-dot"></span>
        {connected ? 'Live sync connected' : 'Connecting to live sync…'}
      </div>
      {#if game.status === 'waiting'}
        {#if game.visibility === 'invite'}
          <div class="invite-callout">
            <span>Share this code with your opponent</span>
            <strong>{game.invite_code}</strong>
            <button class="secondary-button" onclick={() => void copyInviteCode()}>
              Copy code
            </button>
          </div>
        {:else}
          <p class="waiting-copy">Looking for an opponent… Keep this page open.</p>
        {/if}
        <button
          class="secondary-button"
          disabled={busy}
          onclick={() => void cancelWaitingGame()}
        >
          Cancel
        </button>
      {:else}
        <div class="seat-labels">
          <span>{playerSide === 'white' ? 'You (White)' : 'White'}</span>
          <span>{playerSide === 'black' ? 'You (Black)' : 'Black'}</span>
        </div>
        {#if game.status === 'finished'}
          <button class="secondary-button" onclick={returnToLobby}>Back to lobby</button>
        {/if}
      {/if}
    </div>

    {#if game.status === 'active'}
      <div class="game-layout online-game-layout">
        <div class="side-panel">
          <PlayerPanel
            player="white"
            isCurrentTurn={gameState.currentPlayer === 'white' && !gameState.winner}
            piecesToPlace={gameState.piecesToPlace.white}
            piecesOnBoard={gameState.piecesOnBoard.white}
          />
        </div>
        <div class="board-area">
          <GameStatus state={gameState} />
          <Board
            state={gameState}
            validDestinations={getDestinations(gameState)}
            removableTargets={getRemovableTargets(gameState)}
            millsForCurrent={getMillIndicesForPlayer(
              gameState.board,
              gameState.currentPlayer,
            )}
            inputDisabled={!yourTurn || busy}
            onPointClick={(point) => void handlePointClick(point)}
          />
          <p class="turn-help" aria-live="polite">
            {yourTurn
              ? gameState.mustRemove
                ? 'Select an opponent piece to remove.'
                : 'Your move.'
              : 'Waiting for the other player to move.'}
          </p>
        </div>
        <div class="side-panel">
          <PlayerPanel
            player="black"
            isCurrentTurn={gameState.currentPlayer === 'black' && !gameState.winner}
            piecesToPlace={gameState.piecesToPlace.black}
            piecesOnBoard={gameState.piecesOnBoard.black}
          />
        </div>
      </div>
      {#if gameState.winner}
        <GameOverModal winner={gameState.winner} onPlayAgain={leaveFinishedGame} />
      {/if}
    {:else}
      <div class="waiting-board" aria-live="polite">
        <div class="waiting-board-mark" aria-hidden="true">M</div>
        <p>Game ready. The board will appear when your opponent joins.</p>
      </div>
    {/if}
  {:else}
    <div class="lobby">
      <div class="lobby-actions">
        <button
          class="primary-button"
          disabled={busy}
          onclick={() => void quickMatch()}
        >
          Find a quick match
        </button>
        <button
          class="secondary-button"
          disabled={busy}
          onclick={() => void createInvite()}
        >
          Create invite game
        </button>
      </div>
      <form
        class="join-form"
        onsubmit={(event) => {
          event.preventDefault()
          void joinInvite()
        }}
      >
        <label for="invite-code">Join with an invite code</label>
        <div class="join-input">
          <input
            id="invite-code"
            bind:value={inviteCode}
            maxlength="8"
            minlength="8"
            autocomplete="off"
            autocapitalize="characters"
            placeholder="8-character code"
          />
          <button class="secondary-button" disabled={busy || inviteCode.length !== 8}>
            Join game
          </button>
        </div>
      </form>
      <p class="queue-note">
        Quick match pairs you with the oldest waiting player. If nobody is
        available, you’ll wait in the public queue.
      </p>
    </div>
  {/if}

  {#if errorMessage}
    <p class="feedback error" role="alert">{errorMessage}</p>
  {/if}
  {#if notice}
    <p class="feedback" aria-live="polite">{notice}</p>
  {/if}
</section>

<style>
  .online-play {
    display: flex;
    flex-direction: column;
    gap: 20px;
    width: 100%;
    max-width: 1080px;
  }

  .online-heading,
  .account,
  .game-toolbar,
  .seat-labels,
  .lobby-actions,
  .join-input {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .online-heading p,
  .queue-note,
  .waiting-copy,
  .turn-help {
    margin: 4px 0 0;
    color: var(--text);
    font-size: 14px;
  }

  .account,
  .seat-labels {
    color: var(--text);
    font-size: 14px;
  }

  .online-message,
  .lobby,
  .game-toolbar {
    padding: 20px;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 12px;
  }

  .online-message h3 {
    margin: 0 0 8px;
    color: var(--text-h);
  }

  .online-message p {
    margin: 0 0 16px;
  }

  .sign-in {
    text-align: center;
  }

  .primary-button,
  .secondary-button {
    border-radius: 8px;
    cursor: pointer;
    font: inherit;
    font-size: 14px;
    padding: 10px 16px;
  }

  .primary-button {
    background: var(--accent-color);
    border: 1px solid var(--accent-color);
    color: #fff;
    font-weight: 600;
  }

  .secondary-button {
    background: var(--panel-bg);
    border: 1px solid var(--border);
    color: var(--text-h);
  }

  .primary-button:disabled,
  .secondary-button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .lobby {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .lobby-actions {
    justify-content: flex-start;
  }

  .join-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 480px;
  }

  .join-form label {
    color: var(--text-h);
    font-weight: 600;
  }

  .join-input input {
    min-width: 0;
    flex: 1;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text-h);
    font: inherit;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .queue-note {
    margin: 0;
  }

  .game-toolbar {
    flex-wrap: wrap;
  }

  .connection-status {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text);
    font-size: 13px;
  }

  .connection-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #d29d2b;
  }

  .connection-status.connected .connection-dot {
    background: var(--accent-color);
  }

  .invite-callout {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .invite-callout strong {
    color: var(--text-h);
    font-size: 20px;
    letter-spacing: 0.14em;
  }

  .online-game-layout {
    align-items: flex-start;
  }

  .turn-help {
    min-height: 22px;
  }

  .waiting-board {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    min-height: 280px;
    padding: 24px;
    border: 1px dashed var(--border);
    border-radius: 12px;
    text-align: center;
  }

  .waiting-board-mark {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    margin-bottom: 12px;
    border: 2px solid var(--board-line);
    border-radius: 50%;
    color: var(--board-line);
    font-size: 32px;
    font-weight: 700;
  }

  .waiting-board p {
    margin: 0;
    color: var(--text);
  }

  .feedback {
    margin: 0;
    color: var(--text);
  }

  .feedback.error {
    color: #b42318;
  }

  @media (max-width: 700px) {
    .online-heading,
    .account,
    .game-toolbar {
      align-items: flex-start;
      flex-direction: column;
    }

    .lobby-actions,
    .invite-callout,
    .join-input {
      align-items: stretch;
      flex-direction: column;
    }
  }
</style>
