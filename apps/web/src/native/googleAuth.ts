import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  flushDriveSyncQueue,
  getDefaultCloudBaseUrl,
  getServerConfig,
  saveServerConfig,
} from '../api';

interface AuthBridgePlugin {
  openExternalUrl(options: { url: string }): Promise<{ opened: boolean }>;
  consumePendingAuthUrl(): Promise<{ url?: string }>;
  addListener(
    eventName: 'authCallback',
    listenerFunc: (event: { url: string }) => void
  ): Promise<PluginListenerHandle>;
}

const AuthBridge = registerPlugin<AuthBridgePlugin>('AuthBridge');

const LS_PENDING_AUTH = 'venu4_pending_google_auth_v1';

interface PendingGoogleAuth {
  baseUrl: string;
  codeVerifier: string;
  state: string;
  redirectUri: string;
  createdAt: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBase64Url(numBytes = 32): string {
  const arr = new Uint8Array(numBytes);
  crypto.getRandomValues(arr);
  return toBase64Url(arr);
}

async function computeS256Challenge(verifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return toBase64Url(new Uint8Array(digest));
}

export function resolveGoogleAuthBaseUrl(overrideUrl?: string): string {
  return (overrideUrl || getServerConfig().baseUrl || getDefaultCloudBaseUrl())
    .trim()
    .replace(/\/$/, '');
}

/**
 * Starts the 1-tap Google Sign-In flow (PKCE S256 + Google Drive drive.file scope).
 * Opens Chrome/Samsung Browser on Android (returning via venu4coach://auth), or redirects in Web PWA.
 */
export async function startGoogleSignIn(overrideBaseUrl?: string): Promise<void> {
  const baseUrl = resolveGoogleAuthBaseUrl(overrideBaseUrl);
  if (!baseUrl) {
    throw new Error('請先填入你的 Cloudflare Worker 網址');
  }

  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await computeS256Challenge(codeVerifier);
  const state = randomBase64Url(16);
  const isNative = Capacitor.isNativePlatform();
  const redirectUri = isNative
    ? 'venu4coach://auth'
    : `${window.location.origin}${window.location.pathname}`;

  const pending: PendingGoogleAuth = {
    baseUrl,
    codeVerifier,
    state,
    redirectUri,
    createdAt: Date.now(),
  };
  localStorage.setItem(LS_PENDING_AUTH, JSON.stringify(pending));

  const authUrl = new URL(`${baseUrl}/auth/google/start`);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  if (isNative) {
    await AuthBridge.openExternalUrl({ url: authUrl.toString() });
  } else {
    window.location.assign(authUrl.toString());
  }
}

export interface GoogleSignInResult {
  handled: boolean;
  email?: string;
  driveLinked?: boolean;
  error?: string;
}

/**
 * Completes PKCE token exchange from a deep-link or web callback URL (`?code=...&state=...`).
 */
export async function completeGoogleSignInFromUrl(callbackUrl: string): Promise<GoogleSignInResult> {
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return { handled: false };
  }

  const error = parsed.searchParams.get('error');
  const code = parsed.searchParams.get('code');
  const state = parsed.searchParams.get('state');
  const driveLinked = parsed.searchParams.get('drive_linked') === '1';

  if (error) {
    localStorage.removeItem(LS_PENDING_AUTH);
    return { handled: true, error: `Google 登入取消或失敗：${error}` };
  }
  if (!code || !state) {
    return { handled: false };
  }

  const rawPending = localStorage.getItem(LS_PENDING_AUTH);
  if (!rawPending) {
    return { handled: true, error: '登入工作階段已過期，請重新點擊 Google 登入' };
  }

  let pending: PendingGoogleAuth;
  try {
    pending = JSON.parse(rawPending) as PendingGoogleAuth;
  } catch {
    localStorage.removeItem(LS_PENDING_AUTH);
    return { handled: true, error: '登入狀態損毀，請重試' };
  }

  if (pending.state !== state) {
    return { handled: true, error: '登入安全驗證 (state) 不符，請重新登入' };
  }

  localStorage.removeItem(LS_PENDING_AUTH);

  const res = await fetch(`${pending.baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: 'venu4_mobile_app',
      redirect_uri: pending.redirectUri,
      code,
      code_verifier: pending.codeVerifier,
    }),
  });

  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error_description?: string; error?: string };
    return {
      handled: true,
      error: errJson.error_description || errJson.error || `Token 交換失敗 (HTTP ${res.status})`,
    };
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    user_email?: string;
  };
  if (!data.access_token) {
    return { handled: true, error: '伺服器未回傳有效存取憑證' };
  }

  saveServerConfig({
    baseUrl: pending.baseUrl,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    userEmail: data.user_email,
  });

  // Automatically kick off first-time Google Drive backup if Drive was just linked
  if (driveLinked) {
    flushDriveSyncQueue().catch(() => {
      // Non-fatal: Drive queue retries automatically via Durable Object alarm
    });
  }

  return {
    handled: true,
    email: data.user_email,
    driveLinked,
  };
}

/**
 * Registers deep-link & web callback listeners so 1-tap Google Sign-In completes seamlessly on return.
 */
export function registerGoogleAuthCallbackListener(
  onCompleted: (result: GoogleSignInResult) => void
): () => void {
  let active = true;
  let nativeListener: PluginListenerHandle | null = null;

  const processUrl = async (url: string) => {
    try {
      const res = await completeGoogleSignInFromUrl(url);
      if (active && res.handled) {
        onCompleted(res);
      }
    } catch (err) {
      if (active) {
        onCompleted({
          handled: true,
          error: err instanceof Error ? err.message : 'Google 登入完成失敗',
        });
      }
    }
  };

  if (Capacitor.isNativePlatform()) {
    AuthBridge.addListener('authCallback', ({ url }) => {
      if (url) void processUrl(url);
    })
      .then((h) => {
        if (!active) {
          void h.remove();
        } else {
          nativeListener = h;
        }
      })
      .catch(() => {
        // ignore if plugin unavailable
      });

    const checkPendingNative = () => {
      AuthBridge.consumePendingAuthUrl()
        .then(({ url }) => {
          if (url) void processUrl(url);
        })
        .catch(() => {
          // ignore
        });
    };

    checkPendingNative();
    const onVis = () => {
      if (document.visibilityState === 'visible') checkPendingNative();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
      if (nativeListener) void nativeListener.remove();
    };
  }

  // Web PWA callback handling via query params
  const search = window.location.search;
  if (search.includes('code=') || search.includes('error=')) {
    const fullUrl = window.location.href;
    window.history.replaceState({}, document.title, window.location.pathname);
    void processUrl(fullUrl);
  }

  return () => {
    active = false;
  };
}
