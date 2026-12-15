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
 * Checks/requests Health Connect read permissions, reads the last N days from Jetpack Health Connect,
 * and uploads normalized daily records to Worker `POST /api/ingest/health-connect`.
 */
export async function syncFromNativeHealthConnect(days = 7): Promise<{
  synced: boolean;
  count: number;
  message: string;
}> {
  if (!isAndroidNativeRuntime()) {
    return {
      synced: false,
      count: 0,
      message: '原生讀取僅支援 Android APK；網頁端請使用下方快速匯入或手機安裝 APK。',
    };
  }

  const avail = await NativeHealthConnect.checkAvailability();
  if (!avail.available) {
    return {
      synced: false,
      count: 0,
      message: '請先於 Android 系統安裝／更新 Health Connect 服務。',
    };
  }

  if ((avail.grantedCount ?? 0) === 0) {
    const perm = await NativeHealthConnect.requestPermissions();
    if (!perm.granted) {
      return {
        synced: false,
        count: 0,
        message: '未取得 Health Connect 讀取授權，已取消同步。',
      };
    }
  }

  const res = await NativeHealthConnect.readDailySummary({ days });
  const records = res.records ?? [];
  if (records.length === 0) {
    return { synced: true, count: 0, message: `近 ${days} 天 Health Connect 尚無可匯入的健康紀錄` };
  }

  const uploaded = await ingestHealthConnectRecords(records);
  if (uploaded.mode === 'local_device') {
    return {
      synced: true,
      count: uploaded.updated,
      message: `已同步 ${uploaded.updated} 天 Android Health Connect 紀錄至本機資料庫！`,
    };
  }
  return {
    synced: true,
    count: uploaded.updated,
    message: `已同步 ${uploaded.updated} 天 Android Health Connect 紀錄並備份至雲端！`,
  };
}
