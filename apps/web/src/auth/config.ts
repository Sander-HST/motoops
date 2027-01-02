export type PublicAuthEnvironment = {
  VITE_AUTH_MODE?: string;
  VITE_OIDC_ISSUER?: string;
  VITE_OIDC_CLIENT_ID?: string;
  VITE_OIDC_AUTHORIZATION_ENDPOINT?: string;
  VITE_OIDC_TOKEN_ENDPOINT?: string;
  VITE_OIDC_LOGOUT_ENDPOINT?: string;
  VITE_OIDC_CALLBACK_URL?: string;
  VITE_OIDC_LOGOUT_URL?: string;
  VITE_OIDC_SCOPE?: string;
  VITE_OIDC_CLIENT_SECRET?: string;
};

export type PublicOidcConfig = {
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  logoutEndpoint: string;
  callbackUrl: string;
  logoutUrl: string;
  scope: string;
};

export class InvalidAuthConfigurationError extends Error {
  constructor() {
    super("Production sign-in configuration is missing or invalid.");
    this.name = "InvalidAuthConfigurationError";
  }
}

function secureEndpoint(value: string | undefined): URL {
  if (!value) throw new InvalidAuthConfigurationError();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidAuthConfigurationError();
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new InvalidAuthConfigurationError();
  }
  return url;
}

function sameOriginAppUrl(value: string | undefined, appOrigin: string): URL {
  if (!value) throw new InvalidAuthConfigurationError();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidAuthConfigurationError();
  }
  if (
    url.origin !== appOrigin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname === "/"
  ) {
    throw new InvalidAuthConfigurationError();
  }
  return url;
}

export function readPublicOidcConfig(
  env: PublicAuthEnvironment,
  appOrigin: string = window.location.origin,
): PublicOidcConfig {
  if (env.VITE_OIDC_CLIENT_SECRET) {
    throw new InvalidAuthConfigurationError();
  }

  const issuer = secureEndpoint(env.VITE_OIDC_ISSUER);
  const authorizationEndpoint = secureEndpoint(
    env.VITE_OIDC_AUTHORIZATION_ENDPOINT,
  );
  const tokenEndpoint = secureEndpoint(env.VITE_OIDC_TOKEN_ENDPOINT);
  const logoutEndpoint = secureEndpoint(env.VITE_OIDC_LOGOUT_ENDPOINT);
  const callbackUrl = sameOriginAppUrl(env.VITE_OIDC_CALLBACK_URL, appOrigin);
  const logoutUrl = sameOriginAppUrl(env.VITE_OIDC_LOGOUT_URL, appOrigin);
  const appUrl = new URL(appOrigin);
  const clientId = env.VITE_OIDC_CLIENT_ID?.trim();
  const scope = env.VITE_OIDC_SCOPE?.trim() || "openid torquetend/access";
  const scopes = new Set(scope.split(/\s+/));

  if (
    !clientId ||
    clientId.length > 256 ||
    authorizationEndpoint.origin !== tokenEndpoint.origin ||
    authorizationEndpoint.origin !== logoutEndpoint.origin ||
    (appUrl.protocol !== "https:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(appUrl.hostname)) ||
    !scopes.has("openid") ||
    !scopes.has("torquetend/access")
  ) {
    throw new InvalidAuthConfigurationError();
  }

  return {
    issuer: issuer.href.replace(/\/$/, ""),
    clientId,
    authorizationEndpoint: authorizationEndpoint.href,
    tokenEndpoint: tokenEndpoint.href,
    logoutEndpoint: logoutEndpoint.href,
    callbackUrl: callbackUrl.href,
    logoutUrl: logoutUrl.href,
    scope,
  };
}

export function safeReturnTo(value: unknown, appOrigin: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  ) {
    return "/";
  }
  try {
    const url = new URL(value, appOrigin);
    if (
      url.origin !== appOrigin ||
      url.pathname === "/auth/callback" ||
      url.pathname === "/login"
    ) {
      return "/";
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
