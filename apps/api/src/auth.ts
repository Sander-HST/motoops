import { randomUUID } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import { JwtVerifier } from "aws-jwt-verify";
import type { JwksCache } from "aws-jwt-verify/jwk";
import { sql } from "drizzle-orm";
import type { DatabaseAdapter } from "./db/adapter.js";
import type { Principal } from "./db/store.js";

export type CognitoConfig = {
  issuer: string;
  clientId: string;
  requiredScope: string;
};

export function isLocalMock(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV === "development" &&
    env.AUTH_MODE === "mock" &&
    env.DB_MODE !== "data-api" &&
    !env.AWS_LAMBDA_FUNCTION_NAME &&
    !env.AWS_LAMBDA_RUNTIME_API &&
    !env.AWS_EXECUTION_ENV?.startsWith("AWS_Lambda")
  );
}

export function validateAuthConfig(
  env: NodeJS.ProcessEnv,
): CognitoConfig | null {
  const lambda = Boolean(
    env.AWS_LAMBDA_FUNCTION_NAME ||
    env.AWS_LAMBDA_RUNTIME_API ||
    env.AWS_EXECUTION_ENV?.startsWith("AWS_Lambda"),
  );
  if (env.AUTH_MODE === "mock") {
    if (!isLocalMock(env)) throw new Error("Mock authentication is local only");
    return null;
  }
  if (!env.AUTH_MODE && env.NODE_ENV !== "production" && !lambda) return null;
  if (env.AUTH_MODE !== "cognito") throw new Error("Invalid AUTH_MODE");
  if ((env.NODE_ENV === "production" || lambda) && env.DB_MODE !== "data-api") {
    throw new Error("Production authentication requires DB_MODE=data-api");
  }
  const issuer = env.COGNITO_ISSUER ?? "";
  const clientId = env.COGNITO_CLIENT_ID ?? "";
  const requiredScope = env.COGNITO_REQUIRED_SCOPE ?? "";
  const match =
    /^https:\/\/cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([a-z0-9-]+)_[A-Za-z0-9]+$/.exec(
      issuer,
    );
  if (
    !match ||
    match[1] !== match[2] ||
    !/^[A-Za-z0-9]{1,128}$/.test(clientId) ||
    requiredScope !== "torquetend/access"
  ) {
    throw new Error("Invalid Cognito authentication configuration");
  }
  return { issuer, clientId, requiredScope };
}

export function createCognitoAuthenticator(
  config: CognitoConfig,
  database: DatabaseAdapter,
  jwksCache?: JwksCache,
) {
  const verifier = JwtVerifier.create(
    {
      issuer: config.issuer,
      jwksUri: `${config.issuer}/.well-known/jwks.json`,
      audience: null,
      scope: config.requiredScope,
      customJwtCheck: ({ header, payload }) => {
        if (
          header.alg !== "RS256" ||
          payload.token_use !== "access" ||
          payload.client_id !== config.clientId ||
          typeof payload.exp !== "number" ||
          !Number.isFinite(payload.exp) ||
          payload.exp <= Date.now() / 1000 ||
          typeof payload.sub !== "string" ||
          !payload.sub.trim() ||
          payload.sub.length > 1024
        ) {
          throw new Error("Invalid access token");
        }
      },
    },
    jwksCache ? { jwksCache } : undefined,
  );
  return async (authorization: unknown): Promise<Principal> => {
    if (
      typeof authorization !== "string" ||
      authorization.slice(0, 7).toLowerCase() !== ["bearer", " "].join("") ||
      !/^[A-Za-z0-9._-]+$/.test(authorization.slice(7)) ||
      authorization.length > 16384
    ) {
      throw new UnauthorizedException();
    }
    let subject: string;
    try {
      const payload = await verifier.verify(authorization.slice(7));
      subject = payload.sub!;
    } catch {
      throw new UnauthorizedException();
    }
    return provisionCognitoPrincipal(database, config.issuer, subject);
  };
}

export async function provisionCognitoPrincipal(
  database: DatabaseAdapter,
  issuer: string,
  subject: string,
): Promise<Principal> {
  const found = await (database.executeRead ?? database.execute).call(
    database,
    sql`
    select user_id from cognito_identities
    where issuer = ${issuer} and subject = ${subject}
    `,
  );
  if (typeof found.rows[0]?.user_id === "string") {
    return { userId: found.rows[0].user_id };
  }
  return database.transaction(async (tx) => {
    const id = randomUUID();
    await tx.execute(
      sql`insert into users (id, subject) values (${id}::uuid, ${`cognito:${id}`})`,
    );
    const inserted = await tx.execute(sql`
      insert into cognito_identities (issuer, subject, user_id)
      values (${issuer}, ${subject}, ${id}::uuid)
      on conflict (issuer, subject) do nothing returning user_id
    `);
    if (inserted.rows.length) return { userId: id };
    await tx.execute(sql`delete from users where id = ${id}::uuid`);
    const existing = await tx.execute(sql`
      select user_id from cognito_identities
      where issuer = ${issuer} and subject = ${subject}
    `);
    if (typeof existing.rows[0]?.user_id !== "string") {
      throw new Error("Identity provisioning failed");
    }
    return { userId: existing.rows[0].user_id };
  });
}
