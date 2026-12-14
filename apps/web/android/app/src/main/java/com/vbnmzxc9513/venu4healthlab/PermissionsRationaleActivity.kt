package com.vbnmzxc9513.venu4healthlab

import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Privacy rationale screen required by Android Health Connect (Android <= 13 and Android 14+).
 */
class PermissionsRationaleActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val pad = (24 * resources.displayMetrics.density).toInt()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        val title = TextView(this).apply {
            text = "Venu 4 Health Lab — Android Health Connect 隱私權說明"
            textSize = 20f
            setPadding(0, 0, 0, pad / 2)
        }

        val body = TextView(this).apply {
            text = """
                本應用程式僅以「唯讀（Read-Only）」方式向 Android Health Connect 讀取以下你主動授權的個人健康資料：
                • 體重與體脂（例如藍牙體重計同步紀錄）
                • 每日步數與第三方運動紀錄
                • 睡眠、靜息心率、HRV (rMSSD)、血氧與呼吸率（作為 Garmin Venu 4 之多來源互補）

                資料用途與隱私承諾：
                1. 所有資料僅傳送至你自己部署與控管的 Cloudflare Worker，並以分月檔案形式備份於你個人的 Google Drive (GarminHealthVault/)。
                2. 本應用程式不會將任何健康資料傳送、出售或分享給任何第三方廣告商或外部伺服器。
                3. 你隨時可在 Android 系統的 Health Connect 權限管理中撤銷本應用程式的讀取權限。
            """.trimIndent()
            textSize = 15f
            setPadding(0, 0, 0, pad)
        }

        val closeBtn = Button(this).apply {
            text = "我了解了"
            setOnClickListener { finish() }
        }

        container.addView(title)
        container.addView(body)
        container.addView(closeBtn)

        val scroll = ScrollView(this).apply { addView(container) }
        setContentView(scroll)
    }
}
