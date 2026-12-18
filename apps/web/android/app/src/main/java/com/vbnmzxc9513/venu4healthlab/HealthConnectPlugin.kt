package com.vbnmzxc9513.venu4healthlab

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.contract.ActivityResultContract
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Native Capacitor Plugin wrapping Google Jetpack Health Connect SDK 1.1.0 (read-only)
 * plus Jetpack WorkManager periodic background sync (every 2 hours).
 */
@CapacitorPlugin(name = "HealthConnect")
class HealthConnectPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var pendingPermissionCall: PluginCall? = null

    @Volatile
    private var pendingIsBackgroundRequest: Boolean = false

    companion object {
        val READ_PERMISSIONS: Set<String> = HealthConnectReader.READ_PERMISSIONS

        @JvmStatic
        fun createPermissionContract(): ActivityResultContract<Set<String>, Set<String>> {
            return PermissionController.createRequestPermissionResultContract()
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    fun onPermissionResult(granted: Set<String>) {
        val call = pendingPermissionCall ?: return
        val wasBg = pendingIsBackgroundRequest
        pendingPermissionCall = null
        pendingIsBackgroundRequest = false

        val coreMatched = granted.intersect(READ_PERMISSIONS)
        val bgGranted = granted.contains(HealthConnectReader.BACKGROUND_PERMISSION)
        val ret = JSObject().apply {
            put("granted", if (wasBg) bgGranted else coreMatched.isNotEmpty())
            put("allGranted", coreMatched.containsAll(READ_PERMISSIONS))
            put("grantedCount", coreMatched.size)
            put("totalCount", READ_PERMISSIONS.size)
            put("backgroundGranted", bgGranted)
            put("grantedPermissions", JSArray(granted.toList()))
        }
        call.resolve(ret)
    }

    private fun isBackgroundFeatureSupported(client: HealthConnectClient): Boolean {
        return runCatching {
            client.features.getFeatureStatus(
                HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND
            ) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
        }.getOrDefault(false)
    }

    @PluginMethod
    fun checkAvailability(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        val availability = when (status) {
            HealthConnectClient.SDK_AVAILABLE -> "available"
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "provider_update_required"
            else -> "unavailable"
        }

        val sp = HealthConnectSyncWorker.prefs(context)
        val bgEnabled = sp.getBoolean(HealthConnectSyncWorker.KEY_ENABLED, false)
        val lastBgAt = sp.getString(HealthConnectSyncWorker.KEY_LAST_SYNC_AT, null)
        val lastBgMsg = sp.getString(HealthConnectSyncWorker.KEY_LAST_SYNC_MSG, null)

        if (status != HealthConnectClient.SDK_AVAILABLE) {
            val ret = JSObject().apply {
                put("availability", availability)
                put("available", false)
                put("grantedCount", 0)
                put("totalCount", READ_PERMISSIONS.size)
                put("backgroundSupported", false)
                put("backgroundGranted", false)
                put("backgroundSyncEnabled", bgEnabled)
                lastBgAt?.let { put("lastBgSyncAt", it) }
                lastBgMsg?.let { put("lastBgSyncMessage", it) }
            }
            call.resolve(ret)
            return
        }

        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                val granted = client.permissionController.getGrantedPermissions()
                val matched = granted.intersect(READ_PERMISSIONS)
                val bgSupported = isBackgroundFeatureSupported(client)
                val bgGranted = granted.contains(HealthConnectReader.BACKGROUND_PERMISSION)

                val ret = JSObject().apply {
                    put("availability", availability)
                    put("available", true)
                    put("grantedCount", matched.size)
                    put("totalCount", READ_PERMISSIONS.size)
                    put("allGranted", matched.size == READ_PERMISSIONS.size)
                    put("grantedPermissions", JSArray(matched.toList()))
                    put("backgroundSupported", bgSupported)
                    put("backgroundGranted", bgGranted)
                    put("backgroundSyncEnabled", bgEnabled)
                    lastBgAt?.let { put("lastBgSyncAt", it) }
                    lastBgMsg?.let { put("lastBgSyncMessage", it) }
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("檢查 Health Connect 狀態失敗：${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun openHealthConnectSettings(call: PluginCall) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                Intent("android.health.connect.action.HEALTH_HOME_SETTINGS")
            } else {
                Intent(Intent.ACTION_VIEW).apply {
                    data = Uri.parse("market://details?id=com.google.android.apps.healthdata")
                }
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (e: Exception) {
            call.reject("無法開啟 Health Connect 設定：${e.message}", e)
        }
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("此裝置尚未安裝或啟用 Android Health Connect (status=$status)")
            return
        }

        val main = activity as? MainActivity
        if (main == null) {
            call.reject("無法存取 MainActivity 權限啟動器")
            return
        }

        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                val alreadyGranted = client.permissionController.getGrantedPermissions()
                if (alreadyGranted.containsAll(READ_PERMISSIONS)) {
                    val ret = JSObject().apply {
                        put("granted", true)
                        put("allGranted", true)
                        put("grantedCount", READ_PERMISSIONS.size)
                        put("totalCount", READ_PERMISSIONS.size)
                        put("backgroundGranted", alreadyGranted.contains(HealthConnectReader.BACKGROUND_PERMISSION))
                        put("grantedPermissions", JSArray(READ_PERMISSIONS.toList()))
                    }
                    call.resolve(ret)
                    return@launch
                }

                pendingPermissionCall = call
                pendingIsBackgroundRequest = false
                activity.runOnUiThread {
                    try {
                        main.launchHealthConnectPermissions(READ_PERMISSIONS)
                    } catch (e: Exception) {
                        pendingPermissionCall = null
                        call.reject("無法開啟 Health Connect 權限授權頁：${e.message}", e)
                    }
                }
            } catch (e: Exception) {
                call.reject("讀取 Health Connect 權限狀態失敗：${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun requestBackgroundPermission(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("此裝置尚未安裝或啟用 Android Health Connect")
            return
        }
        val main = activity as? MainActivity
        if (main == null) {
            call.reject("無法存取 MainActivity 權限啟動器")
            return
        }

        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                if (!isBackgroundFeatureSupported(client)) {
                    call.resolve(JSObject().apply {
                        put("granted", false)
                        put("backgroundGranted", false)
                        put("supported", false)
                    })
                    return@launch
                }
                val alreadyGranted = client.permissionController.getGrantedPermissions()
                if (alreadyGranted.contains(HealthConnectReader.BACKGROUND_PERMISSION)) {
                    call.resolve(JSObject().apply {
                        put("granted", true)
                        put("backgroundGranted", true)
                        put("supported", true)
                    })
                    return@launch
                }

                pendingPermissionCall = call
                pendingIsBackgroundRequest = true
                activity.runOnUiThread {
                    try {
                        main.launchHealthConnectPermissions(setOf(HealthConnectReader.BACKGROUND_PERMISSION))
                    } catch (e: Exception) {
                        pendingPermissionCall = null
                        pendingIsBackgroundRequest = false
                        call.reject("無法開啟背景讀取權限授權頁：${e.message}", e)
                    }
                }
            } catch (e: Exception) {
                call.reject("檢查背景讀取權限失敗：${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun configureBackgroundSync(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        val baseUrl = (call.getString("baseUrl") ?: "").trim().trimEnd('/')
        val accessToken = (call.getString("accessToken") ?: "").trim()
        val refreshToken = (call.getString("refreshToken") ?: "").trim()

        val sp = HealthConnectSyncWorker.prefs(context)
        val editor = sp.edit().putBoolean(HealthConnectSyncWorker.KEY_ENABLED, enabled)
        if (baseUrl.isNotBlank()) editor.putString(HealthConnectSyncWorker.KEY_BASE_URL, baseUrl)
        if (accessToken.isNotBlank()) {
            editor.putString(HealthConnectSyncWorker.KEY_ACCESS_TOKEN, accessToken)
            editor.putLong(HealthConnectSyncWorker.KEY_TOKENS_UPDATED_AT, System.currentTimeMillis())
        }
        if (refreshToken.isNotBlank()) {
            editor.putString(HealthConnectSyncWorker.KEY_REFRESH_TOKEN, refreshToken)
        }
        if (!enabled && baseUrl.isBlank() && accessToken.isBlank()) {
            editor.remove(HealthConnectSyncWorker.KEY_ACCESS_TOKEN)
            editor.remove(HealthConnectSyncWorker.KEY_REFRESH_TOKEN)
        }
        editor.apply()

        val effectiveEnabled = enabled &&
            (sp.getString(HealthConnectSyncWorker.KEY_BASE_URL, "") ?: "").isNotBlank() &&
            (sp.getString(HealthConnectSyncWorker.KEY_ACCESS_TOKEN, "") ?: "").isNotBlank()

        HealthConnectSyncWorker.schedule(context, effectiveEnabled)

        call.resolve(JSObject().apply {
            put("enabled", effectiveEnabled)
            put("intervalHours", 2)
        })
    }

    @PluginMethod
    fun getBackgroundSyncState(call: PluginCall) {
        val sp = HealthConnectSyncWorker.prefs(context)
        val ret = JSObject().apply {
            put("enabled", sp.getBoolean(HealthConnectSyncWorker.KEY_ENABLED, false))
            sp.getString(HealthConnectSyncWorker.KEY_LAST_SYNC_AT, null)?.let { put("lastBgSyncAt", it) }
            sp.getString(HealthConnectSyncWorker.KEY_LAST_SYNC_MSG, null)?.let { put("lastBgSyncMessage", it) }
            sp.getString(HealthConnectSyncWorker.KEY_ACCESS_TOKEN, null)?.let { put("accessToken", it) }
            sp.getString(HealthConnectSyncWorker.KEY_REFRESH_TOKEN, null)?.let { put("refreshToken", it) }
            put("tokensUpdatedAtMs", sp.getLong(HealthConnectSyncWorker.KEY_TOKENS_UPDATED_AT, 0L))
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun readDailySummary(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("Android Health Connect 無法使用 (status=$status)")
            return
        }

        val days = (call.getInt("days") ?: 30).coerceIn(1, 30)
        scope.launch {
            try {
                val summary = HealthConnectReader.readDailySummary(context, days)
                if (summary.grantedCount == 0) {
                    call.reject("尚未授權任何 Health Connect 讀取權限，請先授權")
                    return@launch
                }
                val ret = JSObject().apply {
                    put("records", JSArray(summary.records.toString()))
                    put("daysScanned", summary.daysScanned)
                    put("grantedCount", summary.grantedCount)
                    put("hasWeightPermission", summary.hasWeightPermission)
                    put("hasBodyFatPermission", summary.hasBodyFatPermission)
                    put("rawWeightCount", summary.rawWeightCount)
                    put("rawBodyFatCount", summary.rawBodyFatCount)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("讀取 Health Connect 紀錄失敗：${e.message}", e)
            }
        }
    }
}
