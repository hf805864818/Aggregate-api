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
            Log.i(TAG, "本机网关已在运行，忽略重复启动")
            return START_STICKY
        }

        // START_STICKY 重启时系统给的是 null intent：home/ui/port 全丢。
        // 骨架这里回落到默认值（home=filesDir、port=3065），真实接入要读持久化配置。
        if (intent == null) {
            Log.w(TAG, "系统重启拉起：intent 为 null，参数回落到默认值")
        }

        // 5 秒窗口内先进入前台，再碰 native——native start 可能读库、建目录、起插件。
        if (!enterForeground(TEXT_RUNNING)) {
            // 前台化失败基本等于 Manifest 或权限没配好（类型不匹配 / 缺权限）。
            // 继续跑下去只会被系统当成后台服务掐掉，不如立刻退出并把原因留在日志里。
            Log.e(TAG, "进入前台失败，放弃启动本机网关")
            shutdownGateway()
            stopSelf()
            return START_NOT_STICKY
        }
        acquireWakeLock()

        val home = intent?.getStringExtra(EXTRA_HOME) ?: filesDir.absolutePath
        val ui = intent?.getStringExtra(EXTRA_UI).orEmpty()
        val port = intent?.getIntExtra(EXTRA_PORT, DEFAULT_PORT) ?: DEFAULT_PORT

        // 同步调用，仅为先定接口形状：真实接入要挪到工作线程（README 第 6 节）。
        val code = try {
            GatewayRuntime.start(home, ui, port)
        } catch (error: RuntimeException) {
            // JNI 层抛出的运行时异常不能穿透到 onStartCommand（会直接把进程带走）。
            Log.e(TAG, "本机网关启动抛异常：${error.message}", error)
            -199
        }
        if (code != GatewayRuntime.OK) {
            // 没有网关照要守的进程，就别留在前台空转：放锁、撤通知、退出。
            // 失败原因已在 GatewayRuntime 里落日志并写进 lastError，由 UI 读取展示。
            Log.e(TAG, "本机网关启动失败 code=$code err=${GatewayRuntime.lastError}")
            shutdownGateway()
            stopForeground(Service.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        gatewayStarted = true
        Log.i(TAG, "本机网关已启动 home=$home port=$port")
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

        launchIntent()?.let { builder.setContentIntent(it) }
        return builder.build()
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
        const val EXTRA_PORT: String = "com.agent2api.platform.extra.PORT"

        private const val TAG: String = "A2A/GatewayService"
        private const val CHANNEL_NAME: String = "Agent2API 本机网关"
        private const val CHANNEL_DESC: String = "本机网关运行期间常驻，用于保持后台连接"
        private const val NOTIFY_TITLE: String = "Agent2API 本机网关"
        private const val TEXT_RUNNING: String = "网关在本机运行中"
        private const val TEXT_STOPPING: String = "正在停止本机网关"
        private const val REQUEST_CODE_CONTENT_INTENT: Int = 1

        /**
         * 系统内置图标，保证本文件不依赖 app module 的 `R` 即可编译。
         * 接入后换成 `R.drawable.ic_stat_gateway`（单色矢量 24dp）。
         */
        private val NOTIFICATION_ICON: Int = android.R.drawable.stat_sys_download

        /**
         * 启动本机网关。`home` 为数据目录，`ui` 为静态前端资源目录（可空串），
         * `port` 为监听端口（只绑 127.0.0.1）。
         *
         * 用 `ContextCompat.startForegroundService`：API 26+ 直接调
         * `startService` 会在后台被系统拒掉。
         */
        @JvmStatic
        fun start(context: Context, home: String, ui: String, port: Int) {
            val intent = Intent(context, GatewayForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_HOME, home)
                putExtra(EXTRA_UI, ui)
                putExtra(EXTRA_PORT, port)
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (error: RuntimeException) {
                // Android 12+ 禁止从后台启动前台服务；崩溃会发生在调用方。
                Log.w("A2A/GatewayService", "后台启动前台服务被拒：${error.message}")
            }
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
