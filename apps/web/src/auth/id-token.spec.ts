import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createIdTokenVerifier } from "./id-token";

const issuer = "https://issuer.example.test/pool";
const clientId = "public-client-id";
const subject = "synthetic-cognito-subject";
const nonce = "synthetic-nonce-value-for-offline-test";

describe("OIDC ID token verification", () => {
  it("verifies a signed ID token's RS256 signature, issuer, audience, expiry, subject, and nonce", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "offline-fixture";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const verifier = createIdTokenVerifier(
      issuer,
      clientId,
      createLocalJWKSet({ keys: [jwk] }),
    );
    const token = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: "RS256", kid: "offline-fixture", typ: "JWT" })
      .setIssuer(issuer)
      .setAudience(clientId)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    await expect(
      verifier(token, subject, nonce, true),
    ).resolves.toBeUndefined();
    await expect(
      verifier(token, subject, "different-nonce", true),
    ).rejects.toThrow();
    await expect(
      verifier(token, "another-subject", nonce, true),
    ).rejects.toThrow();
    const tokenWithoutNonce = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "offline-fixture", typ: "JWT" })
      .setIssuer(issuer)
      .setAudience(clientId)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verifier(tokenWithoutNonce, subject, nonce)).rejects.toThrow();
  });

  it("rejects wrong issuer, audience, expiry, and invalid signatures offline", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const otherPair = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "offline-fixture";
    jwk.alg = "RS256";
    jwk.use = "sig";
    const verifier = createIdTokenVerifier(
      issuer,
      clientId,
      createLocalJWKSet({ keys: [jwk] }),
    );
    const sign = (
      overrides: { iss?: string; aud?: string; exp?: number } = {},
      key = privateKey,
    ) =>
      new SignJWT({ nonce })
        .setProtectedHeader({
          alg: "RS256",
          kid: "offline-fixture",
          typ: "JWT",
        })
        .setIssuer(overrides.iss ?? issuer)
        .setAudience(overrides.aud ?? clientId)
        .setSubject(subject)
        .setIssuedAt()
        .setExpirationTime(overrides.exp ?? "5m")
        .sign(key);

    await expect(
      verifier(
        await sign({ iss: "https://other.example.test" }),
        subject,
        nonce,
        true,
      ),
    ).rejects.toThrow();
    await expect(
      verifier(await sign({ aud: "another-client" }), subject, nonce, true),
    ).rejects.toThrow();
    await expect(
      verifier(
        await sign({ exp: Math.floor(Date.now() / 1000) - 30 }),
        subject,
        nonce,
        true,
      ),
    ).rejects.toThrow();
    await expect(
      verifier(await sign({}, otherPair.privateKey), subject, nonce, true),
    ).rejects.toThrow();
  });
});
