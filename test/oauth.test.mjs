import test from "node:test";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { configureOAuth } from "../dist/oauth-resource.js";

test("OAuth requires the configured owner, issuer, resource, expiry and scopes", async () => {
  const issuer = "https://issuer.example";
  const resource = "https://mcp.example/obsidian";
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "fixture", alg: "ES256" };
  const oauth = configureOAuth(
    {
      OAUTH_ISSUER: issuer,
      OAUTH_RESOURCE: resource,
      OAUTH_OWNER_SUBJECT: "owner",
      OAUTH_CLIENT_IDS: "fixture",
      OAUTH_JWKS_URL: issuer + "/jwks",
    },
    async () => Response.json({ keys: [jwk] }),
  );
  const sign = (claims = {}) =>
    new SignJWT({
      sub: "owner",
      iss: issuer,
      aud: resource,
      exp: Math.floor(Date.now() / 1000) + 120,
      azp: "fixture",
      scope: "obsidian.read",
      ...claims,
    })
      .setProtectedHeader({ alg: "ES256", kid: "fixture" })
      .sign(privateKey);

  assert.equal(
    oauth.metadataPath,
    "/.well-known/oauth-protected-resource/obsidian",
  );
  const readGrant = await oauth.verify(await sign());
  assert.equal(readGrant.scope, "read");
  assert.equal(readGrant.client, "fixture");
  assert.equal(
    (await oauth.verify(await sign({ scope: "obsidian.read obsidian.write" })))
      .scope,
    "read-write",
  );
  assert.equal(
    (
      await oauth.verify(
        await sign({
          scope: undefined,
          scp: ["obsidian.read", "obsidian.write"],
        }),
      )
    ).scope,
    "read-write",
  );
  assert.equal(
    (await oauth.verify(await sign({ scope: undefined, scp: "obsidian.read" })))
      .scope,
    "read",
  );
  for (const claims of [
    { scope: undefined },
    { scope: undefined, scp: [1] },
    { aud: "https://mcp.example/anki" },
    { sub: "another-user" },
    { iss: "https://other.example" },
    { azp: "unlisted" },
    { client_id: "different" },
    { exp: 1 },
    { scope: "anki.read" },
  ])
    assert.equal(await oauth.verify(await sign(claims)), undefined);
  assert.equal(await oauth.verify("legacy-token"), undefined);
});
