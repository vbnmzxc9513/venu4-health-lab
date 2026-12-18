import { Capacitor, registerPlugin } from '@capacitor/core';
import type { HealthConnectDailyPayload } from '@venu4/shared';
import {
  adoptRotatedServerTokens,
  getServerConfig,
  ingestHealthConnectRecords,
  type ServerConfig,
} from '../api';

export interface HealthConnectAvailabilityResult {
  isAndroidNative: boolean;
  available: boolean;
  availability: 'available' | 'provider_update_required' | 'unavailable' | 'web_browser';
  grantedCount: number;
  totalCount: number;
  allGranted: boolean;
  backgroundSupported: boolean;
  backgroundGranted: boolean;
  backgroundSyncEnabled: boolean;
  lastBgSyncAt?: string;
  lastBgSyncMessage?: string;
  statusMessage: string;
}

interface NativeHealthConnectPlugin {
  checkAvailability(): Promise<{
    availability: 'available' | 'provider_update_required' | 'unavailable';
    available: boolean;
    grantedCount: number;
    totalCount: number;
    allGranted?: boolean;
    grantedPermissions?: string[];
    backgroundSupported?: boolean;
    backgroundGranted?: boolean;
    backgroundSyncEnabled?: boolean;
    lastBgSyncAt?: string;
    lastBgSyncMessage?: string;
  }>;
  requestPermissions(): Promise<{
    granted: boolean;
    allGranted: boolean;
    grantedCount: number;
    totalCount: number;
    backgroundGranted?: boolean;
    grantedPermissions: string[];
  }>;
  requestBackgroundPermission(): Promise<{
    granted: boolean;
    backgroundGranted: boolean;
    supported?: boolean;
  }>;
  configureBackgroundSync(opts: {
    enabled: boolean;
    baseUrl?: string;
    accessToken?: string;
    refreshToken?: string;
  }): Promise<{
    enabled: boolean;
    intervalHours: number;
  }>;
  getBackgroundSyncState(): Promise<{
    enabled: boolean;
    lastBgSyncAt?: string;
    lastBgSyncMessage?: string;
    accessToken?: string;
    refreshToken?: string;
    tokensUpdatedAtMs?: number;
  }>;
  openHealthConnectSettings(): Promise<{ opened: boolean }>;
  readDailySummary(opts: { days: number }): Promise<{
    records: HealthConnectDailyPayload[];
    daysScanned: number;
    grantedCount: number;
    hasWeightPermission?: boolean;
    hasBodyFatPermission?: boolean;
    rawWeightCount?: number;
    rawBodyFatCount?: number;
  }>;
}

const NativeHealthConnect = registerPlugin<NativeHealthConnectPlugin>('HealthConnect');

export function isAndroidNativeRuntime(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function checkNativeHealthConnectAvailability(): Promise<HealthConnectAvailabilityResult> {
  if (!isAndroidNativeRuntime()) {
    return {
      isAndroidNative: false,
      available: false,
      availability: 'web_browser',
      grantedCount: 0,
      totalCount: 9,
      allGranted: false,
      backgroundSupported: false,
      backgroundGranted: false,
      backgroundSyncEnabled: false,
      statusMessage:
        '目前為網頁模式；安裝 Android APK 後即可直接讀取手機端 Android Health Connect（支援體重計、體脂、步數、睡眠與第三方運動）。',
    };
  }

  try {
    const res = await NativeHealthConnect.checkAvailability();
    const allGranted = Boolean(res.allGranted || (res.grantedCount >= res.totalCount && res.totalCount > 0));
    const statusMessage = !res.available
      ? res.availability === 'provider_update_required'
        ? '請先至 Google Play 更新「Health Connect」系統元件'
        : '此裝置目前不支援或尚未啟用 Android Health Connect'
      : allGranted
        ? `已授權全部 ${res.grantedCount}/${res.totalCount} 項 Health Connect 唯讀權限`
        : res.grantedCount > 0
          ? `已授權 ${res.grantedCount}/${res.totalCount} 項權限（可補授權其餘項目）`
          : 'Android Health Connect 已就緒，點擊下方按鈕即可授權讀取';

    return {
      isAndroidNative: true,
      available: res.available,
      availability: res.availability,
      grantedCount: res.grantedCount,
      totalCount: res.totalCount,
      allGranted,
      backgroundSupported: Boolean(res.backgroundSupported),
      backgroundGranted: Boolean(res.backgroundGranted),
      backgroundSyncEnabled: Boolean(res.backgroundSyncEnabled),
      lastBgSyncAt: res.lastBgSyncAt,
      lastBgSyncMessage: res.lastBgSyncMessage,
      statusMessage,
    };
  } catch (err) {
    return {
      isAndroidNative: true,
      available: false,
      availability: 'unavailable',
      grantedCount: 0,
      totalCount: 9,
      allGranted: false,
      backgroundSupported: false,
      backgroundGranted: false,
      backgroundSyncEnabled: false,
      statusMessage: err instanceof Error ? err.message : '無法偵測 Health Connect 狀態',
    };
  }
}

export async function requestNativeHealthConnectPermissions() {
  return NativeHealthConnect.requestPermissions();
}

export async function requestNativeBackgroundHealthPermission() {
  if (!isAndroidNativeRuntime()) {
    return { granted: false, backgroundGranted: false, supported: false };
  }
  return NativeHealthConnect.requestBackgroundPermission();
}

export async function configureNativeBackgroundSync(
  enabled: boolean,
  cfgOverride?: ServerConfig | null
): Promise<{ enabled: boolean; intervalHours: number; message: string }> {
  if (!isAndroidNativeRuntime()) {
    return { enabled: false, intervalHours: 2, message: '背景同步僅支援 Android APK' };
  }
  const cfg = cfgOverride === undefined ? getServerConfig() : cfgOverride;
  if (enabled && (!cfg?.baseUrl || !cfg?.accessToken)) {
    return {
      enabled: false,
      intervalHours: 2,
      message: '請先登入雲端帳號（Google 一鍵登入）才能在背景自動上傳 Health Connect 數據',
    };
  }
  const res = await NativeHealthConnect.configureBackgroundSync({
    enabled,
    baseUrl: cfg?.baseUrl ?? '',
    accessToken: cfg?.accessToken ?? '',
    refreshToken: cfg?.refreshToken ?? '',
  });
  return {
    enabled: res.enabled,
    intervalHours: res.intervalHours,
    message: res.enabled
      ? `已開啟背景自動同步（每 ${res.intervalHours} 小時自動讀取體脂計與 Health Connect 並上傳雲端）✓`
      : '已關閉背景定時同步',
  };
}

/**
 * Keeps WorkManager's SharedPreferences credentials fresh whenever WebView rotates tokens or signs out.
 */
export async function syncNativeBackgroundCredentials(cfg: ServerConfig | null): Promise<void> {
  if (!isAndroidNativeRuntime()) return;
  try {
    const state = await NativeHealthConnect.getBackgroundSyncState();
    if (!cfg || !cfg.baseUrl || !cfg.accessToken) {
      if (state.enabled) {
        await NativeHealthConnect.configureBackgroundSync({ enabled: false });
      }
      return;
    }
    if (state.enabled) {
      await NativeHealthConnect.configureBackgroundSync({
        enabled: true,
        baseUrl: cfg.baseUrl,
        accessToken: cfg.accessToken,
        refreshToken: cfg.refreshToken ?? '',
      });
    }
  } catch {
    // non-fatal on unsupported environments
  }
}

/**
 * On App startup, adopts newer OAuth tokens if Android WorkManager rotated them in the background.
 */
export async function adoptRotatedBackgroundTokensIfNewer(): Promise<boolean> {
  if (!isAndroidNativeRuntime()) return false;
  try {
    const state = await NativeHealthConnect.getBackgroundSyncState();
    if (state.accessToken && state.tokensUpdatedAtMs) {
      return adoptRotatedServerTokens(
        state.accessToken,
        state.refreshToken,
        state.tokensUpdatedAtMs
      );
    }
  } catch {
    // ignore
  }
  return false;
}

export async function openNativeHealthConnectSettings() {
  return NativeHealthConnect.openHealthConnectSettings();
}

/**
 * Checks/requests Health Connect read permissions, reads the last N days (default 30) from Jetpack Health Connect,
 * and uploads normalized daily records to Worker `POST /api/ingest/health-connect`.
 */
export async function syncFromNativeHealthConnect(
  days = 30,
  opts?: { silentIfUnauthorized?: boolean }
): Promise<{
  synced: boolean;
  count: number;
  weightDays: number;
  bodyFatDays: number;
  latestBodyFatPct: number | null;
  message: string;
}> {
  if (!isAndroidNativeRuntime()) {
    return {
      synced: false,
      count: 0,
      weightDays: 0,
      bodyFatDays: 0,
      latestBodyFatPct: null,
      message: '原生讀取僅支援 Android APK；網頁端請使用下方快速匯入或手機安裝 APK。',
    };
  }

  const avail = await NativeHealthConnect.checkAvailability();
  if (!avail.available) {
    return {
      synced: false,
      count: 0,
      weightDays: 0,
      bodyFatDays: 0,
      latestBodyFatPct: null,
      message: '請先於 Android 系統安裝／更新 Health Connect 服務。',
    };
  }

  const grantedList = avail.grantedPermissions ?? [];
  const missingBodyPerm =
    grantedList.length > 0 &&
    (!grantedList.some((p) => p.includes('WEIGHT')) || !grantedList.some((p) => p.includes('BODY_FAT')));

  if ((avail.grantedCount ?? 0) === 0 || (!opts?.silentIfUnauthorized && missingBodyPerm)) {
    if (opts?.silentIfUnauthorized && (avail.grantedCount ?? 0) === 0) {
      return {
        synced: false,
        count: 0,
        weightDays: 0,
        bodyFatDays: 0,
        latestBodyFatPct: null,
        message: '',
      };
    }
    const perm = await NativeHealthConnect.requestPermissions();
    if (!perm.granted) {
      return {
        synced: false,
        count: 0,
        weightDays: 0,
        bodyFatDays: 0,
        latestBodyFatPct: null,
        message: '未取得 Health Connect 讀取授權，已取消同步。',
      };
    }
  }

  const res = await NativeHealthConnect.readDailySummary({ days });
  const records = res.records ?? [];
  const weightDays = records.filter((r) => typeof r.weightKg === 'number').length;
  const bfRecords = records.filter((r) => typeof r.bodyFatPct === 'number');
  const bodyFatDays = bfRecords.length;
  const latestBodyFatPct = bfRecords.length > 0 ? (bfRecords[bfRecords.length - 1]!.bodyFatPct ?? null) : null;

  if (records.length === 0) {
    const missingHint =
      res.hasBodyFatPermission === false || res.hasWeightPermission === false
        ? '（尚未勾選體重／體脂讀取權限，請點「授權讀取權限」）'
        : '（請確認體脂計 App 內已開啟「寫入 Health Connect」，並在系統設定檢查是否有體脂紀錄）';
    return {
      synced: true,
      count: 0,
      weightDays: 0,
      bodyFatDays: 0,
      latestBodyFatPct: null,
      message: `近 ${days} 天 Health Connect 尚無紀錄 ${missingHint}`,
    };
  }

  const uploaded = await ingestHealthConnectRecords(records);
  const bodyDetail =
    bodyFatDays > 0
      ? `（體重 ${weightDays} 天、體脂 ${bodyFatDays} 天，最新 ${latestBodyFatPct}%）`
      : weightDays > 0
        ? `（體重 ${weightDays} 天，但 Health Connect 內無體脂紀錄）`
        : res.hasBodyFatPermission === false
          ? '（尚未授權讀取體脂權限）'
          : '（未讀到體重／體脂：請確認體脂計 App 已寫入 Health Connect）';

  if (uploaded.mode === 'local_device') {
    return {
      synced: true,
      count: uploaded.updated,
      weightDays,
      bodyFatDays,
      latestBodyFatPct,
      message: `已同步 ${uploaded.updated} 天 Health Connect 至本機${bodyDetail}`,
    };
  }
  return {
    synced: true,
    count: uploaded.updated,
    weightDays,
    bodyFatDays,
    latestBodyFatPct,
    message: `已同步 ${uploaded.updated} 天 Health Connect 至雲端${bodyDetail}`,
  };
}
