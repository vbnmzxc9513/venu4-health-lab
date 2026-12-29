import type { AgentSource } from '@venu4/shared';
import type { WorkerEnv } from './env.js';
import type { VaultKvStore } from './kv.js';
import { DRIVE_REFRESH_TOKEN_KV_KEY } from './storage/driveSync.js';

interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

interface PendingAuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
  isAppLogin?: boolean;
}

interface PendingConsentRecord extends PendingAuthRequest {
  email: string;
}

interface AuthCodeRecord extends PendingConsentRecord {}

interface IssuedTokenRecord {
  tokenHash: string;
  refreshHash: string;
  email: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  inferredAgent: AgentSource;
  issuedAt: string;
  expiresAt: string;
}

export interface TokenSummary {
  tokenId: string;
  clientId: string;
  clientName: string;
  inferredAgent: AgentSource;
  scopes: string[];
  issuedAt: string;
  expiresAt: string;
}

export interface AuthContext {
  authorized: boolean;
  subject?: string;
  scopes: string[];
  clientId?: string;
  clientName?: string;
  inferredAgent?: AgentSource;
  isStaticOwnerToken?: boolean;
}

const DEFAULT_ALLOWED_REDIRECT_HOSTS = [
  'chatgpt.com',
  'chat.openai.com',
  'platform.openai.com',
  'claude.ai',
  'muse.meta.com',
  'meta.ai',
  'gemini.google.com',
  'aistudio.google.com',
  'oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com',
  'oauth-redirect-test.googleusercontent.com',
  'vertexaisearch.cloud.google.com',
  'oauth.pstmn.io',
  'localhost',
  '127.0.0.1',
];

const STRICT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

function randomBase64Url(bytes = 24): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  let bin = '';
  for (const b of arr) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function inferAgentFromClient(clientName: string, redirectUri?: string): AgentSource {
  const combined = `${clientName} ${redirectUri ?? ''}`.toLowerCase();
  if (combined.includes('muse') || combined.includes('meta.ai') || combined.includes('meta.com')) {
    return 'muse';
  }
  if (combined.includes('gemini') || combined.includes('google') || combined.includes('antigravity')) {
    return 'gemini';
  }
  return 'gpt';
}

export function isAllowedRedirectUri(uri: string, env: WorkerEnv): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (!isLocal && parsed.protocol !== 'https:') return false;
  if (isLocal && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const extraHosts = (env.OAUTH_ALLOWED_REDIRECT_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowed = [...DEFAULT_ALLOWED_REDIRECT_HOSTS, ...extraHosts];
  return allowed.some((h) => host === h || host.endsWith(`.${h}`));
}

export function isAllowedAppReturnUri(uri: string, env: WorkerEnv): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  // Native Android APK custom scheme callback
  if (parsed.protocol === 'venu4coach:' && parsed.hostname.toLowerCase() === 'auth') {
    return true;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') {
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  }
  if (parsed.protocol !== 'https:') return false;
  if (env.CORS_ORIGIN && env.CORS_ORIGIN !== '*') {
    try {
      if (new URL(env.CORS_ORIGIN).hostname.toLowerCase() === host) return true;
    } catch {
      // ignore invalid CORS_ORIGIN
    }
  }
  const extraHosts = (env.OAUTH_ALLOWED_REDIRECT_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const trustedWeb = ['pages.dev', 'workers.dev', 'github.io', ...extraHosts];
  return trustedWeb.some((h) => host === h || host.endsWith(`.${h}`));
}

function json(
  data: unknown,
  env: WorkerEnv,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': env.CORS_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function html(body: string, status = 200, extraFormActionOrigin?: string): Response {
  const csp = extraFormActionOrigin
    ? `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${extraFormActionOrigin}; frame-ancestors 'none'; base-uri 'none'`
    : STRICT_CSP;
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

export function buildWwwAuthenticateHeader(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

function isProductionWithoutKv(env: WorkerEnv, kv: VaultKvStore): boolean {
  return env.ENVIRONMENT === 'production' && !kv.isPersistent;
}

/**
 * Validates either static API_ACCESS_TOKEN or SHA-256 hashed OAuth 2.0 access token stored in KV.
 * Strictly FAIL-CLOSED: denies access if no secrets are configured unless ALLOW_INSECURE_LOCAL_DEV === 'true'.
 */
export async function verifyBearerAuthorization(
  request: Request,
  env: WorkerEnv,
  kv: VaultKvStore
): Promise<AuthContext> {
  const hasStatic = Boolean(env.API_ACCESS_TOKEN);
  const hasOwnerEmail = Boolean(env.ALLOWED_USER_EMAIL);

  if (!hasStatic && !hasOwnerEmail) {
    if (env.ALLOW_INSECURE_LOCAL_DEV === 'true' && env.ENVIRONMENT !== 'production') {
      return {
        authorized: true,
        subject: 'local-dev',
        scopes: ['health:read', 'health:write'],
        isStaticOwnerToken: true,
      };
    }
    return { authorized: false, scopes: [] };
  }

  const auth = request.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) {
    return { authorized: false, scopes: [] };
  }
  const token = auth.slice(7).trim();
  if (!token) return { authorized: false, scopes: [] };

  if (hasStatic && constantTimeEqual(token, env.API_ACCESS_TOKEN!)) {
    return {
      authorized: true,
      subject: env.ALLOWED_USER_EMAIL || 'owner-static-token',
      scopes: ['health:read', 'health:write'],
      isStaticOwnerToken: true,
    };
  }

  const tokenHash = await sha256Base64Url(token);
  const record = await kv.getJson<IssuedTokenRecord>(`oauth:tokhash:${tokenHash}`);
  if (record) {
    if (
      env.ALLOWED_USER_EMAIL &&
      record.email.toLowerCase() !== env.ALLOWED_USER_EMAIL.toLowerCase()
    ) {
      return { authorized: false, scopes: [] };
    }
    return {
      authorized: true,
      subject: record.email,
      scopes: record.scopes,
      clientId: record.clientId,
      clientName: record.clientName,
      inferredAgent: record.inferredAgent,
      isStaticOwnerToken: false,
    };
  }

  return { authorized: false, scopes: [] };
}

async function addToTokenIndex(kv: VaultKvStore, summary: TokenSummary): Promise<void> {
  const list = (await kv.getJson<TokenSummary[]>('oauth:token_index')) ?? [];
  const next = [summary, ...list.filter((t) => t.tokenId !== summary.tokenId)].slice(0, 50);
  await kv.putJson('oauth:token_index', next, 90 * 24 * 3600);
}

async function removeFromTokenIndex(kv: VaultKvStore, tokenId: string): Promise<void> {
  const list = (await kv.getJson<TokenSummary[]>('oauth:token_index')) ?? [];
  const next = list.filter((t) => t.tokenId !== tokenId);
  await kv.putJson('oauth:token_index', next, 90 * 24 * 3600);
}

export async function listIssuedTokens(kv: VaultKvStore): Promise<TokenSummary[]> {
  return (await kv.getJson<TokenSummary[]>('oauth:token_index')) ?? [];
}

export async function revokeTokenById(kv: VaultKvStore, tokenId: string): Promise<boolean> {
  const record = await kv.getJson<IssuedTokenRecord>(`oauth:tokhash:${tokenId}`);
  if (record) {
    await kv.delete(`oauth:tokhash:${record.tokenHash}`);
    await kv.delete(`oauth:refhash:${record.refreshHash}`);
  }
  await removeFromTokenIndex(kv, tokenId);
  return Boolean(record);
}

async function issueTokenPair(
  kv: VaultKvStore,
  params: { email: string; clientId: string; clientName: string; scope: string; redirectUri?: string }
) {
  const accessToken = `v4mcp_${randomBase64Url(32)}`;
  const refreshToken = `v4ref_${randomBase64Url(32)}`;
  const tokenHash = await sha256Base64Url(accessToken);
  const refreshHash = await sha256Base64Url(refreshToken);
  const scopes = params.scope
    .split(/\s+/)
    .filter((s) => s === 'health:read' || s === 'health:write');
  const effectiveScopes = scopes.length > 0 ? scopes : ['health:read', 'health:write'];

  const accessTtl = 7 * 24 * 3600; // 7 days access token
  const refreshTtl = 90 * 24 * 3600; // 90 days rotating refresh token
  const now = new Date();
  const expiresAt = new Date(now.getTime() + accessTtl * 1000).toISOString();
  const inferredAgent = inferAgentFromClient(params.clientName, params.redirectUri);

  const rec: IssuedTokenRecord = {
    tokenHash,
    refreshHash,
    email: params.email,
    clientId: params.clientId,
    clientName: params.clientName,
    scopes: effectiveScopes,
    inferredAgent,
    issuedAt: now.toISOString(),
    expiresAt,
  };

  await Promise.all([
    kv.putJson(`oauth:tokhash:${tokenHash}`, rec, accessTtl),
    kv.putJson(`oauth:refhash:${refreshHash}`, rec, refreshTtl),
    addToTokenIndex(kv, {
      tokenId: tokenHash,
      clientId: params.clientId,
      clientName: params.clientName,
      inferredAgent,
      scopes: effectiveScopes,
      issuedAt: rec.issuedAt,
      expiresAt,
    }),
  ]);

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_in: accessTtl,
    scope: effectiveScopes.join(' '),
  };
}

/**
 * Hardened OAuth 2.0 Server (RFC 9728 / RFC 8414 / RFC 7591 DCR + PKCE S256 + Refresh Rotation + RFC 7009 Revoke).
 */
export async function handleOAuthRequest(
  request: Request,
  env: WorkerEnv,
  kv: VaultKvStore
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const origin = url.origin;

  // 1. RFC 9728 Protected Resource Metadata
  if (
    request.method === 'GET' &&
    (path === '/.well-known/oauth-protected-resource' ||
      path === '/.well-known/oauth-protected-resource/mcp')
  ) {
    return json(
      {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ['health:read', 'health:write'],
        bearer_methods_supported: ['header'],
      },
      env
    );
  }

  // 2. RFC 8414 Authorization Server Metadata (+ OIDC discovery alias for Gemini MCP)
  if (
    request.method === 'GET' &&
    (path === '/.well-known/oauth-authorization-server' ||
      path === '/.well-known/openid-configuration')
  ) {
    return json(
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['health:read', 'health:write'],
      },
      env
    );
  }

  // Guard all stateful OAuth endpoints in production when VAULT_KV is unbound
  const statefulOAuthPaths = [
    '/auth/google/start',
    '/oauth/register',
    '/oauth/authorize',
    '/oauth/approve',
    '/oauth/google-callback',
    '/oauth/consent-confirm',
    '/oauth/token',
    '/oauth/revoke',
  ];
  if (statefulOAuthPaths.includes(path) && isProductionWithoutKv(env, kv)) {
    return json(
      {
        error: 'server_error',
        error_description: 'Production OAuth requires VAULT_KV namespace binding in wrangler.toml',
      },
      env,
      503
    );
  }

  // 2b. First-Party App 1-Tap Google Sign-In (PKCE S256 + Automatic Google Drive backup activation)
  if (request.method === 'GET' && path === '/auth/google/start') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.ALLOWED_USER_EMAIL) {
      return html(
        '<h3>尚未設定 Google OAuth 憑證（GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / ALLOWED_USER_EMAIL）</h3>',
        503
      );
    }
    const redirectUri = url.searchParams.get('redirect_uri') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const codeChallenge = url.searchParams.get('code_challenge') ?? '';
    const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? 'S256') as 'S256';

    if (!redirectUri || !codeChallenge || codeChallengeMethod !== 'S256') {
      return json(
        {
          error: 'invalid_request',
          error_description: 'redirect_uri and PKCE S256 code_challenge are required',
        },
        env,
        400
      );
    }
    if (!isAllowedAppReturnUri(redirectUri, env)) {
      return json(
        { error: 'invalid_redirect_uri', error_description: 'Disallowed app return redirect_uri' },
        env,
        400
      );
    }

    const pendingId = randomBase64Url(16);
    const pending: PendingAuthRequest = {
      clientId: 'venu4_mobile_app',
      clientName: 'Garmin 狐狸教練 App',
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scope: 'health:read health:write',
      isAppLogin: true,
    };
    await kv.putJson(`oauth:pending:${pendingId}`, pending, 600);

    const googleAuth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    googleAuth.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
    googleAuth.searchParams.set('redirect_uri', `${origin}/oauth/google-callback`);
    googleAuth.searchParams.set('response_type', 'code');
    googleAuth.searchParams.set(
      'scope',
      'openid email https://www.googleapis.com/auth/drive.file'
    );
    googleAuth.searchParams.set('access_type', 'offline');
    googleAuth.searchParams.set('include_granted_scopes', 'true');
    googleAuth.searchParams.set('prompt', 'consent select_account');
    googleAuth.searchParams.set('state', pendingId);
    return Response.redirect(googleAuth.toString(), 302);
  }

  // 3. RFC 7591 Dynamic Client Registration (with strict redirect host allowlist)
  if (request.method === 'POST' && path === '/oauth/register') {
    const body = (await request.json().catch(() => ({}))) as {
      client_name?: string;
      redirect_uris?: string[];
    };
    const rawUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === 'string')
      : [];
    if (rawUris.length === 0) {
      return json(
        { error: 'invalid_redirect_uri', error_description: 'At least one redirect_uri is required' },
        env,
        400
      );
    }
    const invalidUri = rawUris.find((u) => !isAllowedRedirectUri(u, env));
    if (invalidUri) {
      return json(
        {
          error: 'invalid_redirect_uri',
          error_description: `Redirect host is not in the single-user OAuth allowlist: ${invalidUri}`,
        },
        env,
        400
      );
    }

    const clientId = `venu4_cli_${randomBase64Url(12)}`;
    const safeName = String(body.client_name ?? 'MCP Client')
      .replace(/[\r\n<>]/g, '')
      .slice(0, 80);
    const client: RegisteredClient = {
      clientId,
      clientName: safeName || 'MCP Client',
      redirectUris: rawUris,
      createdAt: new Date().toISOString(),
    };
    await kv.putJson(`oauth:client:${clientId}`, client, 365 * 24 * 3600);

    return json(
      {
        client_id: clientId,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      env,
      201
    );
  }

  // 4. Authorization Endpoint
  if (path === '/oauth/authorize' && request.method === 'GET') {
    const clientId = url.searchParams.get('client_id') ?? '';
    const redirectUri = url.searchParams.get('redirect_uri') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const codeChallenge = url.searchParams.get('code_challenge') ?? '';
    const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? 'S256') as 'S256';
    const scope = url.searchParams.get('scope') ?? 'health:read health:write';

    if (!clientId || !redirectUri || !codeChallenge || codeChallengeMethod !== 'S256') {
      return json(
        {
          error: 'invalid_request',
          error_description: 'client_id, redirect_uri, and PKCE S256 code_challenge are required',
        },
        env,
        400
      );
    }

    const client = await kv.getJson<RegisteredClient>(`oauth:client:${clientId}`);
    if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri, env)) {
      return json({ error: 'invalid_client', error_description: 'Unregistered or disallowed redirect_uri' }, env, 400);
    }

    const pendingId = randomBase64Url(16);
    const pending: PendingAuthRequest = {
      clientId,
      clientName: client.clientName,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scope,
    };
    await kv.putJson(`oauth:pending:${pendingId}`, pending, 600);

    // Preferred path: real Google OAuth 2.0 single-user email verification -> explicit consent screen
    if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ALLOWED_USER_EMAIL) {
      const googleAuth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      googleAuth.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
      googleAuth.searchParams.set('redirect_uri', `${origin}/oauth/google-callback`);
      googleAuth.searchParams.set('response_type', 'code');
      googleAuth.searchParams.set('scope', 'openid email');
      googleAuth.searchParams.set('state', pendingId);
      googleAuth.searchParams.set('prompt', 'select_account');
      return Response.redirect(googleAuth.toString(), 302);
    }

    // Fail-closed: fallback owner form requires API_ACCESS_TOKEN to be configured
    if (!env.API_ACCESS_TOKEN) {
      return html('<h3>伺服器尚未設定 API_ACCESS_TOKEN 或 Google 單人白名單，已拒絕授權</h3>', 503);
    }

    const redirectParsed = new URL(redirectUri);
    const redirectHost = redirectParsed.host;
    return html(
      `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>授權 Garmin 狐狸教練 MCP</title>
<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px;max-width:420px;width:100%}
.meta{background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px;font-size:12px;color:#cbd5e1;margin:12px 0}
input,button{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;margin-top:10px;font-size:14px}
input{background:#0f172a;border:1px solid #475569;color:#fff}button{background:#2563eb;color:#fff;border:0;font-weight:600;cursor:pointer}</style></head>
<body><div class="card">
<h2>授權 ${escapeHtml(client.clientName)} 存取 Garmin 狐狸教練</h2>
<div class="meta">
  <div><strong>目標回傳網域：</strong>${escapeHtml(redirectHost)}</div>
  <div><strong>要求權限：</strong>${escapeHtml(scope)}</div>
</div>
<p style="font-size:13px;color:#94a3b8">此操作僅開放個人健康讀寫工具（Garmin 原始生理數據維持唯讀、零刪除工具）。請輸入 API Access Token 核准：</p>
<form method="POST" action="/oauth/approve">
  <input type="hidden" name="pending_id" value="${escapeHtml(pendingId)}" />
  <input type="password" name="owner_token" placeholder="API_ACCESS_TOKEN" required />
  <button type="submit">核准授權</button>
</form></div></body></html>`,
      200,
      redirectParsed.origin
    );
  }

  // 4b. Fallback Owner Approval Form POST (ALWAYS requires API_ACCESS_TOKEN)
  if (path === '/oauth/approve' && request.method === 'POST') {
    if (!env.API_ACCESS_TOKEN) {
      return html('<h3>伺服器未設定 API_ACCESS_TOKEN，已拒絕存取</h3>', 503);
    }
    const form = await request.formData();
    const pendingId = String(form.get('pending_id') ?? '');
    const ownerToken = String(form.get('owner_token') ?? '');

    if (!constantTimeEqual(ownerToken, env.API_ACCESS_TOKEN)) {
      return html('<h3>授權失敗：API Access Token 不正確</h3>', 403);
    }

    const pending = await kv.getJson<PendingAuthRequest>(`oauth:pending:${pendingId}`);
    if (!pending) return html('<h3>授權請求已過期，請重新從 Agent 觸發連線</h3>', 400);
    await kv.delete(`oauth:pending:${pendingId}`);

    const code = randomBase64Url(24);
    const codeRecord: AuthCodeRecord = {
      ...pending,
      email: env.ALLOWED_USER_EMAIL || 'owner@local',
    };
    await kv.putJson(`oauth:code:${code}`, codeRecord, 300);

    const dest = new URL(pending.redirectUri);
    dest.searchParams.set('code', code);
    if (pending.state) dest.searchParams.set('state', pending.state);
    return Response.redirect(dest.toString(), 302);
  }

  // 4c. Google Sign-In Callback -> Single-User Whitelist Check -> Explicit Consent Screen (prevents consent phishing!)
  if (path === '/oauth/google-callback' && request.method === 'GET') {
    const gError = url.searchParams.get('error');
    if (gError) {
      const gDesc = url.searchParams.get('error_description') ?? '';
      return html(
        `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google 授權未完成</title></head><body style="font-family:system-ui,sans-serif;padding:24px"><h3>Google 授權取消或失敗：${escapeHtml(gError)}</h3><p>${escapeHtml(gDesc)}</p><p>請回到原應用程式重新發起連線。</p></body></html>`,
        400
      );
    }

    const gCode = url.searchParams.get('code') ?? '';
    const pendingId = url.searchParams.get('state') ?? '';
    const pending = pendingId
      ? await kv.getJson<PendingAuthRequest>(`oauth:pending:${pendingId}`)
      : null;
    if (!gCode || !pending) {
      const reason = !gCode
        ? '未收到 Google 授權碼'
        : '此授權連結已被使用或已逾時（請勿重新整理此頁，直接回到原 App 重新點連線）';
      return html(
        `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>授權逾時</title></head><body style="font-family:system-ui,sans-serif;padding:24px"><h3>Google 授權失敗或已逾時</h3><p style="color:#475569;font-size:14px">${escapeHtml(reason)}</p></body></html>`,
        400
      );
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: gCode,
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: `${origin}/oauth/google-callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) return html('<h3>無法向 Google 驗證登入狀態，請重新發起連線</h3>', 401);
    const tokJson = (await tokenRes.json()) as { access_token?: string; refresh_token?: string };

    const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokJson.access_token}` },
    });
    const userInfo = (await userRes.json()) as { email?: string; email_verified?: boolean };

    if (
      !userInfo.email ||
      !userInfo.email_verified ||
      userInfo.email.toLowerCase() !== (env.ALLOWED_USER_EMAIL ?? '').toLowerCase()
    ) {
      return html('<h3>拒絕存取：此帳號不在單人白名單（ALLOWED_USER_EMAIL）內</h3>', 403);
    }

    await kv.delete(`oauth:pending:${pendingId}`);

    // Automatically activate Google Drive backup whenever Google grants a refresh_token
    if (tokJson.refresh_token) {
      await kv.putJson(
        DRIVE_REFRESH_TOKEN_KV_KEY,
        { token: tokJson.refresh_token, updatedAt: new Date().toISOString() },
        365 * 24 * 3600
      );
      await kv.delete('google:drive_access_token');
    }

    // First-party App 1-tap Google Sign-In -> issue single-use PKCE auth code and return directly to App
    if (pending.isAppLogin) {
      const code = randomBase64Url(24);
      const codeRecord: AuthCodeRecord = {
        ...pending,
        email: userInfo.email,
      };
      await kv.putJson(`oauth:code:${code}`, codeRecord, 180);

      const dest = new URL(pending.redirectUri);
      dest.searchParams.set('code', code);
      if (pending.state) dest.searchParams.set('state', pending.state);
      dest.searchParams.set('drive_linked', tokJson.refresh_token || env.GOOGLE_REFRESH_TOKEN ? '1' : '0');
      const destStr = dest.toString();

      if (dest.protocol === 'venu4coach:') {
        const escapedUrl = escapeHtml(destStr);
        return html(`<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${escapedUrl}">
<title>登入成功 — Garmin 狐狸教練</title>
<style>body{font-family:system-ui,sans-serif;background:#eef6ff;color:#1e293b;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
.card{background:#fff;border:2.5px solid #0f172a;border-bottom:6px solid #0f172a;border-radius:24px;padding:28px;max-width:380px;width:100%;text-align:center}
.btn{display:block;width:100%;box-sizing:border-box;padding:14px 16px;border-radius:16px;background:#2563eb;color:#fff;font-weight:800;font-size:15px;text-decoration:none;border:2px solid #0f172a;border-bottom:4px solid #0f172a;margin-top:18px}
.sub{font-size:13px;color:#64748b;margin-top:8px;line-height:1.5}</style></head>
<body><div class="card">
<div style="font-size:40px">🦊✓</div>
<h2 style="margin:8px 0 4px">Google 帳號驗證成功！</h2>
<div class="sub">${escapeHtml(userInfo.email)}<br>正自動跳回 Garmin 狐狸教練 App...</div>
<a class="btn" href="${escapedUrl}">立即返回 Garmin 狐狸教練 →</a>
</div></body></html>`);
      }

      return Response.redirect(destStr, 302);
    }

    const consentId = randomBase64Url(20);
    await kv.putJson(
      `oauth:consent:${consentId}`,
      { ...pending, email: userInfo.email } satisfies PendingConsentRecord,
      300
    );

    const redirectParsed = new URL(pending.redirectUri);
    const redirectHost = redirectParsed.host;
    return html(`<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>確認授權 — Garmin 狐狸教練</title>
<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px;max-width:420px;width:100%}
.meta{background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px;font-size:12px;color:#cbd5e1;margin:12px 0;line-height:1.6}
button{width:100%;padding:12px;border-radius:10px;border:0;font-weight:700;cursor:pointer;margin-top:8px;font-size:15px}
.allow{background:#2563eb;color:#fff}.deny{background:#334155;color:#cbd5e1}</style></head>
<body><div class="card">
<h2>確認授權存取你的健康資料</h2>
<div class="meta">
  <div><strong>登入帳號：</strong>${escapeHtml(userInfo.email)}</div>
  <div><strong>請求應用：</strong>${escapeHtml(pending.clientName)}</div>
  <div><strong>回傳網域：</strong>${escapeHtml(redirectHost)}</div>
  <div><strong>授權範圍：</strong>${escapeHtml(pending.scope)}</div>
</div>
<form method="POST" action="/oauth/consent-confirm">
  <input type="hidden" name="consent_id" value="${escapeHtml(consentId)}" />
  <button type="submit" name="decision" value="allow" class="allow">確認核准授權</button>
  <button type="submit" name="decision" value="deny" class="deny">拒絕</button>
</form></div></body></html>`);
  }

  // 4d. Explicit Consent Confirmation POST
  // Returns a 200 OK HTML meta-refresh redirect instead of a raw 302 so Chromium's
  // `form-action 'self'` CSP never blocks cross-origin OAuth redirect chains (e.g. Gemini MCP).
  if (path === '/oauth/consent-confirm' && request.method === 'POST') {
    const form = await request.formData();
    const consentId = String(form.get('consent_id') ?? '');
    const decision = String(form.get('decision') ?? '');
    const consent = await kv.getJson<PendingConsentRecord>(`oauth:consent:${consentId}`);
    if (!consent) return html('<h3>授權確認已過期，請重新發起連線</h3>', 400);
    await kv.delete(`oauth:consent:${consentId}`);

    const dest = new URL(consent.redirectUri);
    if (consent.state) dest.searchParams.set('state', consent.state);
    const approved = decision === 'allow';
    if (!approved) {
      dest.searchParams.set('error', 'access_denied');
    } else {
      const code = randomBase64Url(24);
      await kv.putJson(`oauth:code:${code}`, consent satisfies AuthCodeRecord, 300);
      dest.searchParams.set('code', code);
    }

    const escapedDest = escapeHtml(dest.toString());
    const heading = approved ? '授權已核准！' : '已拒絕授權';
    const subtext = approved
      ? `正在自動返回 ${escapeHtml(consent.clientName)} 完成連線...`
      : `正在返回 ${escapeHtml(consent.clientName)}...`;
    return html(`<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${escapedDest}">
<title>${heading} — Garmin 狐狸教練</title>
<style>body{font-family:system-ui,sans-serif;background:#eef6ff;color:#1e293b;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
.card{background:#fff;border:2.5px solid #0f172a;border-bottom:6px solid #0f172a;border-radius:24px;padding:28px;max-width:380px;width:100%;text-align:center}
.btn{display:block;width:100%;box-sizing:border-box;padding:14px 16px;border-radius:16px;background:#2563eb;color:#fff;font-weight:800;font-size:15px;text-decoration:none;border:2px solid #0f172a;border-bottom:4px solid #0f172a;margin-top:18px}
.sub{font-size:13px;color:#64748b;margin-top:8px;line-height:1.5}</style></head>
<body><div class="card">
<div style="font-size:40px">${approved ? '🦊✓' : '🦊'}</div>
<h2 style="margin:8px 0 4px">${heading}</h2>
<div class="sub">${subtext}</div>
<a class="btn" href="${escapedDest}">立即返回完成連線 →</a>
</div></body></html>`);
  }

  // 5. OAuth 2.0 Token Exchange (authorization_code with PKCE S256 + refresh_token rotation)
  if (path === '/oauth/token' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? '';
    let params: Record<string, string> = {};
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const form = new URLSearchParams(await request.text());
      for (const [k, v] of form.entries()) params[k] = v;
    } else {
      params = (await request.json().catch(() => ({}))) as Record<string, string>;
    }

    const grantType = params.grant_type ?? '';

    if (grantType === 'refresh_token') {
      const refreshToken = params.refresh_token ?? '';
      if (!refreshToken) {
        return json({ error: 'invalid_request', error_description: 'refresh_token is required' }, env, 400);
      }
      const refHash = await sha256Base64Url(refreshToken);
      const existing = await kv.getJson<IssuedTokenRecord>(`oauth:refhash:${refHash}`);
      if (!existing) {
        return json({ error: 'invalid_grant', error_description: 'Invalid or revoked refresh_token' }, env, 400);
      }
      // Rotate both access and refresh tokens
      await Promise.all([
        kv.delete(`oauth:tokhash:${existing.tokenHash}`),
        kv.delete(`oauth:refhash:${existing.refreshHash}`),
        removeFromTokenIndex(kv, existing.tokenHash),
      ]);
      const pair = await issueTokenPair(kv, {
        email: existing.email,
        clientId: existing.clientId,
        clientName: existing.clientName,
        scope: existing.scopes.join(' '),
      });
      return json({ ...pair, user_email: existing.email }, env);
    }

    if (grantType === 'authorization_code') {
      const code = params.code ?? '';
      const clientId = params.client_id ?? '';
      const redirectUri = params.redirect_uri ?? '';
      const codeVerifier = params.code_verifier ?? '';
      if (!code || !codeVerifier) {
        return json(
          { error: 'invalid_request', error_description: 'code and code_verifier are required' },
          env,
          400
        );
      }

      const codeRec = await kv.getJson<AuthCodeRecord>(`oauth:code:${code}`);
      if (!codeRec) {
        return json({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' }, env, 400);
      }
      await kv.delete(`oauth:code:${code}`);

      if (clientId && codeRec.clientId !== clientId) {
        return json({ error: 'invalid_client' }, env, 401);
      }
      if (redirectUri && codeRec.redirectUri !== redirectUri) {
        return json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, env, 400);
      }

      const computedChallenge = await sha256Base64Url(codeVerifier);
      if (computedChallenge !== codeRec.codeChallenge) {
        return json({ error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' }, env, 400);
      }

      const pair = await issueTokenPair(kv, {
        email: codeRec.email,
        clientId: codeRec.clientId,
        clientName: codeRec.clientName,
        scope: codeRec.scope,
        redirectUri: codeRec.redirectUri,
      });
      return json({ ...pair, user_email: codeRec.email }, env);
    }

    return json({ error: 'unsupported_grant_type' }, env, 400);
  }

  // 6. RFC 7009 Token Revocation
  if (path === '/oauth/revoke' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? '';
    let token = '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const form = new URLSearchParams(await request.text());
      token = form.get('token') ?? '';
    } else {
      const body = (await request.json().catch(() => ({}))) as { token?: string };
      token = body.token ?? '';
    }
    if (token) {
      const hash = await sha256Base64Url(token);
      const asAccess = await kv.getJson<IssuedTokenRecord>(`oauth:tokhash:${hash}`);
      const asRefresh = await kv.getJson<IssuedTokenRecord>(`oauth:refhash:${hash}`);
      const target = asAccess ?? asRefresh;
      if (target) {
        await Promise.all([
          kv.delete(`oauth:tokhash:${target.tokenHash}`),
          kv.delete(`oauth:refhash:${target.refreshHash}`),
          removeFromTokenIndex(kv, target.tokenHash),
        ]);
      }
    }
    return json({ revoked: true }, env, 200);
  }

  return null;
}
