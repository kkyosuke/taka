import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { CompactEncrypt, compactDecrypt } from "jose";
import { z } from "zod";
import type { TaskDatabase } from "../db/queries.ts";
import { githubConnection as links } from "../db/schema/github.ts";

type Session = { userId: string; sessionId: string };
const callbackPath = "/api/account/github/callback";
export function githubConfig(env: Record<string, string | undefined> = process.env) {
  const clientId = env.TAKA_GITHUB_CLIENT_ID;
  const clientSecret = env.TAKA_GITHUB_CLIENT_SECRET;
  const slug = env.TAKA_GITHUB_APP_SLUG;
  const secret = env.BETTER_AUTH_SECRET;
  if (!clientId || !clientSecret || !slug || !secret || secret.length < 32 || !env.BETTER_AUTH_URL ||
      !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  const origin = new URL(env.BETTER_AUTH_URL).origin;
  return { clientId, clientSecret, slug, secret, callback: origin + callbackPath };
}
type Config = NonNullable<ReturnType<typeof githubConfig>>;

const nonce = () => randomBytes(32).toString("base64url");
const digest = (text: string) => createHash("sha256").update(text).digest("base64url");
function binding(config: Config, purpose: string, ...values: (string | number)[]) {
  return createHmac("sha256", config.secret)
    .update(JSON.stringify(["taka:github:v1", config.clientId, config.callback, purpose, ...values]))
    .digest();
}
function verifier(config: Config, session: Session, state: string) {
  return binding(config, "pkce", session.userId, session.sessionId, state).toString("base64url");
}

// A row without a grant is a saved service. Adding it never starts OAuth.
export async function addGithub(db: TaskDatabase, userId: string) {
  await db.insert(links).values({ userId }).onConflictDoNothing({ target: links.userId });
}

export async function beginGithub(db: TaskDatabase, config: Config, session: Session) {
  const state = nonce();
  const proof = verifier(config, session, state);
  const pending = { stateHash: digest(proof), stateUntil: Date.now() + 10 * 60_000 };
  const [saved] = await db.update(links).set(pending).where(eq(links.userId, session.userId))
    .returning({ userId: links.userId });
  if (!saved) return null;
  const params = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.callback, state,
    code_challenge: digest(proof), code_challenge_method: "S256",
  });
  return "https://github.com/login/oauth/authorize?" + params;
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
});
const identity = z.object({ id: z.number().int().positive(), login: z.string().min(1).max(100) });
const installationList = z.object({
  total_count: z.number().int().nonnegative(),
  installations: z.array(z.object({
    account: z.object({ login: z.string(), type: z.string() }).nullish(),
    suspended_at: z.string().nullish(),
    permissions: z.object({ pull_requests: z.string().optional() }),
    repository_selection: z.enum(["selected", "all"]),
  })),
});
type Grant = { token: string; refresh?: string; expires: number | null };
export class Reconnect extends Error {}

async function exchange(config: Config, data: Record<string, string>, send: typeof fetch): Promise<Grant> {
  const response = await send("https://github.com/login/oauth/access_token", {
    method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10000),
    headers: { Accept: "application/json", "User-Agent": "TAKA" },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...data }),
  });
  // Workers supports manual redirect handling. Never resend secrets or accept
  // credentials in the body of a redirect response.
  if (response.status >= 500 || response.status === 429 || (response.status >= 300 && response.status < 400))
    throw Error("GitHub unavailable");
  const result = await response.json();
  if (result?.error === "bad_refresh_token" || result?.error === "expired_token") throw new Reconnect();
  const grant = tokenSchema.safeParse(result);
  if (!response.ok || !grant.success) throw Error("GitHub authorization failed");
  return {
    token: grant.data.access_token, refresh: grant.data.refresh_token,
    expires: grant.data.expires_in ? Date.now() + grant.data.expires_in * 1000 : null,
  };
}

type GraphQuery = { query: string; variables: object };
async function api(path: string, token: string, send: typeof fetch, query?: GraphQuery) {
  const response = await send("https://api.github.com" + path, {
    redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10000),
    ...(query && { method: "POST", body: JSON.stringify(query) }),
    headers: { ...(query && { "Content-Type": "application/json" }), Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "User-Agent": "TAKA" },
  });
  if (response.status === 401) throw new Reconnect();
  if (!response.ok) throw Error("GitHub API unavailable");
  return response.json();
}

// A credential copied to a different TAKA account or GitHub ID cannot be reused.
function seal(config: Config, userId: string, githubId: number, grant: Grant) {
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(grant)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .encrypt(binding(config, "grant", userId, githubId));
}

export async function finishGithub(
  db: TaskDatabase, config: Config, session: Session, params: URLSearchParams, send: typeof fetch = fetch,
) {
  const state = params.get("state");
  if (!state || !/^[\w-]{43}$/.test(state) || params.getAll("state").length !== 1) return "invalid";
  const proof = verifier(config, session, state);
  const owner = eq(links.userId, session.userId);
  // Consume before contacting GitHub. Disconnect or a new authorization while
  // GitHub is responding invalidates this attempt, including its final write.
  const ticket = nonce();
  const [attempt] = await db.update(links).set({ stateHash: ticket, stateUntil: null })
    .where(and(owner, eq(links.stateHash, digest(proof)), gt(links.stateUntil, Date.now())))
    .returning({ githubId: links.githubId });
  if (!attempt) return "invalid";
  if (params.get("error") === "access_denied") return "cancelled";
  const code = params.get("code");
  if (!code || code.length > 512 || params.getAll("code").length !== 1 || params.has("error")) return "invalid";
  const grant = await exchange(config, { code, code_verifier: proof, redirect_uri: config.callback }, send);
  const user = identity.parse(await api("/user", grant.token, send));
  if (attempt.githubId !== null && attempt.githubId !== user.id) return "different";
  const credential = await seal(config, session.userId, user.id, grant);
  const [updated] = await db.update(links).set({
    githubId: user.id, login: user.login, credential, stateHash: null,
  }).where(and(owner, eq(links.stateHash, ticket))).returning({ login: links.login });
  return updated ? "connected" : "invalid";
}

type SavedLink = typeof links.$inferSelect;
function savedGithub(db: TaskDatabase, userId: string) {
  return db.select().from(links).where(eq(links.userId, userId));
}

async function unseal(config: Config, row: SavedLink): Promise<Grant | undefined> {
  const { userId, githubId, credential } = row;
  if (!githubId || !credential) return;
  try {
    const { plaintext } = await compactDecrypt(credential, binding(config, "grant", userId, githubId),
      { keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] });
    const grant: Grant = JSON.parse(new TextDecoder().decode(plaintext));
    if (grant.token && (grant.refresh || !grant.expires || grant.expires > Date.now())) return grant;
  } catch { /* Changed key or account. Require a new grant. */ }
}

// Merely deciding which tools to offer must not contact GitHub or rotate a token.
export async function githubLinked(db: TaskDatabase, userId: string, config: Config | null) {
  if (!config) return false;
  const [row] = await savedGithub(db, userId);
  return !!(row && await unseal(config, row));
}

export async function githubRead(
  db: TaskDatabase, config: Config, userId: string, send: typeof fetch,
  query: GraphQuery,
) {
  const [row] = await savedGithub(db, userId);
  return readFor(db, config, row, send, query);
}

async function readFor(
  db: TaskDatabase, config: Config, row: SavedLink | undefined, send: typeof fetch, query?: GraphQuery,
) {
  if (!row?.githubId || !row.credential) throw new Reconnect();
  const { userId, githubId: id } = row;
  let credential = row.credential;
  const current = () => and(eq(links.userId, userId), eq(links.githubId, id), eq(links.credential, credential));
  const linked = () => and(eq(links.userId, userId), eq(links.githubId, id), ne(links.credential, ""));
  let grant = await unseal(config, row);
  if (!grant) throw new Reconnect();
  const reloadRefreshed = async () => {
    const [fresh] = await savedGithub(db, userId);
    if (!fresh || fresh.githubId !== id || !fresh.credential || fresh.credential === credential) return null;
    const unsealed = await unseal(config, fresh);
    if (!unsealed) return null;
    credential = fresh.credential;
    grant = unsealed;
    return unsealed;
  };
  try {
    if (grant.expires && grant.expires <= Date.now() + 60_000 && grant.refresh) {
      let refreshed: Grant | undefined;
      try {
        refreshed = await exchange(config, { grant_type: "refresh_token", refresh_token: grant.refresh }, send);
      } catch (error) {
        if (error instanceof Reconnect && (await reloadRefreshed())) {
          refreshed = undefined;
        } else {
          throw error;
        }
      }
      if (refreshed) {
        const updated = await seal(config, userId, id, refreshed);
        const [saved] = await db.update(links).set({ credential: updated })
          .where(current()).returning({ userId: links.userId });
        if (saved) {
          grant = refreshed;
          credential = updated;
        } else if (!(await reloadRefreshed())) {
          throw new Reconnect();
        }
      }
    }
    const callApi = () => api(query ? "/graphql" : "/user/installations?per_page=100", grant!.token, send, query);
    let data: Awaited<ReturnType<typeof api>>;
    try {
      data = await callApi();
    } catch (error) {
      if (error instanceof Reconnect && (await reloadRefreshed())) {
        data = await callApi();
      } else {
        throw error;
      }
    }
    // Never deliver a response to a session that disconnected while GitHub was responding.
    const [stillLinked] = await db.select({ id: links.githubId }).from(links).where(linked());
    if (!stillLinked) throw new Reconnect();
    return { data, current: linked(), githubId: id };
  } catch (error) {
    // Retain the account identity for safe reauthorization, drop a revoked grant.
    if (error instanceof Reconnect) await db.update(links).set({ credential: "" }).where(current());
    throw error;
  }
}

export async function githubStatus(
  db: TaskDatabase, config: Config | null, userId: string, send: typeof fetch = fetch,
) {
  const [row] = await savedGithub(db, userId);
  const login = row?.login ?? null;
  if (!config || !row?.githubId)
    return { added: !!row, status: config ? "available" : "unconfigured", login };
  try {
    const { data } = await readFor(db, config, row, send);
    // Use the user's installations, never an app-wide installation list.
    const page = installationList.parse(data);
    const accounts = page.installations.flatMap(({ account, permissions, suspended_at, repository_selection }) =>
      account ? [{
        name: account.login, organization: account.type === "Organization",
        selected: repository_selection === "selected",
        readable: !suspended_at && ["read", "write"].includes(permissions.pull_requests ?? ""),
      }] : []);
    return {
      added: true, status: "connected", login, accounts, more: page.total_count > page.installations.length,
      installUrl: "https://github.com/apps/" + config.slug + "/installations/new",
    };
  } catch (error) {
    return { added: true, status: error instanceof Reconnect ? "reconnect" : "unavailable", login };
  }
}

export async function disconnectGithub(db: TaskDatabase, userId: string, unlinkedOnly = false) {
  // A stale "remove from list" must never disconnect a grant added in another tab.
  const [removed] = await db.delete(links)
    .where(and(eq(links.userId, userId), unlinkedOnly ? isNull(links.credential) : undefined))
    .returning({ userId: links.userId });
  return !!removed;
}
