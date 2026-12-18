package com.vbnmzxc9513.venu4healthlab

import android.content.Context
import android.content.SharedPreferences
import androidx.health.connect.client.HealthConnectClient
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * Periodic Android WorkManager job (every 2 hours) that reads Android Health Connect
 * (Tanita/smart scale weight & body fat, steps, workouts) in the background and uploads
 * them to the user's personal Cloudflare Worker, rotating OAuth refresh tokens safely.
 */
class HealthConnectSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    companion object {
        const val WORK_NAME = "venu4_hc_bg_sync"
        private const val PREFS_NAME = "venu4_bg_sync_prefs"
        const val KEY_ENABLED = "enabled"
        const val KEY_BASE_URL = "base_url"
        const val KEY_ACCESS_TOKEN = "access_token"
        const val KEY_REFRESH_TOKEN = "refresh_token"
        const val KEY_TOKENS_UPDATED_AT = "tokens_updated_at_ms"
        const val KEY_LAST_SYNC_AT = "last_bg_sync_at"
        const val KEY_LAST_SYNC_MSG = "last_bg_sync_msg"

        fun prefs(context: Context): SharedPreferences =
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

        fun schedule(context: Context, enabled: Boolean) {
            val wm = WorkManager.getInstance(context.applicationContext)
            if (!enabled) {
                wm.cancelUniqueWork(WORK_NAME)
                return
            }
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .setRequiresBatteryNotLow(true)
                .build()
            val req = PeriodicWorkRequestBuilder<HealthConnectSyncWorker>(2, TimeUnit.HOURS)
                .setConstraints(constraints)
                .build()
            wm.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, req)
        }
    }

    private fun recordStatus(msg: String) {
        prefs(applicationContext).edit()
            .putString(KEY_LAST_SYNC_AT, Instant.now().toString())
            .putString(KEY_LAST_SYNC_MSG, msg)
            .apply()
    }

    private fun postJson(urlStr: String, bodyJson: String, bearerToken: String?): Pair<Int, String> {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15_000
            readTimeout = 20_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            if (!bearerToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bearerToken")
            }
        }
        return try {
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(bodyJson) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            code to text
        } finally {
            conn.disconnect()
        }
    }

    private fun tryRefreshOAuthToken(baseUrl: String, refreshToken: String): String? {
        val payload = JSONObject().apply {
            put("grant_type", "refresh_token")
            put("refresh_token", refreshToken)
        }.toString()
        val (status, resp) = runCatching { postJson("$baseUrl/oauth/token", payload, null) }
            .getOrNull() ?: return null
        if (status !in 200..299) return null
        return runCatching {
            val json = JSONObject(resp)
            val newAccess = json.optString("access_token", "")
            val newRefresh = json.optString("refresh_token", refreshToken)
            if (newAccess.isBlank()) return@runCatching null
            prefs(applicationContext).edit()
                .putString(KEY_ACCESS_TOKEN, newAccess)
                .putString(KEY_REFRESH_TOKEN, newRefresh)
                .putLong(KEY_TOKENS_UPDATED_AT, System.currentTimeMillis())
                .apply()
            newAccess
        }.getOrNull()
    }

    override suspend fun doWork(): Result {
        val sp = prefs(applicationContext)
        if (!sp.getBoolean(KEY_ENABLED, false)) return Result.success()

        val baseUrl = (sp.getString(KEY_BASE_URL, "") ?: "").trim().trimEnd('/')
        var accessToken = (sp.getString(KEY_ACCESS_TOKEN, "") ?: "").trim()
        val refreshToken = (sp.getString(KEY_REFRESH_TOKEN, "") ?: "").trim()
        if (baseUrl.isBlank() || accessToken.isBlank()) {
            recordStatus("尚未登入雲端，略過背景同步")
            return Result.success()
        }

        val sdkStatus = HealthConnectClient.getSdkStatus(applicationContext)
        if (sdkStatus != HealthConnectClient.SDK_AVAILABLE) {
            recordStatus("Health Connect 暫不可用")
            return Result.success()
        }

        val client = HealthConnectClient.getOrCreate(applicationContext)
        val granted = runCatching { client.permissionController.getGrantedPermissions() }
            .getOrElse { return Result.retry() }

        if (!granted.contains(HealthConnectReader.BACKGROUND_PERMISSION)) {
            recordStatus("等待授權「背景讀取 Health Connect」權限")
            return Result.success()
        }

        val summary = runCatching { HealthConnectReader.readDailySummary(applicationContext, 7) }
            .getOrElse {
                recordStatus("背景讀取失敗：${it.message ?: "未知錯誤"}")
                return Result.retry()
            }

        if (summary.records.length() == 0) {
            recordStatus("背景掃描 7 天完成（暫無新資料）")
            return Result.success()
        }

        val payload = JSONObject().apply {
            put("records", summary.records)
        }.toString()

        var (status, _) = runCatching {
            postJson("$baseUrl/api/ingest/health-connect", payload, accessToken)
        }.getOrElse {
            recordStatus("背景上傳網路錯誤，稍後自動重試")
            return Result.retry()
        }

        if (status == 401 && refreshToken.isNotBlank()) {
            val refreshed = tryRefreshOAuthToken(baseUrl, refreshToken)
            if (refreshed != null) {
                accessToken = refreshed
                val retryResp = runCatching {
                    postJson("$baseUrl/api/ingest/health-connect", payload, accessToken)
                }.getOrElse { return Result.retry() }
                status = retryResp.first
            }
        }

        if (status in 200..299) {
            val detail = when {
                summary.bodyFatDays > 0 -> "（含體脂 ${summary.latestBodyFatPct}%）"
                summary.weightDays > 0 -> "（含體重 ${summary.weightDays} 天）"
                else -> "（${summary.records.length()} 天）"
            }
            recordStatus("背景自動同步成功$detail")
            return Result.success()
        }

        if (status >= 500 || status == 429) {
            recordStatus("雲端忙碌 ($status)，稍後自動重試")
            return Result.retry()
        }

        recordStatus("背景上傳失敗 (HTTP $status)")
        return Result.success()
    }
}
