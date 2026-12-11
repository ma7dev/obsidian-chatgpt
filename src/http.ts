import { conversationIdentity } from "./identity.js";
import { loadSettings } from "./settings.js";
import { MAX_RPC_BYTES } from "./limits.js";
import { createHash } from "node:crypto";
import { constants, readFileSync, realpathSync } from "node:fs";
import { access } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { LISTEN_HOSTS, outside } from "./config.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer } from "./factory.js";
import { configureOAuth } from "./oauth-resource.js";
import { configureApprovalPage } from "./approval-page.js";
import {
  identityPrefix,
  logEvent,
  safeName,
  type LogValue,
} from "./audit-log.js";

loadSettings();
const { VAULT_PATH, TLS_CERT_FILE, TLS_KEY_FILE } = process.env;
for (const key of ["POLICY_PATH", "VAULT_PATH", "PLUGIN_JOURNAL_PATH"])
  if (!process.env[key]) throw Error(`${key} is required`);
const configured = configureOAuth(process.env);
if (!configured)
  throw Error("HTTPS MCP requires a complete OAUTH_* configuration");
const oauth = configured;
const vault = realpathSync(VAULT_PATH!);
const useTls = Boolean(TLS_CERT_FILE && TLS_KEY_FILE);
if ((TLS_CERT_FILE && !TLS_KEY_FILE) || (!TLS_CERT_FILE && TLS_KEY_FILE))
  throw Error(
    "Set both TLS_CERT_FILE and TLS_KEY_FILE, or neither for plain HTTP behind a TLS proxy",
  );
const tls = useTls
  ? {
      cert: readFileSync(TLS_CERT_FILE!),
      key: readFileSync(TLS_KEY_FILE!),
      minVersion: "TLSv1.2" as const,
    }
  : undefined;
if (useTls) {
  outside(vault, TLS_CERT_FILE!);
  outside(vault, TLS_KEY_FILE!);
}
if (process.env.OAUTH_APPROVAL_CLIENT_SECRET_FILE)
  outside(vault, process.env.OAUTH_APPROVAL_CLIENT_SECRET_FILE);
const approvalPage = configureApprovalPage({
  env: process.env,
  journal: process.env.PLUGIN_JOURNAL_PATH!,
  resource: oauth.metadata.resource,
  owner: process.env.OAUTH_OWNER_SUBJECT!.trim(),
});
if (process.env.NTFY_TOKEN_FILE) outside(vault, process.env.NTFY_TOKEN_FILE);
const origin = new URL(oauth.metadata.resource).origin;
// Serving the public paths too lets a tunnel forward requests without rewriting them.
const publicPath = new URL(oauth.metadata.resource).pathname.replace(/\/$/, "");
const isMcpPath = (url: string | undefined) =>
  url === "/mcp" || (publicPath !== "" && url === publicPath);
const routeName = (url: string | undefined) =>
  isMcpPath(url)
    ? "mcp"
    : url === "/healthz"
      ? "healthz"
      : url === oauth.metadataPath
        ? "metadata"
        : url?.startsWith("/approve/") ||
            url?.startsWith(`${publicPath}/approve/`)
          ? "approve"
          : "other";
async function handle(req: IncomingMessage, res: ServerResponse) {
  const started = Date.now();
  const entry: Record<string, LogValue> = { route: routeName(req.url) };
  res.once("close", () => {
    if (entry.route === "healthz" && res.statusCode === 200) return;
    logEvent("http", {
      ...entry,
      http_method: safeName(req.method),
      status: res.statusCode,
      ms: Date.now() - started,
    });
  });
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (useTls) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  if (req.headers.origin !== undefined && req.headers.origin !== origin) {
    res.writeHead(403);
    res.end();
    return;
  }
  // Unauthenticated liveness for Docker and tunnels: status only, never counts, paths or versions.
  if (req.method === "GET" && req.url === "/healthz") {
    const isAvailable = await access(vault, constants.R_OK).then(
      () => true,
      () => false,
    );
    res.writeHead(isAvailable ? 200 : 503, {
      "Content-Type": "application/json",
    });
    res.end(JSON.stringify({ status: isAvailable ? "ok" : "unavailable" }));
    return;
  }
  if (req.method === "GET" && req.url === oauth.metadataPath) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(oauth.metadata));
    return;
  }
  try {
    if (approvalPage && (await approvalPage.handle(req, res, origin))) return;
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
    return;
  }
  const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const grant = token ? await oauth.verify(token) : undefined;
  if (!grant) {
    entry.auth = token ? "invalid" : "missing";
    res.writeHead(401, {
      "WWW-Authenticate": oauth.challenge,
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify({ error: "Sign in to the configured OAuth issuer." }),
    );
    return;
  }
  const actor = createHash("sha256")
    .update(`oauth:${grant.identity}`)
    .update(VAULT_PATH!)
    .digest("hex");
  entry.actor = identityPrefix(actor);
  entry.scope = grant.scope;
  if (!isMcpPath(req.url)) {
    res.writeHead(404);
    res.end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" });
    res.end();
    return;
  }
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_RPC_BYTES) {
        res.writeHead(413);
        res.end();
        return;
      }
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      res.writeHead(400);
      res.end("Invalid JSON");
      return;
    }
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      body.jsonrpc !== "2.0" ||
      typeof body.method !== "string"
    ) {
      res.writeHead(400);
      res.end("Invalid JSON-RPC request");
      return;
    }
    entry.rpc = safeName(body.method);
    if (body.method === "tools/call") entry.tool = safeName(body.params?.name);
    const modern = createMcpHandler(
      () =>
        createServer(
          actor,
          conversationIdentity(body.params?._meta),
          grant.scope === "read",
          approvalPage?.url,
          grant.client,
        ),
      {
        legacy: "reject",
        responseMode: "json",
        maxRequestBodySize: MAX_RPC_BYTES,
      },
    );
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const request = new Request(new URL("/mcp", origin), {
      method: "POST",
      headers: new Headers(req.headers as Record<string, string>),
      signal: abort.signal,
    });
    try {
      await sendResponse(
        await modern.fetch(request, { parsedBody: body }),
        res,
      );
    } finally {
      await modern.close();
    }
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}
const http = useTls
  ? createHttpsServer(tls!, handle)
  : createHttpServer(handle);
async function sendResponse(response: Response, res: ServerResponse) {
  const headers = Object.fromEntries(response.headers);
  headers["cache-control"] = "no-store";
  res.writeHead(response.status, headers);
  if (response.body) {
    const body = response.body as ReadableStream;
    await pipeline(Readable.fromWeb(body), res);
  } else res.end();
}
http.requestTimeout = 30000;
const host = process.env.HOST ?? "127.0.0.1";
if (!(LISTEN_HOSTS as readonly string[]).includes(host))
  throw Error(`HOST must be one of ${LISTEN_HOSTS.join(", ")}`);
if (!useTls)
  console.error(
    "TLS files are unset; serving plain HTTP. Put a TLS proxy in front for any public URL.",
  );
http.listen(Number(process.env.PORT ?? "18741"), host, () =>
  console.error(
    `Obsidian vault ${useTls ? "HTTPS" : "HTTP"} listening on ${host}:${(http.address() as AddressInfo).port}`,
  ),
);
