export interface WorkerEnv {
  GARMIN_BASE_URL?: string;
  GARMIN_PERSONAL_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  DRIVE_ROOT_FOLDER_NAME?: string;
  ALLOWED_USER_EMAIL?: string;
  API_ACCESS_TOKEN?: string;
  CORS_ORIGIN?: string;
  /** Optional Cloudflare KV namespace for token caching & OAuth 2.0 DCR state */
  VAULT_KV?: KVNamespace;
}
