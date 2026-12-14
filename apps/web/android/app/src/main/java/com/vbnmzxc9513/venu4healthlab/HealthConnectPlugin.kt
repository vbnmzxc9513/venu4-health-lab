package com.vbnmzxc9513.venu4healthlab

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.contract.ActivityResultContract
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RespiratoryRateRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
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
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlin.reflect.KClass

/**
 * Native Capacitor Plugin wrapping Google Jetpack Health Connect SDK 1.1.0 (read-only).
 * Outputs normalized daily JSON matching Worker `POST /api/ingest/health-connect` Zod contract.
 */
@CapacitorPlugin(name = "HealthConnect")
class HealthConnectPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var pendingPermissionCall: PluginCall? = null

    companion object {
        val READ_PERMISSIONS: Set<String> = setOf(
            HealthPermission.getReadPermission(WeightRecord::class),
            HealthPermission.getReadPermission(BodyFatRecord::class),
            HealthPermission.getReadPermission(StepsRecord::class),
            HealthPermission.getReadPermission(SleepSessionRecord::class),
            HealthPermission.getReadPermission(RestingHeartRateRecord::class),
            HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class),
            HealthPermission.getReadPermission(OxygenSaturationRecord::class),
            HealthPermission.getReadPermission(RespiratoryRateRecord::class),
            HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        )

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
        pendingPermissionCall = null
        val ret = JSObject().apply {
            put("granted", granted.isNotEmpty())
            put("allGranted", granted.containsAll(READ_PERMISSIONS))
            put("grantedCount", granted.size)
            put("totalCount", READ_PERMISSIONS.size)
            put("grantedPermissions", JSArray(granted.toList()))
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun checkAvailability(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        val availability = when (status) {
            HealthConnectClient.SDK_AVAILABLE -> "available"
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "provider_update_required"
            else -> "unavailable"
        }

        if (status != HealthConnectClient.SDK_AVAILABLE) {
            val ret = JSObject().apply {
                put("availability", availability)
                put("available", false)
                put("grantedCount", 0)
                put("totalCount", READ_PERMISSIONS.size)
            }
            call.resolve(ret)
            return
        }

        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                val granted = client.permissionController.getGrantedPermissions()
                val matched = granted.intersect(READ_PERMISSIONS)
                val ret = JSObject().apply {
                    put("availability", availability)
                    put("available", true)
                    put("grantedCount", matched.size)
                    put("totalCount", READ_PERMISSIONS.size)
                    put("allGranted", matched.size == READ_PERMISSIONS.size)
                    put("grantedPermissions", JSArray(matched.toList()))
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
                        put("grantedPermissions", JSArray(READ_PERMISSIONS.toList()))
                    }
                    call.resolve(ret)
                    return@launch
                }

                pendingPermissionCall = call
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

    private suspend fun <T : Record> readAllPages(
        client: HealthConnectClient,
        recordType: KClass<T>,
        filter: TimeRangeFilter
    ): List<T> {
        val out = mutableListOf<T>()
        var pageToken: String? = null
        var pages = 0
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = recordType,
                    timeRangeFilter = filter,
                    pageToken = pageToken
                )
            )
            out.addAll(response.records)
            pageToken = response.pageToken
            pages += 1
        } while (pageToken != null && pages < 10)
        return out
    }

    private data class DayBucket(
        val date: String,
        var weightKg: Double? = null,
        var weightTime: Instant? = null,
        var bodyFatPct: Double? = null,
        var bodyFatTime: Instant? = null,
        var stepsTotal: Long = 0L,
        var sleepTotalMin: Int? = null,
        var sleepDeepMin: Int? = null,
        var sleepRemMin: Int? = null,
        var sleepLightMin: Int? = null,
        var sleepAwakeMin: Int? = null,
        val rhrSamples: MutableList<Long> = mutableListOf(),
        val hrvSamples: MutableList<Double> = mutableListOf(),
        val spo2Samples: MutableList<Double> = mutableListOf(),
        val respSamples: MutableList<Double> = mutableListOf(),
        val workouts: MutableList<JSObject> = mutableListOf()
    )

    private fun mapExerciseType(type: Int): String = when (type) {
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "running"
        ExerciseSessionRecord.EXERCISE_TYPE_BADMINTON,
        ExerciseSessionRecord.EXERCISE_TYPE_RACQUETBALL,
        ExerciseSessionRecord.EXERCISE_TYPE_SQUASH,
        ExerciseSessionRecord.EXERCISE_TYPE_TENNIS -> "badminton"
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING,
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY -> "cycling"
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL,
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER -> "swimming"
        ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
        ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING,
        ExerciseSessionRecord.EXERCISE_TYPE_CALISTHENICS -> "strength"
        ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "walking"
        ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "hiit"
        else -> "other"
    }

    @PluginMethod
    fun readDailySummary(call: PluginCall) {
        val status = HealthConnectClient.getSdkStatus(context)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("Android Health Connect 無法使用 (status=$status)")
            return
        }

        val days = (call.getInt("days") ?: 7).coerceIn(1, 30)
        scope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(context)
                val granted = client.permissionController.getGrantedPermissions()
                if (granted.intersect(READ_PERMISSIONS).isEmpty()) {
                    call.reject("尚未授權任何 Health Connect 讀取權限，請先授權")
                    return@launch
                }

                val zone = ZoneId.systemDefault()
                val today = LocalDate.now(zone)
                val startInstant = today.minusDays((days - 1).toLong()).atStartOfDay(zone).toInstant()
                val endInstant = Instant.now()
                val filter = TimeRangeFilter.between(startInstant, endInstant)

                val buckets = linkedMapOf<String, DayBucket>()
                fun bucketFor(instant: Instant): DayBucket {
                    val dateKey = instant.atZone(zone).toLocalDate().toString()
                    return buckets.getOrPut(dateKey) { DayBucket(dateKey) }
                }

                // 1. Weight (latest measurement of each day)
                if (granted.contains(HealthPermission.getReadPermission(WeightRecord::class))) {
                    runCatching { readAllPages(client, WeightRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        val b = bucketFor(rec.time)
                        if (b.weightTime == null || rec.time.isAfter(b.weightTime)) {
                            b.weightKg = (rec.weight.inKilograms * 10.0).roundToInt() / 10.0
                            b.weightTime = rec.time
                        }
                    }
                }

                // 2. Body Fat %
                if (granted.contains(HealthPermission.getReadPermission(BodyFatRecord::class))) {
                    runCatching { readAllPages(client, BodyFatRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        val b = bucketFor(rec.time)
                        if (b.bodyFatTime == null || rec.time.isAfter(b.bodyFatTime)) {
                            b.bodyFatPct = (rec.percentage.value * 10.0).roundToInt() / 10.0
                            b.bodyFatTime = rec.time
                        }
                    }
                }

                // 3. Steps (sum per local day)
                if (granted.contains(HealthPermission.getReadPermission(StepsRecord::class))) {
                    runCatching { readAllPages(client, StepsRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        val b = bucketFor(rec.endTime)
                        b.stepsTotal += rec.count
                    }
                }

                // 4. Sleep Sessions (grouped by morning wake date)
                if (granted.contains(HealthPermission.getReadPermission(SleepSessionRecord::class))) {
                    runCatching { readAllPages(client, SleepSessionRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        val b = bucketFor(rec.endTime)
                        val totalMin = Duration.between(rec.startTime, rec.endTime).toMinutes().toInt()
                        if (totalMin > 0) {
                            b.sleepTotalMin = (b.sleepTotalMin ?: 0) + totalMin
                        }
                        var deep = 0
                        var rem = 0
                        var light = 0
                        var awake = 0
                        for (stage in rec.stages) {
                            val mins = Duration.between(stage.startTime, stage.endTime).toMinutes().toInt()
                            when (stage.stage) {
                                SleepSessionRecord.STAGE_TYPE_DEEP -> deep += mins
                                SleepSessionRecord.STAGE_TYPE_REM -> rem += mins
                                SleepSessionRecord.STAGE_TYPE_LIGHT -> light += mins
                                SleepSessionRecord.STAGE_TYPE_AWAKE,
                                SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED -> awake += mins
                            }
                        }
                        if (deep > 0) b.sleepDeepMin = (b.sleepDeepMin ?: 0) + deep
                        if (rem > 0) b.sleepRemMin = (b.sleepRemMin ?: 0) + rem
                        if (light > 0) b.sleepLightMin = (b.sleepLightMin ?: 0) + light
                        if (awake > 0) b.sleepAwakeMin = (b.sleepAwakeMin ?: 0) + awake
                    }
                }

                // 5. Resting Heart Rate
                if (granted.contains(HealthPermission.getReadPermission(RestingHeartRateRecord::class))) {
                    runCatching { readAllPages(client, RestingHeartRateRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        bucketFor(rec.time).rhrSamples.add(rec.beatsPerMinute)
                    }
                }

                // 6. HRV (rMSSD)
                if (granted.contains(HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class))) {
                    runCatching { readAllPages(client, HeartRateVariabilityRmssdRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        bucketFor(rec.time).hrvSamples.add(rec.heartRateVariabilityMillis)
                    }
                }

                // 7. SpO2
                if (granted.contains(HealthPermission.getReadPermission(OxygenSaturationRecord::class))) {
                    runCatching { readAllPages(client, OxygenSaturationRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        bucketFor(rec.time).spo2Samples.add(rec.percentage.value)
                    }
                }

                // 8. Respiratory Rate
                if (granted.contains(HealthPermission.getReadPermission(RespiratoryRateRecord::class))) {
                    runCatching { readAllPages(client, RespiratoryRateRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        bucketFor(rec.time).respSamples.add(rec.rate)
                    }
                }

                // 9. Exercise Sessions
                if (granted.contains(HealthPermission.getReadPermission(ExerciseSessionRecord::class))) {
                    runCatching { readAllPages(client, ExerciseSessionRecord::class, filter) }.getOrNull()?.forEach { rec ->
                        val b = bucketFor(rec.startTime)
                        val durMin = Duration.between(rec.startTime, rec.endTime).toMinutes().toInt().coerceAtLeast(1)
                        val mappedType = mapExerciseType(rec.exerciseType)
                        val wObj = JSObject().apply {
                            put("id", rec.metadata.id.ifBlank { "${b.date}-${rec.startTime.epochSecond}" })
                            put("name", rec.title?.takeIf { it.isNotBlank() } ?: mappedType)
                            put("type", mappedType)
                            put("durationMinutes", durMin)
                        }
                        b.workouts.add(wObj)
                    }
                }

                val recordsArr = JSArray()
                buckets.values.sortedBy { it.date }.forEach { b ->
                    val obj = JSObject().apply {
                        put("date", b.date)
                        b.weightKg?.let { put("weightKg", it) }
                        b.bodyFatPct?.let { put("bodyFatPct", it) }
                        if (b.stepsTotal > 0L) put("stepsTotal", b.stepsTotal)
                        b.sleepTotalMin?.let { put("sleepTotalMinutes", it) }
                        b.sleepDeepMin?.let { put("sleepDeepMinutes", it) }
                        b.sleepRemMin?.let { put("sleepRemMinutes", it) }
                        b.sleepLightMin?.let { put("sleepLightMinutes", it) }
                        b.sleepAwakeMin?.let { put("sleepAwakeMinutes", it) }
                        if (b.rhrSamples.isNotEmpty()) put("restingHr", b.rhrSamples.average().roundToInt())
                        if (b.hrvSamples.isNotEmpty()) put("hrvRmssdMs", (b.hrvSamples.average() * 10.0).roundToInt() / 10.0)
                        if (b.spo2Samples.isNotEmpty()) put("spo2Avg", (b.spo2Samples.average() * 10.0).roundToInt() / 10.0)
                        if (b.respSamples.isNotEmpty()) put("respirationBrpm", (b.respSamples.average() * 10.0).roundToInt() / 10.0)
                        if (b.workouts.isNotEmpty()) put("workouts", JSArray(b.workouts))
                    }
                    recordsArr.put(obj)
                }

                val ret = JSObject().apply {
                    put("records", recordsArr)
                    put("daysScanned", days)
                    put("grantedCount", granted.intersect(READ_PERMISSIONS).size)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject("讀取 Health Connect 紀錄失敗：${e.message}", e)
            }
        }
    }
}
