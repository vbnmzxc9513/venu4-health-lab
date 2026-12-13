import type { WorkerEnv } from './env.js';
import type { VaultKvStore } from './kv.js';

interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

interface PendingAuthRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
}

interface AuthCodeRecord extends PendingAuthRequest {
  email: string;
}

interface IssuedTokenRecord {
  email: string;
  clientId: string;
  scope: string;
  issuedAt: string;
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

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      ...extraHeaders,
    },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

export function buildWwwAuthenticateHeader(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

/**
 * Validates either the static API_ACCESS_TOKEN or an OAuth 2.0 DCR issued access token stored in KV.
 */
export async function verifyBearerAuthorization(
  request: Request,
  env: WorkerEnv,
  kv: VaultKvStore
): Promise<{ authorized: boolean; subject?: string }> {
  const auth = request.headers.get('Authorization') ?? '';
  const hasStatic = Boolean(env.API_ACCESS_TOKEN);
  const hasOwnerEmail = Boolean(env.ALLOWED_USER_EMAIL);

  // Open local dev mode only when neither static token nor owner email whitelist is configured
  if (!hasStatic && !hasOwnerEmail) {
    return { authorized: true, subject: 'local-dev' };
  }

  if (!auth.startsWith('Bearer ')) {
    return { authorized: false };
  }
  const token = auth.slice(7).trim();
  if (!token) return { authorized: false };

  if (hasStatic && token === env.API_ACCESS_TOKEN) {
    return { authorized: true, subject: env.ALLOWED_USER_EMAIL || 'owner-static-token' };
  }

  const record = await kv.getJson<IssuedTokenRecord>(`oauth:token:${token}`);
  if (record) {
    if (env.ALLOWED_USER_EMAIL && record.email.toLowerCase() !== env.ALLOWED_USER_EMAIL.toLowerCase()) {
      return { authorized: false };
    }
    return { authorized: true, subject: record.email };
  }

  return { authorized: false };
}

/**
 * Handles OAuth 2.0 Protected Resource Metadata (RFC 9728), Authorization Server Metadata (RFC 8414),
 * Dynamic Client Registration (RFC 7591), PKCE S256 Authorization & Token issuance for ChatGPT / Meta Muse / Gemini.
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
    return json({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ['health:read', 'health:write'],
      bearer_methods_supported: ['header'],
    });
  }

  // 2. RFC 8414 Authorization Server Metadata
  if (request.method === 'GET' && path === '/.well-known/oauth-authorization-server') {
    return json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['health:read', 'health:write'],
    });
  }

  // 3. RFC 7591 Dynamic Client Registration (DCR)
  if (request.method === 'POST' && path === '/oauth/register') {
    const body = (await request.json().catch(() => ({}))) as {
      client_name?: string;
      redirect_uris?: string[];
    };
    const redirectUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u))
      : [];
    if (redirectUris.length === 0) {
      return json({ error: 'invalid_redirect_uri', error_description: 'At least one redirect_uri is required' }, 400);
    }

    const clientId = `venu4_cli_${randomBase64Url(12)}`;
    const client: RegisteredClient = {
      clientId,
      clientName: body.client_name?.slice(0, 80) || 'MCP Client',
      redirectUris,
      createdAt: new Date().toISOString(),
    };
    await kv.putJson(`oauth:client:${clientId}`, client, 365 * 24 * 3600);

    return json(
      {
        client_id: clientId,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201
    );
  }

  // 4. Authorization Endpoint (Redirects to Google Sign-In when configured, or single-user consent form)
  if (path === '/oauth/authorize' && request.method === 'GET') {
    const clientId = url.searchParams.get('client_id') ?? '';
    const redirectUri = url.searchParams.get('redirect_uri') ?? '';
    const state = url.searchParams.get('state') ?? '';
    const codeChallenge = url.searchParams.get('code_challenge') ?? '';
    const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? 'S256') as 'S256';
    const scope = url.searchParams.get('scope') ?? 'health:read health:write';

    if (!clientId || !redirectUri || !codeChallenge || codeChallengeMethod !== 'S256') {
      return json(
        { error: 'invalid_request', error_description: 'client_id, redirect_uri, and PKCE S256 code_challenge are required' },
        400
      );
    }

    const client = await kv.getJson<RegisteredClient>(`oauth:client:${clientId}`);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      return json({ error: 'invalid_client', error_description: 'Unregistered client_id or redirect_uri' }, 400);
    }

    const pendingId = randomBase64Url(16);
    const pending: PendingAuthRequest = {
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scope,
    };
    await kv.putJson(`oauth:pending:${pendingId}`, pending, 600);

    // Preferred path: real Google OAuth 2.0 single-user email verification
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

    // Fallback owner approval page using API_ACCESS_TOKEN when Google login isn't wired yet
    return html(`<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>授權 Venu 4 Health Lab MCP</title>
<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px;max-width:400px;width:100%}
input,button{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;margin-top:10px;font-size:14px}
input{background:#0f172a;border:1px solid #475569;color:#fff}button{background:#2563eb;color:#fff;border:0;font-weight:600;cursor:pointer}</style></head>
<body><div class="card">
<h2>授權 ${client.clientName} 存取 Venu 4 Health Lab</h2>
<p style="font-size:13px;color:#94a3b8">此操作僅開放個人健康讀寫工具（Garmin 原始數據維持唯讀）。請輸入你的 API Access Token 完成授權：</p>
<form method="POST" action="/oauth/approve">
  <input type="hidden" name="pending_id" value="${pendingId}" />
  <input type="password" name="owner_token" placeholder="API_ACCESS_TOKEN" required />
  <button type="submit">核准授權</button>
</form></div></body></html>`);
  }

  // 4b. Fallback Owner Approval Form POST
  if (path === '/oauth/approve' && request.method === 'POST') {
    const form = await request.formData();
    const pendingId = String(form.get('pending_id') ?? '');
    const ownerToken = String(form.get('owner_token') ?? '');

    if (env.API_ACCESS_TOKEN && ownerToken !== env.API_ACCESS_TOKEN) {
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

  // 4c. Google Sign-In OAuth Callback (Single-User Email Whitelist Check)
  if (path === '/oauth/google-callback' && request.method === 'GET') {
    const gCode = url.searchParams.get('code') ?? '';
    const pendingId = url.searchParams.get('state') ?? '';
    const pending = await kv.getJson<PendingAuthRequest>(`oauth:pending:${pendingId}`);
    if (!gCode || !pending) {
      return html('<h3>Google 授權失敗或已逾時</h3>', 400);
    }
    await kv.delete(`oauth:pending:${pendingId}`);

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
    if (!tokenRes.ok) return html('<h3>無法向 Google 驗證登入狀態</h3>', 401);
    const tokJson = (await tokenRes.json()) as { access_token?: string };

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

    const code = randomBase64Url(24);
    await kv.putJson(`oauth:code:${code}`, { ...pending, email: userInfo.email } satisfies AuthCodeRecord, 300);

    const dest = new URL(pending.redirectUri);
    dest.searchParams.set('code', code);
    if (pending.state) dest.searchParams.set('state', pending.state);
    return Response.redirect(dest.toString(), 302);
  }

  // 5. OAuth 2.0 Token Exchange (with mandatory PKCE S256 verification)
  if (path === '/oauth/token' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? '';
    let grantType = '';
    let code = '';
    let clientId = '';
    let redirectUri = '';
    let codeVerifier = '';

    if (contentType.includes('application/x-www-form-urlencoded')) {
      const form = new URLSearchParams(await request.text());
      grantType = form.get('grant_type') ?? '';
      code = form.get('code') ?? '';
      clientId = form.get('client_id') ?? '';
      redirectUri = form.get('redirect_uri') ?? '';
      codeVerifier = form.get('code_verifier') ?? '';
    } else {
      const body = (await request.json().catch(() => ({}))) as Record<string, string>;
      grantType = body.grant_type ?? '';
      code = body.code ?? '';
      clientId = body.client_id ?? '';
      redirectUri = body.redirect_uri ?? '';
      codeVerifier = body.code_verifier ?? '';
    }

    if (grantType !== 'authorization_code' || !code || !codeVerifier) {
      return json({ error: 'invalid_request', error_description: 'grant_type=authorization_code, code, and code_verifier are required' }, 400);
    }

    const codeRec = await kv.getJson<AuthCodeRecord>(`oauth:code:${code}`);
    if (!codeRec) {
      return json({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' }, 400);
    }
    // Single-use code
    await kv.delete(`oauth:code:${code}`);

    if (clientId && codeRec.clientId !== clientId) {
      return json({ error: 'invalid_client' }, 401);
    }
    if (redirectUri && codeRec.redirectUri !== redirectUri) {
      return json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, 400);
    }

    const computedChallenge = await sha256Base64Url(codeVerifier);
    if (computedChallenge !== codeRec.codeChallenge) {
      return json({ error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' }, 400);
    }

    const accessToken = `v4mcp_${randomBase64Url(32)}`;
    const ttlSeconds = 30 * 24 * 3600; // 30 days
    await kv.putJson(
      `oauth:token:${accessToken}`,
      {
        email: codeRec.email,
        clientId: codeRec.clientId,
        scope: codeRec.scope,
        issuedAt: new Date().toISOString(),
      } satisfies IssuedTokenRecord,
      ttlSeconds
    );

    return json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ttlSeconds,
      scope: codeRec.scope,
    });
  }

  return null;
}
