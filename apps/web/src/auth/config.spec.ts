import { describe, expect, it } from "vitest";
import {
  InvalidAuthConfigurationError,
  readPublicOidcConfig,
  safeReturnTo,
  type PublicAuthEnvironment,
} from "./config";

const validEnvironment: PublicAuthEnvironment = {
  VITE_AUTH_MODE: "oidc",
  VITE_OIDC_ISSUER: "https://issuer.example.test/pool",
  VITE_OIDC_CLIENT_ID: "public-client-id",
  VITE_OIDC_AUTHORIZATION_ENDPOINT:
    "https://login.example.test/oauth2/authorize",
  VITE_OIDC_TOKEN_ENDPOINT: "https://login.example.test/oauth2/token",
  VITE_OIDC_LOGOUT_ENDPOINT: "https://login.example.test/logout",
  VITE_OIDC_CALLBACK_URL: "https://app.example.test/auth/callback",
  VITE_OIDC_LOGOUT_URL: "https://app.example.test/login",
  VITE_OIDC_SCOPE: "openid torquetend/access",
};

describe("public OIDC configuration", () => {
  it("accepts only explicit public Cognito settings and required scopes", () => {
    expect(
      readPublicOidcConfig(validEnvironment, "https://app.example.test"),
    ).toMatchObject({
      issuer: "https://issuer.example.test/pool",
      clientId: "public-client-id",
      scope: "openid torquetend/access",
      callbackUrl: "https://app.example.test/auth/callback",
      logoutUrl: "https://app.example.test/login",
    });
  });

  it.each([
    ["missing client id", { VITE_OIDC_CLIENT_ID: undefined }],
    ["HTTP issuer", { VITE_OIDC_ISSUER: "http://issuer.example.test/pool" }],
    [
      "cross-origin callback",
      {
        VITE_OIDC_CALLBACK_URL: "https://evil.example.test/auth/callback",
      },
    ],
    ["missing API scope", { VITE_OIDC_SCOPE: "openid profile" }],
    ["client secret", { VITE_OIDC_CLIENT_SECRET: "not-public" }],
  ])("rejects %s", (_label, override) => {
    expect(() =>
      readPublicOidcConfig(
        { ...validEnvironment, ...override },
        "https://app.example.test",
      ),
    ).toThrow(InvalidAuthConfigurationError);
  });

  it("allows local HTTP callbacks only on localhost and requires HTTPS elsewhere", () => {
    expect(() =>
      readPublicOidcConfig(
        {
          ...validEnvironment,
          VITE_OIDC_CALLBACK_URL: "http://192.0.2.10/auth/callback",
          VITE_OIDC_LOGOUT_URL: "http://192.0.2.10/login",
        },
        "http://192.0.2.10",
      ),
    ).toThrow(InvalidAuthConfigurationError);
  });
});

describe("same-origin return navigation", () => {
  it("retains safe local paths and rejects external, protocol-relative and backslash paths", () => {
    const origin = "https://app.example.test";
    expect(safeReturnTo("/garage?filter=active#top", origin)).toBe(
      "/garage?filter=active#top",
    );
    for (const unsafe of [
      "//evil.example.test/path",
      "/\\evil.example.test",
      "https://evil.example.test",
      "/auth/callback",
      "/login",
    ]) {
      expect(safeReturnTo(unsafe, origin)).toBe("/");
    }
  });
});
