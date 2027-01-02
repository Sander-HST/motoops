import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTPayload,
} from "jose";

export type IdTokenVerifier = (
  token: string,
  subject: string,
  expectedNonce?: string,
  requireNonce?: boolean,
) => Promise<void>;

const jwksByIssuer = new Map<string, JWTVerifyGetKey>();

export function createIdTokenVerifier(
  issuer: string,
  clientId: string,
  keySet?: JWTVerifyGetKey,
): IdTokenVerifier {
  const jwksUri = new URL(
    ".well-known/jwks.json",
    `${issuer.replace(/\/$/, "")}/`,
  );
  let trustedKeys: JWTVerifyGetKey | undefined = keySet;
  if (!trustedKeys) {
    trustedKeys = jwksByIssuer.get(issuer);
    if (!trustedKeys) {
      trustedKeys = createRemoteJWKSet(jwksUri);
      jwksByIssuer.set(issuer, trustedKeys);
    }
  }

  return async (token, subject, expectedNonce, requireNonce = false) => {
    const { payload } = await jwtVerify(token, trustedKeys!, {
      issuer,
      audience: clientId,
      subject,
      algorithms: ["RS256"],
      clockTolerance: 5,
      maxTokenAge: "24 hours",
      requiredClaims: ["sub", "iat", "exp"],
    });
    const nonce = (payload as JWTPayload & { nonce?: unknown }).nonce;
    if (
      (requireNonce && !expectedNonce) ||
      (expectedNonce && nonce !== expectedNonce) ||
      (requireNonce && nonce !== expectedNonce)
    ) {
      throw new Error("ID token nonce validation failed.");
    }
  };
}
