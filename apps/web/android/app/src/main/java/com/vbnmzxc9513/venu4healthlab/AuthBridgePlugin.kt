package com.vbnmzxc9513.venu4healthlab

import android.content.Intent
import android.net.Uri
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "AuthBridge")
class AuthBridgePlugin : Plugin() {

    private var pendingCallbackUrl: String? = null

    @PluginMethod
    fun openExternalUrl(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim()
        if (rawUrl.isNullOrEmpty()) {
            call.reject("Missing url parameter")
            return
        }
        val parsed = Uri.parse(rawUrl)
        val scheme = parsed.scheme?.lowercase()
        if (scheme != "https" && scheme != "http") {
            call.reject("Only http/https URLs are allowed")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, parsed)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (e: Exception) {
            call.reject("Failed to open browser: ${e.message}")
        }
    }

    @PluginMethod
    fun consumePendingAuthUrl(call: PluginCall) {
        val url = pendingCallbackUrl
        pendingCallbackUrl = null
        val ret = JSObject()
        if (url != null) {
            ret.put("url", url)
        }
        call.resolve(ret)
    }

    fun handleIncomingAuthUrl(url: String) {
        pendingCallbackUrl = url
        val data = JSObject()
        data.put("url", url)
        notifyListeners("authCallback", data, true)
    }
}
