import {
  createClient,
  type SupabaseClient,
} from "npm:@supabase/supabase-js@2.119.2";
import {
  applyGameAction,
  createInitialGameState,
  type GameAction,
  GameRuleError,
  type PersistedGameState,
} from "../../../src/lib/game/engine.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const gameColumns =
  "id, host_id, guest_id, visibility, invite_code, status, state, version, created_at, updated_at";
const inviteAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type GameRow = {
  id: string;
  host_id: string;
  guest_id: string | null;
  visibility: "public" | "invite";
  invite_code: string | null;
  status: "waiting" | "active" | "finished";
  state: PersistedGameState;
  version: number;
  created_at: string;
  updated_at: string;
};

type Database = {
  public: {
    Tables: {
      games: {
        Row: GameRow;
        Insert: {
          host_id: string;
          guest_id?: string | null;
          visibility: GameRow["visibility"];
          invite_code?: string | null;
          status: GameRow["status"];
          state: PersistedGameState;
          version?: number;
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<GameRow>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      quick_match_game: {
        Args: {
          p_user_id: string;
          p_initial_state: PersistedGameState;
        };
        Returns: GameRow[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceRoleKey) {
      throw new ApiError(500, "The game service is not configured.");
    }

    const authorization = request.headers.get("Authorization");
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new ApiError(401, "Sign in to play online.");

    const authClient = createClient<Database>(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(
      token,
    );
    if (authError || !authData.user) {
      throw new ApiError(401, "Your session has expired. Sign in again.");
    }

    const admin = createClient<Database>(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const body = await parseBody(request);
    const game = await handleAction(admin, authData.user.id, body);
    return jsonResponse({ game }, 200);
  } catch (error) {
    if (error instanceof ApiError || error instanceof GameRuleError) {
      const status = error instanceof ApiError ? error.status : 400;
      return jsonResponse({ error: error.message }, status);
    }

    console.error("Game API request failed:", error);
    return jsonResponse(
      { error: "The game request could not be completed." },
      500,
    );
  }
});

async function handleAction(
  admin: SupabaseClient<Database>,
  userId: string,
  body: Record<string, unknown>,
): Promise<GameRow> {
  switch (body.action) {
    case "create_invite":
      return createInviteGame(admin, userId);
    case "quick_match":
      return joinQuickMatch(admin, userId);
    case "join_invite":
      return joinInviteGame(admin, userId, body.inviteCode);
    case "cancel_waiting":
      return cancelWaitingGame(admin, userId, body.gameId);
    case "make_move":
      return makeMove(admin, userId, body.gameId, body.move);
    default:
      throw new ApiError(400, "Unknown game action.");
  }
}

async function createInviteGame(
  admin: SupabaseClient<Database>,
  userId: string,
): Promise<GameRow> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const inviteCode = createInviteCode();
    const { data, error } = await admin
      .from("games")
      .insert({
        host_id: userId,
        visibility: "invite",
        invite_code: inviteCode,
        status: "waiting",
        state: createInitialGameState(),
      })
      .select(gameColumns)
      .single();

    if (!error) return data as GameRow;
    if (error.code !== "23505") {
      console.error("Could not create invite game:", error);
      throw new ApiError(500, "Could not create an invite game.");
    }
  }

  throw new ApiError(503, "Could not generate an invite code. Try again.");
}

async function joinQuickMatch(
  admin: SupabaseClient<Database>,
  userId: string,
): Promise<GameRow> {
  const { data, error } = await admin
    .rpc("quick_match_game", {
      p_user_id: userId,
      p_initial_state: createInitialGameState(),
    })
    .single();

  if (error) {
    console.error("Could not find a quick match:", error);
    throw new ApiError(500, "Could not start quick match.");
  }
  return data;
}

async function joinInviteGame(
  admin: SupabaseClient<Database>,
  userId: string,
  inviteCodeInput: unknown,
): Promise<GameRow> {
  if (typeof inviteCodeInput !== "string") {
    throw new ApiError(400, "Enter a valid invite code.");
  }
  const inviteCode = inviteCodeInput.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(inviteCode)) {
    throw new ApiError(400, "Enter a valid 8-character invite code.");
  }

  const { data, error } = await admin
    .from("games")
    .select(gameColumns)
    .eq("invite_code", inviteCode)
    .maybeSingle();
  if (error) {
    console.error("Could not find invite game:", error);
    throw new ApiError(500, "Could not look up that invite code.");
  }
  if (!data) throw new ApiError(404, "No game was found for that invite code.");

  const game = data as GameRow;
  if (game.host_id === userId || game.guest_id === userId) return game;
  if (game.status !== "waiting") {
    throw new ApiError(409, "That game is no longer waiting for a player.");
  }

  const joined = await claimWaitingGame(admin, game, userId);
  if (!joined) {
    throw new ApiError(409, "Someone else joined that game first.");
  }
  return joined;
}

async function claimWaitingGame(
  admin: SupabaseClient<Database>,
  game: GameRow,
  guestId: string,
): Promise<GameRow | null> {
  const { data, error } = await admin
    .from("games")
    .update({
      guest_id: guestId,
      status: "active",
      state: createInitialGameState(),
      version: game.version + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", game.id)
    .eq("version", game.version)
    .eq("status", "waiting")
    .is("guest_id", null)
    .select(gameColumns)
    .maybeSingle();

  if (error) {
    console.error("Could not join waiting game:", error);
    throw new ApiError(500, "Could not join that game.");
  }
  return (data as GameRow | null) ?? null;
}

async function makeMove(
  admin: SupabaseClient<Database>,
  userId: string,
  gameIdInput: unknown,
  moveInput: unknown,
): Promise<GameRow> {
  if (typeof gameIdInput !== "string") {
    throw new ApiError(400, "A game ID is required.");
  }
  const move = parseMove(moveInput);
  const { data, error } = await admin
    .from("games")
    .select(gameColumns)
    .eq("id", gameIdInput)
    .maybeSingle();
  if (error) {
    console.error("Could not load game for move:", error);
    throw new ApiError(500, "Could not load that game.");
  }
  if (!data) throw new ApiError(404, "That game could not be found.");

  const game = data as GameRow;
  const player = game.host_id === userId
    ? "white"
    : game.guest_id === userId
    ? "black"
    : null;
  if (!player) throw new ApiError(403, "You are not a player in that game.");
  if (game.status !== "active") {
    throw new ApiError(409, "That game is not active.");
  }
  if (game.state.currentPlayer !== player) {
    throw new ApiError(409, "It is the other player’s turn.");
  }

  const state = applyGameAction(game.state, move);
  const { data: updated, error: updateError } = await admin
    .from("games")
    .update({
      state,
      status: state.winner ? "finished" : "active",
      version: game.version + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", game.id)
    .eq("version", game.version)
    .eq("status", "active")
    .select(gameColumns)
    .maybeSingle();

  if (updateError) {
    console.error("Could not save game move:", updateError);
    throw new ApiError(500, "Could not save that move.");
  }
  if (!updated) {
    throw new ApiError(409, "The game changed. Wait for the latest move.");
  }
  return updated as GameRow;
}

async function cancelWaitingGame(
  admin: SupabaseClient<Database>,
  userId: string,
  gameIdInput: unknown,
): Promise<GameRow> {
  if (typeof gameIdInput !== "string") {
    throw new ApiError(400, "A game ID is required.");
  }

  const { data, error } = await admin
    .from("games")
    .delete()
    .eq("id", gameIdInput)
    .eq("host_id", userId)
    .eq("status", "waiting")
    .select(gameColumns)
    .maybeSingle();

  if (error) {
    console.error("Could not cancel waiting game:", error);
    throw new ApiError(500, "Could not cancel that game.");
  }
  if (!data) {
    throw new ApiError(409, "That game is no longer waiting for an opponent.");
  }
  return data as GameRow;
}

function parseMove(value: unknown): GameAction {
  if (!value || typeof value !== "object") {
    throw new ApiError(400, "A valid move is required.");
  }

  const candidate = value as Record<string, unknown>;
  if (
    candidate.type === "place" &&
    Number.isInteger(candidate.point)
  ) {
    return { type: "place", point: candidate.point as number };
  }
  if (
    candidate.type === "move" &&
    Number.isInteger(candidate.from) &&
    Number.isInteger(candidate.to)
  ) {
    return {
      type: "move",
      from: candidate.from as number,
      to: candidate.to as number,
    };
  }
  if (
    candidate.type === "remove" &&
    Number.isInteger(candidate.point)
  ) {
    return { type: "remove", point: candidate.point as number };
  }
  throw new ApiError(400, "A valid move is required.");
}

async function parseBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new ApiError(400, "A JSON object is required.");
    }
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "The request body must be valid JSON.");
  }
}

function createInviteCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(
    bytes,
    (byte) => inviteAlphabet[byte % inviteAlphabet.length],
  )
    .join("");
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}
