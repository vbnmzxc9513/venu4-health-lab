import { Capacitor } from '@capacitor/core';
import type { HealthConnectDailyPayload } from '@venu4/shared';
import { ingestHealthConnectRecords } from '../api';

export interface HealthConnectAvailability {
  isAndroidNative: boolean;
  pluginDetected: boolean;
  statusMessage: string;
}

interface NativeHealthConnectBridge {
  checkAvailability?: () => Promise<{ availability?: string }>;
  requestPermissions?: (opts: { read: string[] }) => Promise<{ granted?: boolean }>;
  readDailySummary?: (opts: { days: number }) => Promise<{ records?: HealthConnectDailyPayload[] }>;
}

function getNativeBridge(): NativeHealthConnectBridge | null {
  const w = window as unknown as {
    Capacitor?: { Plugins?: { HealthConnect?: NativeHealthConnectBridge } };
  };
  return w.Capacitor?.Plugins?.HealthConnect ?? null;
}

/**
 * Checks whether the app is running inside Capacitor Android and whether a native Health Connect bridge plugin is registered.
 */
export function getHealthConnectStatus(): HealthConnectAvailability {
  const isAndroidNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  const bridge = getNativeBridge();
  if (!isAndroidNative) {
    return {
      isAndroidNative: false,
      pluginDetected: false,
      statusMessage: '目前為瀏覽器模式；請安裝 Android APK 以啟用裝置端 Health Connect 原生讀取（仍可於此手動匯入測試資料）。',
    };
  }
  if (!bridge) {
    return {
      isAndroidNative: true,
      pluginDetected: false,
      statusMessage:
        '已偵測 Android 原生環境與後端匯流管線（POST /api/ingest/health-connect），待下一步掛載 Jetpack Health Connect 原生外掛即可一鍵自動讀取。',
    };
  }
  return {
    isAndroidNative: true,
    pluginDetected: true,
    statusMessage: 'Android Health Connect 原生橋接已就緒，可讀取體重計、體脂、步數與第三方運動並與 Garmin Venu 4 智慧合併。',
  };
}

/**
 * Reads normalized daily payloads from native Health Connect (when plugin is mounted) and uploads them to the Worker.
 */
export async function syncFromNativeHealthConnect(days = 7): Promise<{
  synced: boolean;
  count: number;
  message: string;
}> {
  const bridge = getNativeBridge();
  if (!bridge || !bridge.readDailySummary) {
    return {
      synced: false,
      count: 0,
      message: '尚未掛載原生 Health Connect 外掛；後端多來源合併 API 已就緒。',
    };
  }
  if (bridge.requestPermissions) {
    await bridge.requestPermissions({
      read: ['Weight', 'BodyFat', 'Steps', 'SleepSession', 'RestingHeartRate', 'HeartRateVariabilityRmssd', 'ExerciseSession'],
    });
  }
  const res = await bridge.readDailySummary({ days });
  const records = res.records ?? [];
  if (records.length === 0) {
    return { synced: true, count: 0, message: `近 ${days} 天 Health Connect 無新紀錄` };
  }
  const uploaded = await ingestHealthConnectRecords(records);
  return {
    synced: true,
    count: uploaded.localDemo ? records.length : uploaded.data.updated,
    message: `已匯入 ${records.length} 天 Health Connect 紀錄並與 Garmin 數據完成合併`,
  };
}
