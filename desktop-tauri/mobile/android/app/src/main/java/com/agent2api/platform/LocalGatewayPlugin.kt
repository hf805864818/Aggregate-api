// SPDX-License-Identifier: AGPL-3.0-only
package com.agent2api.platform

import android.content.Context
import android.content.SharedPreferences

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 本机网关的 Capacitor 桥：把 UI 的「启动 / 停止 / 查状态」接到 [GatewayForegroundService]。
 *
 * ## 为什么要有这一层
 *
 * 前台服务只能由应用自己 `startForegroundService` 拉起；WebView 里的 JS 没有这个能力。
 * 之前没有调用方，服务脚本写得再完整也起不来。这个插件是唯一的入口：
 *
 * ```
 * UI (Capacitor.Plugins.LocalGateway)
 *   → LocalGatewayPlugin.start/stop/status
 *     → GatewayForegroundService.start/stop   // Intent action，服务侧落参数与 lastError
 *       → GatewayRuntime.start/stop/isRunning // JNI，libagent2api_server.so
 * ```
 *
 * ## 返回约定
 *
 * - `start({ home?, ui?, port? })`：`home` 缺省 `context.filesDir`，`port` 缺省 3065。
 *   请求被系统接受时 resolve `{accepted: true, available, running, lastError}`；
 *   被系统当场拒绝（如 Android 12+ 后台启动限制）时 reject，错误文案与
 *   SharedPreferences 的 `lastError` 一致。`running` 是**调用瞬间**的 native 状态，
 *   服务是异步起来的，UI 要拿到最终状态应过一会儿再调 `status()`。
 * - `stop()`：发 `ACTION_STOP`，resolve 当前 `{available, running, lastError}`。
 * - `status()`：只读，resolve `{available, running, lastError}`。`lastError` 为空串表示没有失败记录。
 *
 * 失败不靠事件推送：`lastError` 落在 SharedPreferences(`agent2api_gateway`)，
 * 服务被系统拒绝、native 返回非 0 都会写，UI 重新进页面也能看到原因。
 */
@CapacitorPlugin(name = "LocalGateway")
class LocalGatewayPlugin : Plugin() {

    private fun prefs(): SharedPreferences =
        context.getSharedPreferences(GatewayForegroundService.PREFS_NAME, Context.MODE_PRIVATE)

    @PluginMethod
    fun start(call: PluginCall) {
        val home = call.getString("home")?.takeIf { it.isNotBlank() }
            ?: context.filesDir.absolutePath
        // A2A-MOBILE-WEBUI-FIX：ui 为空时自动用 App 自带的 web 目录（Capacitor 的
        // `android-www` 会由 cap sync 放进 APK 的 assets/public，启动时解压到 filesDir/ui）。
        // 手机浏览器打开 http://127.0.0.1:3065/ 即可看到手机端界面；是否真的托管由
        // 「设置 → 网关 → 同时开放网页管理面板」（lanPanel）决定。
        val ui = call.getString("ui")?.takeIf { it.isNotBlank() }
            ?: GatewayForegroundService.defaultUiDir(context)
        val port = call.getInt("port") ?: GatewayForegroundService.DEFAULT_PORT
        if (port < MIN_PORT || port > MAX_PORT) {
            call.reject("port 越界：$port（允许 $MIN_PORT–$MAX_PORT）")
            return
        }

        val accepted = GatewayForegroundService.start(context, home, ui, port)
        val snapshot = statusSnapshot()
        snapshot.put("accepted", accepted)
        if (accepted) {
            call.resolve(snapshot)
        } else {
            val reason = snapshot.getString("lastError")?.takeIf { it.isNotBlank() }
                ?: "系统拒绝启动本机网关"
            call.reject(reason)
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        GatewayForegroundService.stop(context)
        call.resolve(statusSnapshot())
    }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(statusSnapshot())
    }

    private fun statusSnapshot(): JSObject {
        val data = JSObject()
        data.put("available", GatewayRuntime.available)
        data.put("running", GatewayRuntime.isRunning())
        data.put("lastError", prefs().getString(GatewayForegroundService.KEY_LAST_ERROR, "").orEmpty())
        return data
    }

    private companion object {
        private const val MIN_PORT: Int = 1
        private const val MAX_PORT: Int = 65535
    }
}
