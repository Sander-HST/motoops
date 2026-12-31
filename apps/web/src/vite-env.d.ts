/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AUTH_MODE?: "mock" | "oidc";
  readonly VITE_GRAPHQL_ENDPOINT?: string;
  readonly VITE_OIDC_ISSUER?: string;
  readonly VITE_OIDC_CLIENT_ID?: string;
  readonly VITE_OIDC_AUTHORIZATION_ENDPOINT?: string;
  readonly VITE_OIDC_TOKEN_ENDPOINT?: string;
  readonly VITE_OIDC_LOGOUT_ENDPOINT?: string;
  readonly VITE_OIDC_CALLBACK_URL?: string;
  readonly VITE_OIDC_LOGOUT_URL?: string;
  readonly VITE_OIDC_SCOPE?: string;
  readonly VITE_OIDC_CLIENT_SECRET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
