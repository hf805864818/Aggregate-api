// SPDX-License-Identifier: AGPL-3.0-only
package com.agent2api.platform

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log

import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * 本机网关的前台服务（骨架，native 侧未实现）。
 *
 * 为什么是前台服务、为什么要 `foregroundServiceType`、怎么引导电池优化白名单，
 * 见同目录 `README.md` 第 2–4 节。这里只讲代码里的约定：
 *
 * - **通知渠道**固定为 [CHANNEL_ID] = `agent2api-gateway`。UI 侧要读这个 id 做
 *   「渠道被用户关掉」的检测，不要另起渠道。
 * - **`START_STICKY`**：进程被系统回收后由系统拉起。代价是重启时 `intent` 为 null，
 *   参数会丢（见 `README.md` 第 6 节，接入时要持久化）。
 * - **WakeLock**：`PARTIAL_WAKE_LOCK`，只在服务存活期间持有，`onDestroy` 必释放。
 *   刻意不设超时——设了会在息屏若干分钟后静默过期，网关随之被 Doze 暂停。
 * - 不使用 AndroidX 之外的东西，不引用 app module 的 `R`，保证这几个文件单独
 *   放进任何 module 都能编译。
 */
class GatewayForegroundService : Service() {

    /** 持有期间 CPU 不休眠。`PARTIAL_WAKE_LOCK` 只管 CPU，不管网络（Doze 另说）。 */
    private var wakeLock: PowerManager.WakeLock? = null

    /** native 网关是否真的起来过——决定 `onDestroy` 要不要调 stop。 */
    private var gatewayStarted: Boolean = false

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 停止路径。注意 stop() 也走 startForegroundService（见 companion），
        // Android 要求 startForegroundService 起的服务必须先 startForeground，
        // 所以这里先挂一次「正在停止」的通知再撤，避免 5 秒后抛
        // RemoteServiceException（表现是「点停止就崩」）。
        if (intent?.action == ACTION_STOP) {
            enterForeground(TEXT_STOPPING)
            shutdownGateway()
            stopForeground(Service.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        // A2A-PLATFORM S-FGS-IMPL：重复 ACTION_START 不能再走一遍 native ——
        // 第二次若返回非 0，失败分支会把正在跑的网关 shutdown 掉。
        if (gatewayStarted) {
            // 服务已经在跑，但参数仍要更新：用户可能只改了端口又点了一次「启动」。
            // 本次不重启 native，只覆盖持久化值，下一次 START_STICKY 拉起按新参数回读。
            if (intent != null) {
                persistParams(readParams(intent))
            }
            Log.i(TAG, "本机网关已在运行，忽略重复启动（已更新持久化参数）")
            return START_STICKY
        }

        // 5 秒窗口内先进入前台，再碰 native——native start 可能读库、建目录、起插件。
        if (!enterForeground(TEXT_RUNNING)) {
            // 前台化失败基本等于 Manifest 或权限没配好（类型不匹配 / 缺权限 / 后台启动被拦）。
            // 继续跑下去只会被系统当成后台服务掐掉，不如立刻退出并把原因留给 UI。
            recordError("进入前台失败：系统拒绝把本机网关放到前台（查 Logcat $TAG）")
            Log.e(TAG, "进入前台失败，放弃启动本机网关")
            shutdownGateway()
            stopSelf()
            return START_NOT_STICKY
        }
        acquireWakeLock()

        // START_STICKY 重启时系统给的是 null intent：home/ui/port 全丢。
        // 正常启动时先落盘；重启时按落盘值回读。回读不到就不能假装还能跑。
        val params = if (intent == null) {
            val saved = loadParams()
            if (saved == null) {
                recordError("系统重启拉起服务，但 SharedPreferences(\"$PREFS_NAME\") 里没有可用的 home/port，已放弃启动")
                Log.e(TAG, "系统重启拉起：持久化参数缺失，放弃启动")
                shutdownGateway()
                stopForeground(Service.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            Log.i(TAG, "系统重启拉起：从 SharedPreferences 回读参数 home=${saved.home} port=${saved.port}")
            saved
        } else {
            readParams(intent).also { persistParams(it) }
        }

        // 同步调用，仅为先定接口形状：真实接入要挪到工作线程（README 第 6 节）。
        var failure: String? = null
        val code = try {
            GatewayRuntime.start(params.home, params.ui, params.port)
        } catch (error: RuntimeException) {
            // JNI 层抛出的运行时异常不能穿透到 onStartCommand（会直接把进程带走）。
            Log.e(TAG, "本机网关启动抛异常：${error.message}", error)
            failure = "网关启动抛异常 ${error.javaClass.simpleName}: ${error.message}"
            -199
        }
        if (code != GatewayRuntime.OK) {
            // 没有网关要守的进程，就别留在前台空转：放锁、撤通知、退出。
            // 失败原因落进 SharedPreferences，LocalGatewayPlugin.status() 原样回给 UI。
            recordError(failure ?: GatewayRuntime.lastError ?: "native start 返回错误码 $code")
            Log.e(TAG, "本机网关启动失败 code=$code err=${GatewayRuntime.lastError}")
            shutdownGateway()
            stopForeground(Service.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        clearError()
        gatewayStarted = true
        Log.i(TAG, "本机网关已启动 home=${params.home} port=${params.port}")
        return START_STICKY
    }

    /**
     * Android 15（API 35）开始，`foregroundServiceType="dataSync"` 的前台服务有运行上限：
     * 24 小时内累计不得超过 6 小时。到点系统回调这里，只给几秒宽限期 ——
     * 宽限期内没停下来，App 会被判 ANR 并以 RemoteServiceException 的形式崩掉。
     *
     * 所以超时不是「再等等」的信号，是「必须真的停」：先关 native 网关，再 stopSelf。
     * stopSelf 会走 onDestroy，那里会撤通知、放掉 WakeLock。
     * 用户下次点启动重新计时，而不是留一个系统不会再放行的前台服务挂在那儿。
     *
     * 低版本系统没有这条限制：方法本身是 API 35 才加进 android.app.Service 的，
     * API < 35 上永远不会被调用（assembleDebug 时按 compileSdk 36 编译，不报错）。
     */
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(
            TAG,
            "前台服务超时：Android 15 的 dataSync 6 小时上限已到" +
                "（startId=$startId type=$fgsType），主动停止本机网关"
        )
        shutdownGateway()
        stopSelf()
    }

    override fun onBind(intent: Intent?): IBinder? {
        // 只做 started service：控制面走 Intent action，不做绑定式调用。
        return null
    }

    override fun onDestroy() {
        shutdownGateway()
        stopForeground(Service.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    /** 先停网关、再放锁：反过来的话最后几毫秒的收尾可能被息屏打断。 */
    private fun shutdownGateway() {
        if (gatewayStarted) {
            val code = GatewayRuntime.stop()
            if (code != GatewayRuntime.OK) {
                Log.w(TAG, "停止本机网关返回 code=$code err=${GatewayRuntime.lastError}")
            }
            gatewayStarted = false
        }
        releaseWakeLock()
    }

    // ── 参数持久化与失败原因 ────────────────────────────────────────────────

    /** 服务实际使用的启动参数；`intent` 与 SharedPreferences 都归一到这个形状。 */
    private data class GatewayParams(val home: String, val ui: String, val port: Int)

    private fun prefs(): SharedPreferences =
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 从启动 Intent 读参数：home 缺省 filesDir，port 缺省 3065，非法 port 回落默认值。 */
    private fun readParams(intent: Intent): GatewayParams {
        val home = intent.getStringExtra(EXTRA_HOME)?.takeIf { it.isNotBlank() }
            ?: filesDir.absolutePath
        val ui = intent.getStringExtra(EXTRA_UI)?.takeIf { it.isNotBlank() }
            ?: defaultUiDir(this)
        val rawPort = intent.getIntExtra(EXTRA_PORT, DEFAULT_PORT)
        val port = if (rawPort in MIN_PORT..MAX_PORT) rawPort else DEFAULT_PORT
        return GatewayParams(home, ui, port)
    }

    private fun persistParams(params: GatewayParams) {
        prefs().edit()
            .putString(KEY_HOME, params.home)
            .putString(KEY_UI, params.ui)
            .putInt(KEY_PORT, params.port)
            .apply()
    }

    /** 回读持久化参数；home/port 任一缺失或非法即视为不可用，返回 null。 */
    private fun loadParams(): GatewayParams? {
        val saved = prefs()
        val home = saved.getString(KEY_HOME, null)?.takeIf { it.isNotBlank() } ?: return null
        val port = saved.getInt(KEY_PORT, -1)
        if (port !in MIN_PORT..MAX_PORT) return null
        val ui = saved.getString(KEY_UI, "")?.takeIf { it.isNotBlank() }
            ?: defaultUiDir(this)
        return GatewayParams(home, ui, port)
    }

    /** 把失败原因落成 UI 可读的一行；LocalGatewayPlugin.status() 读这个键。 */
    private fun recordError(message: String?) {
        val text = message?.takeIf { it.isNotBlank() } ?: "本机网关启动失败（原因未知）"
        prefs().edit().putString(KEY_LAST_ERROR, text).apply()
        Log.e(TAG, text)
    }

    /** 启动成功后清掉上一次的失败原因，避免 UI 一直显示旧错误。 */
    private fun clearError() {
        prefs().edit().remove(KEY_LAST_ERROR).apply()
    }

    // ── WakeLock ────────────────────────────────────────────────────────────

    @SuppressLint("WakelockTimeout") // 刻意不设超时：常驻服务，靠 onDestroy 释放
    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm == null) {
            Log.e(TAG, "PowerManager 不可用，跳过 WakeLock（网关会跑，但息屏后可能被暂停）")
            return
        }
        try {
            val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
            lock.setReferenceCounted(false) // 不数引用：拿一次放一次，重复 acquire 不会漏放
            lock.acquire()
            wakeLock = lock
        } catch (e: RuntimeException) {
            // 缺 android.permission.WAKE_LOCK 抛 SecurityException，落到这里
            Log.e(TAG, "获取 WakeLock 失败 ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    private fun releaseWakeLock() {
        val lock = wakeLock ?: return
        wakeLock = null
        try {
            if (lock.isHeld) lock.release()
        } catch (e: RuntimeException) {
            Log.w(TAG, "释放 WakeLock 失败 ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    // ── 通知 ────────────────────────────────────────────────────────────────

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW)
        channel.description = CHANNEL_DESC
        channel.setShowBadge(false)
        channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        nm.createNotificationChannel(channel)
        Log.i(TAG, "已创建通知渠道 $CHANNEL_ID")
    }

    /**
     * 进入前台。返回 false 表示系统拒收（权限 / 类型 / 后台启动被拦），调用方应放弃启动。
     * API 29+ 走带类型的三参重载：Android 14+ 要求运行时类型与 Manifest 声明一致。
     */
    private fun enterForeground(text: String): Boolean {
        val notification = buildNotification(text)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (e: SecurityException) {
            // 缺 FOREGROUND_SERVICE / FOREGROUND_SERVICE_DATA_SYNC 权限
            Log.e(TAG, "进入前台失败（缺少前台服务权限）: ${e.message}")
            false
        } catch (e: IllegalArgumentException) {
            // Manifest 的 foregroundServiceType 与代码传的类型不一致
            Log.e(TAG, "进入前台失败（foregroundServiceType 与 Manifest 不一致）: ${e.message}")
            false
        } catch (e: RuntimeException) {
            // Android 12+ 在后台启动 FGS 会抛 ForegroundServiceStartNotAllowedException
            Log.e(TAG, "进入前台失败 ${e.javaClass.simpleName}: ${e.message}")
            false
        }
    }

    private fun buildNotification(text: String): Notification {
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(NOTIFICATION_ICON)
            .setContentTitle(NOTIFY_TITLE)
            .setContentText(text)
            .setOngoing(true)      // 划不掉：前台服务的通知本来就不该能划掉
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)                  // API 26 以下才看这条
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)

        // 通知上直接给「停止」：用户不必打开 App 再找开关，点一下等于发 ACTION_STOP。
        builder.addAction(NOTIFICATION_STOP_ICON, TEXT_STOP_ACTION, stopActionIntent())
        launchIntent()?.let { builder.setContentIntent(it) }
        return builder.build()
    }

    /**
     * 「停止」按钮的 PendingIntent。服务正在跑（通知存在即证明它活着），
     * 用 `getService` 把 ACTION_STOP 送进去即可，不会再撞后台启动 FGS 的限制。
     */
    private fun stopActionIntent(): PendingIntent {
        val intent = Intent(this, GatewayForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        // minSdk 24 >= 23：FLAG_IMMUTABLE 恒可用；API 31+ 不显式指定可变性会抛异常。
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getService(this, REQUEST_CODE_STOP_INTENT, intent, flags)
    }

    /** 点通知回到宿主 App。宿主没有 LAUNCHER activity 时返回 null，不给点击入口。 */
    private fun launchIntent(): PendingIntent? {
        val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        // minSdk 24 >= 23：FLAG_IMMUTABLE 恒可用；API 31+ 不显式指定可变性会抛异常。
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getActivity(this, REQUEST_CODE_CONTENT_INTENT, intent, flags)
    }

    companion object {

        /** 通知渠道 id。UI 侧读它做「渠道被用户关掉」的检测。 */
        const val CHANNEL_ID: String = "agent2api-gateway"

        /** 固定通知 id：同一个 id 反复更新，不会堆一列通知。 */
        const val NOTIFICATION_ID: Int = 10762

        /** 与桌面端 `AGENT2API_PROXY_PORT` 默认值一致。 */
        const val DEFAULT_PORT: Int = 3065

        /** WakeLock tag，`adb shell dumpsys power` 里能按它查到持有者。 */
        const val WAKE_LOCK_TAG: String = "agent2api:gateway"

        const val ACTION_START: String = "com.agent2api.platform.action.START"
        const val ACTION_STOP: String = "com.agent2api.platform.action.STOP"

        const val EXTRA_HOME: String = "com.agent2api.platform.extra.HOME"
        const val EXTRA_UI: String = "com.agent2api.platform.extra.UI"

        /**
         * A2A-MOBILE-WEBUI-FIX：App 自带的 web 静态目录（Capacitor webDir 的落盘位置）。
         * 启动网关时若调用方没给 ui，就把这个目录传给 native（`assets/public` 解压到
         * `filesDir/ui`，已存在则复用）。手机浏览器打开 `http://127.0.0.1:3065/` 就能看到
         * 移动端界面；「同时开放网页管理面板」（lanPanel）开关控制是否托管。
         */
        fun defaultUiDir(context: Context): String {
            val dir = java.io.File(context.filesDir, "ui")
            try {
                if (!java.io.File(dir, "index.html").isFile) {
                    dir.mkdirs()
                    copyAssets(context, "public", dir)
                }
            } catch (_: Throwable) {
                // 解压失败不阻断网关启动：ui 目录不存在时服务端自然退回「只跑 API」
            }
            return if (dir.isDirectory) dir.absolutePath else ""
        }

        private fun copyAssets(context: Context, assetPath: String, target: java.io.File) {
            val assets = context.assets
            val children = assets.list(assetPath) ?: return
            if (children.isEmpty()) {
                // 文件
                val out = java.io.File(target, assetPath.substringAfterLast('/'))
                out.parentFile?.mkdirs()
                assets.open(assetPath).use { input -> out.outputStream().use { output -> input.copyTo(output) } }
                return
            }
            target.mkdirs()
            for (child in children) copyAssets(context, "$assetPath/$child", target)
        }
        const val EXTRA_PORT: String = "com.agent2api.platform.extra.PORT"

        /** 参数持久化：START_STICKY 重启时靠这组键回读 home/ui/port。 */
        const val PREFS_NAME: String = "agent2api_gateway"
        const val KEY_HOME: String = "home"
        const val KEY_UI: String = "ui"
        const val KEY_PORT: String = "port"

        /** 最近一次启动失败的可读原因；LocalGatewayPlugin.status() 读它。 */
        const val KEY_LAST_ERROR: String = "lastError"

        private const val MIN_PORT: Int = 1
        private const val MAX_PORT: Int = 65535
        private const val TAG: String = "A2A/GatewayService"
        private const val CHANNEL_NAME: String = "Agent2API 本机网关"
        private const val CHANNEL_DESC: String = "本机网关运行期间常驻，用于保持后台连接"
        private const val NOTIFY_TITLE: String = "Agent2API 本机网关"
        private const val TEXT_RUNNING: String = "网关在本机运行中"
        private const val TEXT_STOPPING: String = "正在停止本机网关"
        private const val TEXT_STOP_ACTION: String = "停止"
        private const val REQUEST_CODE_CONTENT_INTENT: Int = 1
        private const val REQUEST_CODE_STOP_INTENT: Int = 2

        /**
         * 系统内置图标，保证本文件不依赖 app module 的 `R` 即可编译。
         * 接入后换成 `R.drawable.ic_stat_gateway`（单色矢量 24dp）。
         */
        private val NOTIFICATION_ICON: Int = android.R.drawable.stat_sys_download
        private val NOTIFICATION_STOP_ICON: Int = android.R.drawable.ic_menu_close_clear_cancel

        /**
         * 启动本机网关。`home` 为数据目录，`ui` 为静态前端资源目录（可空串），
         * `port` 为监听端口（只绑 127.0.0.1）。
         *
         * 用 `ContextCompat.startForegroundService`：API 26+ 直接调
         * `startService` 会在后台被系统拒掉。
         *
         * @return true 表示请求已交给系统；false 表示系统当场拒绝（服务不会起来），
         *   此时失败原因已经写进 [KEY_LAST_ERROR]，`LocalGatewayPlugin.status()` 能直接回读。
         */
        @JvmStatic
        fun start(context: Context, home: String, ui: String, port: Int): Boolean {
            val intent = Intent(context, GatewayForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_HOME, home)
                putExtra(EXTRA_UI, ui)
                putExtra(EXTRA_PORT, port)
            }
            return try {
                ContextCompat.startForegroundService(context, intent)
                true
            } catch (error: RuntimeException) {
                // Android 12+ 禁止从后台启动前台服务：ForegroundServiceStartNotAllowedException
                // 是在**调用方**这一侧抛出的，服务根本没起来，onStartCommand 没机会落盘。
                val reason = describeStartFailure(error)
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_LAST_ERROR, reason)
                    .apply()
                Log.w(TAG, reason)
                false
            }
        }

        /**
         * 把系统拒绝翻译成 UI 能直接展示的一行。按类名判 `ForegroundServiceStartNotAllowedException`，
         * 不直接引用该类：它 API 31 才存在，catch 类型写死会让低版本设备加载服务类时就报错。
         */
        private fun describeStartFailure(error: RuntimeException): String = when {
            error.javaClass.simpleName == "ForegroundServiceStartNotAllowedException" ->
                "系统拒绝启动前台服务（后台启动限制）：${error.message}"
            error is SecurityException ->
                "系统拒绝启动前台服务（缺少前台服务权限）：${error.message}"
            else ->
                "启动本机网关失败 ${error.javaClass.simpleName}: ${error.message}"
        }

        /**
         * 停止本机网关。同样走 `startForegroundService`——服务可能已经不在，
         * 系统仍会拉起一次并立刻收到 [ACTION_STOP]，服务侧会先补一次前台通知
         * 再撤（否则违反「5 秒内 startForeground」），不会崩。
         */
        @JvmStatic
        fun stop(context: Context) {
            val intent = Intent(context, GatewayForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (error: RuntimeException) {
                Log.w("A2A/GatewayService", "停止请求被拒，退化为 stopService：${error.message}")
                context.stopService(Intent(context, GatewayForegroundService::class.java))
            }
        }
    }
}
