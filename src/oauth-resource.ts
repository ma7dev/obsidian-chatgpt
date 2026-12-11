import {
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JWTPayload,
} from "jose";

function httpsUrl(value: string | undefined, key: string) {
  const url = new URL(value ?? "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error(`${key} must be a canonical HTTPS URL`);
  return url;
}

/** RFC 9068 uses a space-separated `scope`; Okta and Entra issue an `scp` array or string. */
function tokenScopes(payload: JWTPayload): string[] | undefined {
  const value = payload.scope ?? payload.scp;
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  if (Array.isArray(value) && value.every((s) => typeof s === "string"))
    return value;
}

export function configureOAuth(
  env: NodeJS.ProcessEnv,
  fetchJwks?: typeof fetch,
) {
  if (
    !env.OAUTH_ISSUER &&
    !env.OAUTH_RESOURCE &&
    !env.OAUTH_JWKS_URL &&
    !env.OAUTH_OWNER_SUBJECT &&
    !env.OAUTH_CLIENT_IDS
  )
    return undefined;
  const issuer = httpsUrl(env.OAUTH_ISSUER, "OAUTH_ISSUER");
  const resource = httpsUrl(env.OAUTH_RESOURCE, "OAUTH_RESOURCE");
  const jwks = httpsUrl(env.OAUTH_JWKS_URL, "OAUTH_JWKS_URL");
  const owner = env.OAUTH_OWNER_SUBJECT?.trim();
  if (!owner) throw Error("OAUTH_OWNER_SUBJECT is required");
  const clients = new Set(
    env.OAUTH_CLIENT_IDS?.split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  if (!clients.size)
    throw Error("OAUTH_CLIENT_IDS must list the allowed OAuth client IDs");
  const keys = createRemoteJWKSet(jwks, {
    timeoutDuration: 5000,
    [customFetch]: fetchJwks,
  });
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname.replace(/\/$/, "")}`;
  return {
    metadataPath,
    challenge: `Bearer resource_metadata="${resource.origin}${metadataPath}"`,
    metadata: {
      resource: resource.href,
      authorization_servers: [env.OAUTH_ISSUER!],
      scopes_supported: ["obsidian.read", "obsidian.write"],
      bearer_methods_supported: ["header"],
    },
    async verify(token: string) {
      if (!token || token.length > 16384 || token.split(".").length !== 3)
        return;
      try {
        const { payload } = await jwtVerify(token, keys, {
          issuer: env.OAUTH_ISSUER!,
          audience: resource.href,
          algorithms: ["RS256", "ES256", "EdDSA"],
          requiredClaims: ["exp", "sub"],
        });
        const scopes = tokenScopes(payload);
        if (payload.sub !== owner || !scopes) return;
        if (
          payload.client_id &&
          payload.azp &&
          payload.client_id !== payload.azp
        )
          return;
        const client = payload.client_id ?? payload.azp;
        if (typeof client !== "string" || !clients.has(client)) return;
        if (!scopes.includes("obsidian.read")) return;
        return {
          scope: scopes.includes("obsidian.write")
            ? ("read-write" as const)
            : ("read" as const),
          expiresAt: payload.exp! * 1000,
          identity: JSON.stringify([issuer.href, owner, client]),
          client,
        };
      } catch {
        return undefined;
      }
    },
  };
}
