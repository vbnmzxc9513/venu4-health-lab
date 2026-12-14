export interface WorkerEnv {
  GARMIN_PERSONAL_API_KEY?: string;
  GARMIN_BASE_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  DRIVE_ROOT_FOLDER_NAME?: string;
  ALLOWED_USER_EMAIL?: string;
  API_ACCESS_TOKEN?: string;
  CORS_ORIGIN?: string;
  /** Optional comma-separated extra allowed OAuth DCR redirect hosts */
  OAUTH_ALLOWED_REDIRECT_HOSTS?: string;
  /** Explicit opt-in ONLY for local dev without secrets; production is strictly fail-closed */
  ALLOW_INSECURE_LOCAL_DEV?: string;
  ENVIRONMENT?: string;
  /** Cloudflare KV namespace binding for token caching & OAuth 2.0 DCR/refresh/revocation state */
  VAULT_KV?: KVNamespace;
  /** Single-writer SQLite Durable Object coordinating state & Google Drive sync */
  VAULT_COORDINATOR?: DurableObjectNamespace;
}
