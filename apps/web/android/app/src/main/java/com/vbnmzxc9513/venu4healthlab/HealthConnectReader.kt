package com.vbnmzxc9513.venu4healthlab

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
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
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlin.reflect.KClass

/**
 * Shared read-only Jetpack Health Connect aggregator used by both the foreground
 * Capacitor plugin (`HealthConnectPlugin`) and the periodic background `WorkManager` job.
 */
object HealthConnectReader {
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

    val BACKGROUND_PERMISSION: String = HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND

    data class ReadSummaryResult(
        val records: JSONArray,
        val daysScanned: Int,
        val grantedCount: Int,
        val hasWeightPermission: Boolean,
        val hasBodyFatPermission: Boolean,
        val rawWeightCount: Int,
        val rawBodyFatCount: Int,
        val weightDays: Int,
        val bodyFatDays: Int,
        val latestBodyFatPct: Double?,
    )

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
        val workouts: MutableList<JSONObject> = mutableListOf(),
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

    private suspend fun <T : Record> readAllPages(
        client: HealthConnectClient,
        recordType: KClass<T>,
        filter: TimeRangeFilter,
    ): List<T> {
        val out = mutableListOf<T>()
        var pageToken: String? = null
        var pages = 0
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = recordType,
                    timeRangeFilter = filter,
                    pageToken = pageToken,
                )
            )
            out.addAll(response.records)
            pageToken = response.pageToken
            pages += 1
        } while (pageToken != null && pages < 10)
        return out
    }

    suspend fun readDailySummary(context: Context, requestedDays: Int): ReadSummaryResult {
        val days = requestedDays.coerceIn(1, 30)
        val client = HealthConnectClient.getOrCreate(context)
        val granted = client.permissionController.getGrantedPermissions()
        val matched = granted.intersect(READ_PERMISSIONS)

        val hasWeightPerm = granted.contains(HealthPermission.getReadPermission(WeightRecord::class))
        val hasBodyFatPerm = granted.contains(HealthPermission.getReadPermission(BodyFatRecord::class))

        if (matched.isEmpty()) {
            return ReadSummaryResult(
                records = JSONArray(),
                daysScanned = days,
                grantedCount = 0,
                hasWeightPermission = false,
                hasBodyFatPermission = false,
                rawWeightCount = 0,
                rawBodyFatCount = 0,
                weightDays = 0,
                bodyFatDays = 0,
                latestBodyFatPct = null,
            )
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

        var rawWeightCount = 0
        var rawBodyFatCount = 0

        // 1. Weight (latest measurement of each day)
        if (hasWeightPerm) {
            runCatching { readAllPages(client, WeightRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val kg = (rec.weight.inKilograms * 10.0).roundToInt() / 10.0
                if (kg in 20.0..300.0) {
                    rawWeightCount += 1
                    val b = bucketFor(rec.time)
                    if (b.weightTime == null || rec.time.isAfter(b.weightTime)) {
                        b.weightKg = kg
                        b.weightTime = rec.time
                    }
                }
            }
        }

        // 2. Body Fat % (handles both 0..100 percentage and rare 0..1 fraction writers)
        if (hasBodyFatPerm) {
            runCatching { readAllPages(client, BodyFatRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val rawVal = rec.percentage.value
                val normalized = if (rawVal in 0.02..0.70) rawVal * 100.0 else rawVal
                val pct = (normalized * 10.0).roundToInt() / 10.0
                if (pct in 3.0..65.0) {
                    rawBodyFatCount += 1
                    val b = bucketFor(rec.time)
                    if (b.bodyFatTime == null || rec.time.isAfter(b.bodyFatTime)) {
                        b.bodyFatPct = pct
                        b.bodyFatTime = rec.time
                    }
                }
            }
        }

        // 3. Steps (sum per local day)
        if (granted.contains(HealthPermission.getReadPermission(StepsRecord::class))) {
            runCatching { readAllPages(client, StepsRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val b = bucketFor(rec.endTime)
                b.stepsTotal += rec.count.coerceAtLeast(0L)
            }
        }

        // 4. Sleep Sessions (grouped by morning wake date)
        if (granted.contains(HealthPermission.getReadPermission(SleepSessionRecord::class))) {
            runCatching { readAllPages(client, SleepSessionRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val b = bucketFor(rec.endTime)
                val totalMin = Duration.between(rec.startTime, rec.endTime).toMinutes().toInt()
                if (totalMin in 1..1440) {
                    b.sleepTotalMin = ((b.sleepTotalMin ?: 0) + totalMin).coerceAtMost(1440)
                }
                var deep = 0
                var rem = 0
                var light = 0
                var awake = 0
                for (stage in rec.stages) {
                    val mins = Duration.between(stage.startTime, stage.endTime).toMinutes().toInt()
                    if (mins <= 0) continue
                    when (stage.stage) {
                        SleepSessionRecord.STAGE_TYPE_DEEP -> deep += mins
                        SleepSessionRecord.STAGE_TYPE_REM -> rem += mins
                        SleepSessionRecord.STAGE_TYPE_LIGHT -> light += mins
                        SleepSessionRecord.STAGE_TYPE_AWAKE,
                        SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED -> awake += mins
                    }
                }
                if (deep > 0) b.sleepDeepMin = ((b.sleepDeepMin ?: 0) + deep).coerceAtMost(900)
                if (rem > 0) b.sleepRemMin = ((b.sleepRemMin ?: 0) + rem).coerceAtMost(900)
                if (light > 0) b.sleepLightMin = ((b.sleepLightMin ?: 0) + light).coerceAtMost(900)
                if (awake > 0) b.sleepAwakeMin = ((b.sleepAwakeMin ?: 0) + awake).coerceAtMost(900)
            }
        }

        // 5. Resting Heart Rate
        if (granted.contains(HealthPermission.getReadPermission(RestingHeartRateRecord::class))) {
            runCatching { readAllPages(client, RestingHeartRateRecord::class, filter) }.getOrNull()?.forEach { rec ->
                if (rec.beatsPerMinute in 25L..180L) {
                    bucketFor(rec.time).rhrSamples.add(rec.beatsPerMinute)
                }
            }
        }

        // 6. HRV (rMSSD)
        if (granted.contains(HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class))) {
            runCatching { readAllPages(client, HeartRateVariabilityRmssdRecord::class, filter) }.getOrNull()?.forEach { rec ->
                if (rec.heartRateVariabilityMillis in 5.0..350.0) {
                    bucketFor(rec.time).hrvSamples.add(rec.heartRateVariabilityMillis)
                }
            }
        }

        // 7. SpO2
        if (granted.contains(HealthPermission.getReadPermission(OxygenSaturationRecord::class))) {
            runCatching { readAllPages(client, OxygenSaturationRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val raw = rec.percentage.value
                val norm = if (raw in 0.5..1.0) raw * 100.0 else raw
                if (norm in 50.0..100.0) {
                    bucketFor(rec.time).spo2Samples.add(norm)
                }
            }
        }

        // 8. Respiratory Rate
        if (granted.contains(HealthPermission.getReadPermission(RespiratoryRateRecord::class))) {
            runCatching { readAllPages(client, RespiratoryRateRecord::class, filter) }.getOrNull()?.forEach { rec ->
                if (rec.rate in 4.0..60.0) {
                    bucketFor(rec.time).respSamples.add(rec.rate)
                }
            }
        }

        // 9. Exercise Sessions
        if (granted.contains(HealthPermission.getReadPermission(ExerciseSessionRecord::class))) {
            runCatching { readAllPages(client, ExerciseSessionRecord::class, filter) }.getOrNull()?.forEach { rec ->
                val b = bucketFor(rec.startTime)
                val durMin = Duration.between(rec.startTime, rec.endTime).toMinutes().toInt().coerceIn(1, 1440)
                val mappedType = mapExerciseType(rec.exerciseType)
                if (b.workouts.size < 20) {
                    val wObj = JSONObject().apply {
                        put("id", rec.metadata.id.ifBlank { "${b.date}-${rec.startTime.epochSecond}" })
                        put("name", rec.title?.takeIf { it.isNotBlank() } ?: mappedType)
                        put("type", mappedType)
                        put("durationMinutes", durMin)
                    }
                    b.workouts.add(wObj)
                }
            }
        }

        val recordsArr = JSONArray()
        var weightDays = 0
        var bodyFatDays = 0
        var latestBodyFatPct: Double? = null

        buckets.values.sortedBy { it.date }.forEach { b ->
            if (b.weightKg != null) weightDays += 1
            if (b.bodyFatPct != null) {
                bodyFatDays += 1
                latestBodyFatPct = b.bodyFatPct
            }
            val obj = JSONObject().apply {
                put("date", b.date)
                b.weightKg?.let { put("weightKg", it) }
                b.bodyFatPct?.let { put("bodyFatPct", it) }
                if (b.stepsTotal > 0L) put("stepsTotal", b.stepsTotal.coerceAtMost(200000L))
                b.sleepTotalMin?.let { put("sleepTotalMinutes", it.coerceIn(0, 1440)) }
                b.sleepDeepMin?.let { put("sleepDeepMinutes", it.coerceIn(0, 900)) }
                b.sleepRemMin?.let { put("sleepRemMinutes", it.coerceIn(0, 900)) }
                b.sleepLightMin?.let { put("sleepLightMinutes", it.coerceIn(0, 900)) }
                b.sleepAwakeMin?.let { put("sleepAwakeMinutes", it.coerceIn(0, 900)) }
                if (b.rhrSamples.isNotEmpty()) put("restingHr", b.rhrSamples.average().roundToInt().coerceIn(25, 180))
                if (b.hrvSamples.isNotEmpty()) put("hrvRmssdMs", ((b.hrvSamples.average() * 10.0).roundToInt() / 10.0).coerceIn(5.0, 350.0))
                if (b.spo2Samples.isNotEmpty()) put("spo2Avg", ((b.spo2Samples.average() * 10.0).roundToInt() / 10.0).coerceIn(50.0, 100.0))
                if (b.respSamples.isNotEmpty()) put("respirationBrpm", ((b.respSamples.average() * 10.0).roundToInt() / 10.0).coerceIn(4.0, 60.0))
                if (b.workouts.isNotEmpty()) {
                    val wArr = JSONArray()
                    b.workouts.forEach { wArr.put(it) }
                    put("workouts", wArr)
                }
            }
            recordsArr.put(obj)
        }

        return ReadSummaryResult(
            records = recordsArr,
            daysScanned = days,
            grantedCount = matched.size,
            hasWeightPermission = hasWeightPerm,
            hasBodyFatPermission = hasBodyFatPerm,
            rawWeightCount = rawWeightCount,
            rawBodyFatCount = rawBodyFatCount,
            weightDays = weightDays,
            bodyFatDays = bodyFatDays,
            latestBodyFatPct = latestBodyFatPct,
        )
    }
}
