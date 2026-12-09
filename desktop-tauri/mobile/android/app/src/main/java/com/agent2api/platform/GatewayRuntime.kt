// SPDX-License-Identifier: AGPL-3.0-only
package com.agent2api.platform

import android.util.Log

/**
 * 本机网关的 JNI 薄壳（骨架，native 侧未实现）。
 *
 * 这一层只干三件事：加载 `libagent2api_server.so`、把调用方的参数送进 native、
 * 把 native 的错误统一成错误码。**不把任何异常抛给调用方**——前台服务里一个
 * 未捕获异常就是整进程闪退，而「网关没起来」应该是可展示的错误状态，不是崩溃。
 *
 * ## 状态
 *
 * - [available]：`System.loadLibrary` 是否成功。false 时 [start] 直接返回
 *   [ERR_NOT_LOADED]，不会去碰 native 符号。
 * - [lastError]：最后一次失败的**可读**原因（中文，带异常原文）。成功启动时清空。
 *
 * ## JNI 契约
 *
 * native 侧（S5 实现）只需提供 [JniBridge] 的三个符号：
 *
 * ```c
 * JNIEXPORT jint     JNICALL Java_com_agent2api_platform_JniBridge_start
 *         (JNIEnv *, jobject, jstring home, jstring ui, jint port);
 * JNIEXPORT jint     JNICALL Java_com_agent2api_platform_JniBridge_stop
 *         (JNIEnv *, jobject);
 * JNIEXPORT jboolean JNICALL Java_com_agent2api_platform_JniBridge_isRunning
 *         (JNIEnv *, jobject);
 * ```
 *
 * - `home`：数据目录（对应桌面端 `AGENT2API_PROXY_HOME`）
 * - `ui`：静态前端资源目录，空串表示只跑 API 不托管 UI
 * - `port`：监听端口（对应 `AGENT2API_PROXY_PORT`）。网关**只绑 `127.0.0.1`**，
 *   绑 `0.0.0.0` 等于把同 Wi-Fi 下所有人放进来。
 * - 返回值：`0` 成功，负数见错误码表。native 侧**不要**让异常穿过 JNI 边界——
 *   ART 上会变成未捕获的 `RuntimeException`，前台服务直接崩；一律转成错误码，
 *   细节自己写日志。
 *
 * 完整错误码表与接入步骤见同目录 `README.md` 第 7–8 节。
 */
object GatewayRuntime {

    /** 成功。 */
    const val OK: Int = 0

    /** `libagent2api_server.so` 没加载上：ABI 不匹配，或 jniLibs 没打进包。 */
    const val ERR_NOT_LOADED: Int = -100

    /** 参数不合法。这是 Kotlin 侧拦下的，没到 native。 */
    const val ERR_BAD_ARGS: Int = -101

    /** native 正常返回了一个非 0 码（它自己的错误分类），细节看 native 日志。 */
    const val ERR_NATIVE_CODE: Int = -102

    /** 库加载成功但符号找不到 / 签名不符——native 侧还没实现时就是它。 */
    const val ERR_NATIVE_MISSING: Int = -103

    /** `System.loadLibrary` 用的名字，不要带 `lib` 前缀与 `.so` 后缀。 */
    const val LIBRARY_NAME: String = "agent2api_server"

    private const val TAG: String = "A2A/GatewayRuntime"
    private const val MIN_PORT: Int = 1
    private const val MAX_PORT: Int = 65535

    /** native 库是否可用。首次访问本对象时懒加载，一次定终身。 */
    @Volatile
    var available: Boolean = false
        private set

    /** 最后一次失败的可读原因；成功启动时清空。 */
    @Volatile
    var lastError: String? = null
        private set

    init {
        loadLibrary()
    }

    /**
     * 启动网关。
     *
     * @return [OK] 或负的错误码；失败原因写在 [lastError] 里，同时落 Logcat。
     */
    fun start(home: String, ui: String, port: Int): Int {
        if (!available) {
            return fail(ERR_NOT_LOADED, "native 库未加载，拒绝启动（lib$LIBRARY_NAME.so）")
        }
        if (home.isBlank()) {
            return fail(ERR_BAD_ARGS, "home 为空")
        }
        if (port < MIN_PORT || port > MAX_PORT) {
            return fail(ERR_BAD_ARGS, "port 越界：$port（允许 $MIN_PORT–$MAX_PORT）")
        }

        return try {
            val code = JniBridge.start(home, ui, port)
            if (code == OK) {
                lastError = null
                Log.i(TAG, "native start 成功 home=$home port=$port")
                OK
            } else {
                // native 自己的错误码不直接透传：调用方只认本层的错误码表，
                // native 的原始码放在 lastError 里，避免两套编码撞车。
                fail(ERR_NATIVE_CODE, "native start 返回错误码 $code（home=$home port=$port）")
            }
        } catch (e: UnsatisfiedLinkError) {
            fail(ERR_NATIVE_MISSING, "JNI 符号缺失或签名不符（start）：${e.message}")
        } catch (e: RuntimeException) {
            fail(ERR_NATIVE_MISSING, "调用 native start 异常 ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /**
     * 停止网关。当前没有网关在跑时也安全——native 侧应把「本来就没跑」当成成功。
     *
     * @return [OK] 或负的错误码。
     */
    fun stop(): Int {
        if (!available) {
            return fail(ERR_NOT_LOADED, "native 库未加载，无可停止的网关")
        }
        return try {
            val code = JniBridge.stop()
            if (code == OK) {
                Log.i(TAG, "native stop 成功")
                OK
            } else {
                fail(ERR_NATIVE_CODE, "native stop 返回错误码 $code")
            }
        } catch (e: UnsatisfiedLinkError) {
            fail(ERR_NATIVE_MISSING, "JNI 符号缺失或签名不符（stop）：${e.message}")
        } catch (e: RuntimeException) {
            fail(ERR_NATIVE_MISSING, "调用 native stop 异常 ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /**
     * 网关是否在跑。库不可用、符号缺失、native 自己报错时一律返回 false——
     * 调用方拿到 false 时去看 [lastError] 区分「没跑」和「问不了」。
     */
    fun isRunning(): Boolean {
        if (!available) {
            return failBoolean("native 库未加载，isRunning 视为 false")
        }
        return try {
            JniBridge.isRunning()
        } catch (e: UnsatisfiedLinkError) {
            failBoolean("JNI 符号缺失或签名不符（isRunning）：${e.message}")
        } catch (e: RuntimeException) {
            failBoolean("调用 native isRunning 异常 ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    // ── 内部 ────────────────────────────────────────────────────────────────

    /**
     * 加载 native 库。失败不抛：落到 [available] = false 与 [lastError]。
     * 错误分类：缺库（ABI/打包）、被安全策略拒绝。
     */
    private fun loadLibrary() {
        try {
            System.loadLibrary(LIBRARY_NAME)
            available = true
            lastError = null
            Log.i(TAG, "lib$LIBRARY_NAME.so 已加载")
        } catch (e: UnsatisfiedLinkError) {
            available = false
            lastError = "找不到 lib$LIBRARY_NAME.so（ABI 不匹配或 jniLibs 未打包）：${e.message}"
            Log.e(TAG, lastError.orEmpty())
        } catch (e: SecurityException) {
            // 极少数 ROM / 安全策略会拦 dlopen
            available = false
            lastError = "加载 lib$LIBRARY_NAME.so 被拒绝：${e.message}"
            Log.e(TAG, lastError.orEmpty())
        }
    }

    private fun fail(code: Int, message: String): Int {
        lastError = message
        Log.e(TAG, message)
        return code
    }

    private fun failBoolean(message: String): Boolean {
        lastError = message
        Log.e(TAG, message)
        return false
    }

}

/**
 * 真正的 JNI 面。native 侧只认这里的符号（`Java_com_agent2api_platform_JniBridge_*`）。
 *
 * A2A-PLATFORM S-JNI-IMPL：必须是**顶层** object。嵌在 [GatewayRuntime] 里时，
 * Kotlin 编译出的类名是 `GatewayRuntime$JniBridge`，JNI 符号要写成
 * `..._GatewayRuntime_00024JniBridge_start`，与文档和 `.so` 导出不一致，
 * 接 native 时必然 `UnsatisfiedLinkError`。
 *
 * 「库没加载上就不解析符号」的保护仍在 GatewayRuntime：先查 `available` 再转调，
 * 否则会命中 `UnsatisfiedLinkError`（那是 Error，不是 Exception）。
 */
internal object JniBridge {
    external fun start(home: String, ui: String, port: Int): Int

    external fun stop(): Int

    external fun isRunning(): Boolean
}
