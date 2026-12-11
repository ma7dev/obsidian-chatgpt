import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  describeOwnerOperation,
  findPendingOwnerOperation,
  recordOwnerDecision,
  type PendingOwnerOperation,
} from "./owner-confirmation.js";

/** Sign-ins older than this cannot confirm anything. */
export const MAX_SIGN_IN_AGE_SECONDS = 300;
const LOGIN_TTL_MS = 10 * 60000;
const MAX_PENDING = 50;
const MAX_FORM_BYTES = 2048;
const STATE_COOKIE = "__Secure-obsidian_login";
const FORM_COOKIE = "__Secure-obsidian_confirm";
const OPERATION_ID = /^[a-f0-9]{64}$/;

interface Login {
  id: string;
  nonce: string;
  verifier: string;
  expires: number;
}

interface Confirmation {
  id: string;
  authTime: number;
}

interface Endpoints {
  authorization: string;
  token: string;
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");
const secret = () => base64url(randomBytes(32));

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}

function sameSecret(a: string | undefined, b: string | undefined) {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(req: IncomingMessage, name: string) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
}

function remember<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= MAX_PENDING) map.delete(map.keys().next().value!);
  map.set(key, value);
}

function take<T>(map: Map<string, T>, key: string | undefined | null) {
  if (!key) return undefined;
  const value = map.get(key);
  map.delete(key);
  return value;
}

function httpsEndpoint(value: unknown, name: string) {
  const url = new URL(String(value ?? ""));
  if (url.protocol !== "https:") throw Error(`${name} must be HTTPS`);
  return url.href;
}

/**
 * A signed-in page where the owner confirms one pending delete or rename. It uses
 * its own confidential OIDC client and accepts only a fresh sign-in by the owner.
 */
export function configureApprovalPage(options: {
  env: NodeJS.ProcessEnv;
  journal: string;
  resource: string;
  owner: string;
}) {
  const { env, journal, owner } = options;
  const clientId = env.OAUTH_APPROVAL_CLIENT_ID?.trim();
  if (!clientId) {
    if (env.OAUTH_APPROVAL_CLIENT_SECRET_FILE)
      throw Error(
        "OAUTH_APPROVAL_CLIENT_SECRET_FILE needs OAUTH_APPROVAL_CLIENT_ID",
      );
    return undefined;
  }
  if (!env.OAUTH_APPROVAL_CLIENT_SECRET_FILE)
    throw Error(
      "OAUTH_APPROVAL_CLIENT_ID needs OAUTH_APPROVAL_CLIENT_SECRET_FILE",
    );
  const clientSecret = readFileSync(
    env.OAUTH_APPROVAL_CLIENT_SECRET_FILE,
    "utf8",
  ).trim();
  if (!clientSecret) throw Error("The approval client secret file is empty");
  const issuer = env.OAUTH_ISSUER!;
  const keys = createRemoteJWKSet(new URL(env.OAUTH_JWKS_URL!), {
    timeoutDuration: 5000,
  });
  const publicUrl = `${options.resource.replace(/\/$/, "")}/approve`;
  const publicPath = new URL(publicUrl).pathname;
  const redirectUri = `${publicUrl}/callback`;
  const logins = new Map<string, Login>();
  const confirmations = new Map<string, Confirmation>();
  let discovery: Promise<Endpoints> | undefined;

  function endpoints() {
    discovery ??= fetch(
      `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
      { signal: AbortSignal.timeout(5000) },
    )
      .then(async (response) => {
        if (!response.ok) throw Error("OIDC discovery failed");
        const metadata = await response.json();
        if (metadata.issuer !== issuer) throw Error("OIDC issuer mismatch");
        return {
          authorization: httpsEndpoint(
            metadata.authorization_endpoint,
            "authorization_endpoint",
          ),
          token: httpsEndpoint(metadata.token_endpoint, "token_endpoint"),
        };
      })
      .catch((e) => {
        discovery = undefined;
        throw e;
      });
    return discovery;
  }

  function page(
    res: ServerResponse,
    status: number,
    title: string,
    body: string,
    headers: Record<string, string | string[]> = {},
  ) {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      ...headers,
    });
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
    );
  }

  const notFound = (res: ServerResponse) =>
    page(
      res,
      404,
      "Nothing to confirm",
      "<p>This link has no pending delete or rename. It may have expired or already been handled. Ask your assistant to try again for a new link.</p>",
    );

  const setCookie = (
    name: string,
    value: string,
    sameSite: string,
    maxAge: number,
  ) =>
    `${name}=${value}; Path=${publicPath}; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}`;

  async function start(res: ServerResponse, op: PendingOwnerOperation) {
    const state = secret();
    const login: Login = {
      id: op.id,
      nonce: secret(),
      verifier: secret(),
      expires: Date.now() + LOGIN_TTL_MS,
    };
    remember(logins, state, login);
    const url = new URL((await endpoints()).authorization);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId!,
      redirect_uri: redirectUri,
      scope: "openid",
      state,
      nonce: login.nonce,
      code_challenge: base64url(
        createHash("sha256").update(login.verifier).digest(),
      ),
      code_challenge_method: "S256",
      prompt: "login",
      max_age: String(MAX_SIGN_IN_AGE_SECONDS),
    }).toString();
    res.writeHead(302, {
      Location: url.href,
      "Set-Cookie": setCookie(STATE_COOKIE, state, "Lax", 600),
      "Referrer-Policy": "no-referrer",
    });
    res.end();
  }

  async function signIn(login: Login, code: string) {
    const response = await fetch((await endpoints()).token, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(
          `${encodeURIComponent(clientId!)}:${encodeURIComponent(clientSecret)}`,
        ).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: login.verifier,
      }),
    });
    if (!response.ok) return undefined;
    const idToken = (await response.json())?.id_token;
    if (typeof idToken !== "string") return undefined;
    const { payload } = await jwtVerify(idToken, keys, {
      issuer,
      audience: clientId!,
      algorithms: ["RS256", "ES256", "EdDSA"],
      requiredClaims: ["sub", "exp", "nonce", "auth_time"],
    });
    const now = Date.now() / 1000;
    const authTime = Number(payload.auth_time);
    if (
      payload.sub !== owner ||
      !sameSecret(String(payload.nonce), login.nonce) ||
      (payload.azp !== undefined && payload.azp !== clientId) ||
      !Number.isFinite(authTime) ||
      authTime > now + 60 ||
      now - authTime > MAX_SIGN_IN_AGE_SECONDS
    )
      return undefined;
    return authTime;
  }

  async function callback(req: IncomingMessage, res: ServerResponse, url: URL) {
    const state = url.searchParams.get("state");
    const login = take(logins, state);
    const code = url.searchParams.get("code");
    const clear = setCookie(STATE_COOKIE, "", "Lax", 0);
    if (
      !login ||
      login.expires < Date.now() ||
      !sameSecret(cookie(req, STATE_COOKIE), state ?? undefined) ||
      !code
    )
      return page(
        res,
        400,
        "Sign-in not accepted",
        "<p>This sign-in link is invalid or was already used. Open the confirmation link again.</p>",
        { "Set-Cookie": clear },
      );
    const authTime = await signIn(login, code).catch(() => undefined);
    if (authTime === undefined)
      return page(
        res,
        403,
        "Sign-in not accepted",
        "<p>Only the vault owner can confirm, and the sign-in must be less than five minutes old.</p>",
        { "Set-Cookie": clear },
      );
    const op = findPendingOwnerOperation(journal, login.id);
    if (!op) return notFound(res);
    const token = secret();
    remember(confirmations, token, { id: op.id, authTime });
    const affected = op.affectedPaths
      .map((p) => `<li>${escapeHtml(p)}</li>`)
      .join("");
    page(
      res,
      200,
      op.action === "delete" ? "Confirm delete" : "Confirm rename",
      `<p>${escapeHtml(describeOwnerOperation(op))}</p>${
        affected ? `<p>Files that will change:</p><ul>${affected}</ul>` : ""
      }<form method="post" action="${escapeHtml(`${publicUrl}/${op.id}`)}"><input type="hidden" name="token" value="${token}"><button name="decision" value="confirm">Confirm</button> <button name="decision" value="reject">Reject</button></form><p>Only this exact request is affected. The confirmation ends five minutes after you signed in.</p>`,
      {
        "Set-Cookie": [clear, setCookie(FORM_COOKIE, token, "Strict", 300)],
      },
    );
  }

  async function decide(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    origin: string,
  ) {
    if (req.headers.origin !== origin) {
      res.writeHead(403);
      res.end();
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_FORM_BYTES) {
        res.writeHead(413);
        res.end();
        return;
      }
      chunks.push(chunk);
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const token = form.get("token") ?? undefined;
    const decision = form.get("decision");
    const confirmation = take(confirmations, token);
    const clear = setCookie(FORM_COOKIE, "", "Strict", 0);
    if (
      !confirmation ||
      confirmation.id !== id ||
      !sameSecret(cookie(req, FORM_COOKIE), token) ||
      (decision !== "confirm" && decision !== "reject")
    )
      return page(
        res,
        400,
        "Not accepted",
        "<p>This form is invalid or was already used. Open the confirmation link again.</p>",
        { "Set-Cookie": clear },
      );
    if (Date.now() / 1000 - confirmation.authTime > MAX_SIGN_IN_AGE_SECONDS)
      return page(
        res,
        403,
        "Sign-in too old",
        "<p>More than five minutes passed since you signed in. Open the confirmation link again.</p>",
        { "Set-Cookie": clear },
      );
    try {
      recordOwnerDecision(journal, id, decision, "web");
    } catch {
      return notFound(res);
    }
    page(
      res,
      200,
      decision === "confirm" ? "Confirmed" : "Rejected",
      decision === "confirm"
        ? "<p>Go back to your chat and ask your assistant to repeat the same request. It will run once.</p>"
        : "<p>The request was rejected. It will not run.</p>",
      { "Set-Cookie": clear },
    );
  }

  return {
    /** Public base URL; append an operation ID to get a confirmation link. */
    url: publicUrl,
    /** Returns false for requests that are not confirmation-page routes. */
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      origin: string,
    ): Promise<boolean> {
      const url = new URL(req.url ?? "/", origin);
      const rest = [`${publicPath}/`, "/approve/"]
        .filter((prefix) => url.pathname.startsWith(prefix))
        .map((prefix) => url.pathname.slice(prefix.length))[0];
      if (rest === undefined) return false;
      const [id, extra] = rest.split("/");
      if (extra !== undefined) return false;
      if (req.method === "GET" && id === "callback") {
        await callback(req, res, url);
        return true;
      }
      if (!id || !OPERATION_ID.test(id)) {
        res.writeHead(404);
        res.end();
        return true;
      }
      if (req.method === "POST") {
        await decide(req, res, id, origin);
        return true;
      }
      if (req.method !== "GET") {
        res.writeHead(405, { Allow: "GET, POST" });
        res.end();
        return true;
      }
      const op = findPendingOwnerOperation(journal, id);
      if (!op) notFound(res);
      else await start(res, op);
      return true;
    },
  };
}
