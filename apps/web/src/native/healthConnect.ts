import { Capacitor, registerPlugin } from '@capacitor/core';
import type { HealthConnectDailyPayload } from '@venu4/shared';
import { ingestHealthConnectRecords } from '../api';

export interface HealthConnectAvailabilityResult {
  isAndroidNative: boolean;
  available: boolean;
  availability: 'available' | 'provider_update_required' | 'unavailable' | 'web_browser';
  grantedCount: number;
  totalCount: number;
  allGranted: boolean;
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
  }>;
  requestPermissions(): Promise<{
    granted: boolean;
    allGranted: boolean;
    grantedCount: number;
    totalCount: number;
    grantedPermissions: string[];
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
      statusMessage:
        '目前為網頁模式；安裝 Android APK 後即可直接讀取手機端 Android Health Connect（支援體重計、體脂、步數、睡眠與第三方運動）。',
    };
  }
  try {
    const res = await NativeHealthConnect.checkAvailability();
    const statusMessage =
      res.availability === 'available'
        ? `Android Health Connect 原生外掛已就緒（已授權 ${res.grantedCount}/${res.totalCount} 項唯讀權限）`
        : res.availability === 'provider_update_required'
          ? '請先從 Google Play 更新或啟用 Android Health Connect 服務'
          : '此 Android 裝置不支援 Health Connect';
    return {
      isAndroidNative: true,
      available: Boolean(res.available),
      availability: res.availability,
      grantedCount: res.grantedCount ?? 0,
      totalCount: res.totalCount ?? 9,
      allGranted: Boolean(res.allGranted),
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
      statusMessage: err instanceof Error ? err.message : '無法偵測 Health Connect 狀態',
    };
  }
}

export async function requestNativeHealthConnectPermissions() {
  return NativeHealthConnect.requestPermissions();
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
