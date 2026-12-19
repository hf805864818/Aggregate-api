// SPDX-License-Identifier: AGPL-3.0-only
//
//  LocalGatewayPlugin.swift — 本机网关的 Capacitor 桥
//  Agent2API · iOS 本机模式
//
//  ## 为什么要有这一层
//
//  WebView 里的 JS 没有「起一个本机 HTTP 服务」的能力，也拿不到
//  `libagent2api_server.a` 的任何入口。这个插件是唯一入口：
//
//      UI (Capacitor.Plugins.LocalGateway)
//        → LocalGatewayPlugin.start / stop / status
//          → LocalGateway.start / stop / isRunning      // C ABI，阻塞
//            → agent2api_start / _stop / _is_running     // platform/native/ios/src/lib.rs
//
//  ## 与 Android 的契约（逐字段一致，JS 侧不用改）
//
//  - `start({home?, ui?, port?})`
//      `home` 缺省应用私有数据目录，`port` 缺省 3065。
//      成功 resolve `{accepted: true, available, running, lastError}`；
//      失败 reject，错误文案与 `lastError` 一致（同 Android 的 `call.reject(reason)`）。
//  - `stop()`：resolve 当前 `{available, running, lastError}`。
//  - `status()`：只读，resolve `{available, running, lastError}`。
//      `lastError` 为空串表示没有失败记录。
//
//  失败不靠事件推送：`lastError` 落在 UserDefaults（键 `agent2api_gateway.lastError`），
//  UI 重新进页面也能看到原因 —— 与 Android 落 SharedPreferences 是同一个思路。
//
//  ## 与 Android 的三处**有意**差异
//
//  1. **注册方式**：Android 用 `@CapacitorPlugin(name = "LocalGateway")`（Kotlin 注解）；
//     iOS 没有这个注解，等价的写法是 `CAPPlugin + CAPBridgedPlugin` +
//     `identifier` / `jsName` / `pluginMethods`。本文件的写法与
//     `ImageSaverPlugin.swift:5` / `KeepAlivePlugin.swift:41-50` 逐字同构。
//  2. **没有前台服务**：Android 侧 start 只负责把 Intent 交给
//     `GatewayForegroundService`（异步），所以它必须靠 SharedPreferences 传结果。
//     iOS 没有这层，`agent2api_start` 本身是同步返回「真的起来了」的，所以这里
//     直接拿到返回码 —— 但仍然**派到后台队列**，因为那 60 秒的就绪等待卡在主线程
//     上会被 watchdog 杀进程。
//  3. **后台保活**：Android 靠前台服务 + WakeLock；iOS 靠 `KeepAlive/`
//     （静音音频 + watchdog），与本插件正交，互不依赖。
//
//  ## 注册点
//
//  Capacitor 的插件必须在 WebView 开始导航**之前**注册，否则 JS 侧
//  `Capacitor.isPluginAvailable('LocalGateway')` 恒为 false —— 这一点在本仓库
//  `AppDelegate.swift` 的注释里有同样的结论与代码依据（`JSExport.exportJS`
//  → `WKUserContentController.addUserScript`）。
//
//  全 App 只有一个桥控制器：`AppDelegate.swift` 里的 `KeepAliveBridgeViewController`
//  （`AppBridgeViewController` 的子类，也是唯一的 rootViewController）。它的
//  `capacitorDidLoad()` 里依次注册 ImageSaver / ExternalUrl（来自 super）、KeepAlive
//  与本插件。本文件**不**再派生第二个桥控制器：曾经那个
//  `LocalGatewayBridgeViewController` 从未被装成根视图，于是插件从来没注册上，
// 已随本次修复删除；多派生一层只会让「谁注册了什么」分散到两处。
//

import Foundation
import Capacitor
import UIKit

@objc(LocalGatewayPlugin)
public class LocalGatewayPlugin: CAPPlugin, CAPBridgedPlugin {

    // MARK: - 插件声明
    //
    // `jsName` 就是 JS 侧的 `Capacitor.Plugins.LocalGateway`，与 Android 的
    // `@CapacitorPlugin(name = "LocalGateway")` 同一个名字。

    public let identifier = "LocalGatewayPlugin"
    public let jsName = "LocalGateway"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    // MARK: - 常量
    //
    // 数值全部与 Android 侧同名常量对齐（GatewayForegroundService.kt:347-370），
    // 两个平台写同一份 UI 配置时不会出现「Android 3065 / iOS 3066」这种岔子。

    /// 缺省端口。Android：`GatewayForegroundService.DEFAULT_PORT`。
    private static let defaultPort = 3065
    /// 合法端口区间。Android：`MIN_PORT..MAX_PORT`。
    private static let minPort = 1
    private static let maxPort = 65_535

    /// UserDefaults 的键前缀。Android 是 SharedPreferences 文件 `agent2api_gateway`，
    /// iOS 只有一个 domain，所以用前缀模拟同一个命名空间。
    private static let defaultsPrefix = "agent2api_gateway"

    /// 最近一次失败文案。Android：`PREFS_NAME` 里的 `KEY_LAST_ERROR = "lastError"`。
    private static let lastErrorKey = "\(defaultsPrefix).lastError"

    /// 串行队列：`agent2api_start` / `agent2api_stop` 都会阻塞，串行化保证
    /// 「上一轮 stop 还没退干净就又 start」这种竞态不会进到 native 侧。
    /// QoS 用 userInitiated：用户在设置页点了开关，是在等他看得见的结果。
    private static let gatewayQueue = DispatchQueue(
        label: "com.agent2api.gateway.native",
        qos: .userInitiated
    )

    // MARK: - start

    /// 起本机网关。
    ///
    /// 入参（全部可选）：`home` / `ui` / `port`。
    /// - `home` 缺省 `Library/Application Support/agent2api`（对应 Android 的 `context.filesDir`）。
    /// - `ui` 空 = 只跑 API，不托管前端资源。
    /// - `port` 越界直接 reject，不静默回落到缺省值 —— 参数错要让人看见。
    @objc func start(_ call: CAPPluginCall) {
        let rawPort = call.getInt("port") ?? LocalGatewayPlugin.defaultPort
        guard rawPort >= LocalGatewayPlugin.minPort, rawPort <= LocalGatewayPlugin.maxPort,
              let port = UInt16(exactly: rawPort) else {
            call.reject("port 越界：\(rawPort)（允许 \(LocalGatewayPlugin.minPort)–\(LocalGatewayPlugin.maxPort)）",
                        "invalid_port")
            return
        }

        let home = LocalGatewayPlugin.resolveHome(call.getString("home"))
        // A2A-MOBILE-WEBUI-FIX：ui 为空时用 App bundle 里的 `public/`（Capacitor webDir 的
        // 落盘位置，含 index.html + mobile.js）。这样 iOS 手机浏览器打开
        // http://127.0.0.1:3065/ 也能看到移动端界面；是否托管由 lanPanel 开关决定。
        let requestedUi = (call.getString("ui") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let ui = requestedUi.isEmpty ? LocalGatewayPlugin.defaultUiDir() : requestedUi

        // 阻塞调用，必须离开主线程。闭包同时强引用 call 与 self：CAPPluginCall 因此
        // 活到 resolve 那一刻，插件实例由 bridge 持有，也不存在提前释放 —— 于是
        // promise 一定会被 resolve 或 reject，不会挂死。
        LocalGatewayPlugin.gatewayQueue.async {
            let result = LocalGateway.start(home: home, ui: ui, port: port)

            DispatchQueue.main.async {
                switch result {
                case .success(let snapshot):
                    self.clearLastError()
                    // A2A-PLATFORM S-14：网关起来之后第一件事是把能力令牌推给
                    // WebView —— 它的第一条管理请求就会用到，晚一步就是一轮 401。
                    self.applyCapability()
                    call.resolve(self.payload(
                        accepted: true,
                        available: snapshot.available,
                        running: snapshot.running,
                        lastError: ""
                    ))
                case .failure(let failure):
                    // 先落盘再 reject：文案与 status() 回读到的必须是同一句。
                    let text = failure.lastErrorText
                    self.recordLastError(text)
                    call.reject(text, "gateway_start_failed")
                }
            }
        }
    }

    // MARK: - stop

    /// 停本机网关。`agent2api_stop` 自带 5 秒停机预算，所以同样走后台队列。
    @objc func stop(_ call: CAPPluginCall) {
        LocalGatewayPlugin.gatewayQueue.async {
            let result = LocalGateway.stop()
            if case .failure(let failure) = result {
                self.recordLastError(failure.lastErrorText)
            }

            DispatchQueue.main.async {
                // 网关已经停了：把页面里的令牌清掉（脚本置空）。不清也不构成
                // 风险 —— 没有进程在监听，令牌无处可用 —— 但留着会让「开关关了、
                // 页面里还有一枚活凭据」这种状态过夜，下次排查时说不清。
                self.applyCapability(clear: true)
                call.resolve(self.payload(accepted: nil))
            }
        }
    }

    // MARK: - status

    /// 只读快照。不阻塞，主线程直接答。
    @objc func status(_ call: CAPPluginCall) {
        call.resolve(payload(accepted: nil))
    }

    // MARK: - 能力令牌注入

    /// 把网关的能力令牌推给 WebView（A2A-PLATFORM S-14）。
    ///
    /// 链路：native 侧生成 → `agent2api_capability()` 取回（`LocalGateway.capabilityToken()`）
    /// → `WKUserScript`（`.atDocumentStart`）注入 `window.__A2A_CAPABILITY__`
    /// → `mobile/src/core/client.ts` 的 `buildHeaders()` 带上 `x-a2a-capability`。
    ///
    /// 注入动作放在 `AppDelegate.swift` 的 `LocalGatewayCapability` 里：那里同时
    /// 负责「页面重载后重新注入」与「直接调 `fetch` 的调用点也带上头」这两件事，
    /// 插件只做交接，不重复一套 WebView 逻辑。
    ///
    /// 失败不 reject：拿不到令牌时网关要么没起（没有管理面可访问）、要么是占位桩
    /// （`start` 早就失败过）。这时 resolve 出去的那份快照本身已经说明了状态，
    /// 再抛一个错只会让设置页显示两条重复的失败。
    ///
    /// - Parameter clear: `true` = 主动置空（`stop` 用），不读 native 侧令牌。
    private func applyCapability(clear: Bool = false) {
        guard let controller = self.bridge?.viewController as? KeepAliveBridgeViewController else {
            CAPLog.print("⚡️  桥控制器不是 KeepAliveBridgeViewController，能力令牌未注入")
            return
        }
        controller.applyLocalGatewayCapability(clear ? nil : LocalGateway.capabilityToken())
    }

    // MARK: - 组装返回体

    /// 三个方法共用的返回体。
    ///
    /// `available` / `running` / `lastError` 是与 Android 逐字段对齐的三项
    /// （Android：`statusSnapshot()`，LocalGatewayPlugin.kt:81-87）；
    /// `accepted` 只在 `start` 的**成功**路径出现，同 Android。
    private func payload(accepted: Bool?, available: Bool? = nil, running: Bool? = nil,
                         lastError: String? = nil) -> [String: Any] {
        let snapshot = LocalGateway.snapshot()
        var data: [String: Any] = [
            "available": available ?? snapshot.available,
            "running": running ?? snapshot.running,
            "lastError": lastError ?? currentLastError()
        ]
        if let accepted = accepted {
            data["accepted"] = accepted
        }
        return data
    }

    // MARK: - lastError 落盘

    private func currentLastError() -> String {
        UserDefaults.standard.string(forKey: LocalGatewayPlugin.lastErrorKey) ?? ""
    }

    private func recordLastError(_ text: String) {
        UserDefaults.standard.set(text, forKey: LocalGatewayPlugin.lastErrorKey)
    }

    private func clearLastError() {
        UserDefaults.standard.removeObject(forKey: LocalGatewayPlugin.lastErrorKey)
    }

    // MARK: - home 解析

    /// 解析数据目录：调用方给了就用，没给就用应用私有的 Application Support。
    ///
    /// 为什么是 `Application Support` 而不是 `Documents`：网关数据是 SQLite +
    /// 配置 + 日志，属于「应用自己用的数据」而不是「用户可见的文件」。
    /// Documents 在 iOS 上会被「文件」App 暴露、并默认进 iCloud 备份，
    /// 一个几百 MB 的网关库放进去会让用户备份体积莫名膨胀。
    /// 它对应 Android 的 `context.filesDir`（同样是私有、不进媒体库）。
    /// A2A-MOBILE-WEBUI-FIX：App bundle 里的 web 静态目录（`public/`，Capacitor webDir）。
    /// 不存在时返回空串（服务端退回只跑 API）。
    private static func defaultUiDir() -> String {
        let dir = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true)
        guard let dir else { return "" }
        return dir.path
    }

    private static func resolveHome(_ requested: String?) -> String {
        let trimmed = (requested ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }

        let fileManager = FileManager.default
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())

        let home = base.appendingPathComponent(defaultsPrefix, isDirectory: true)
        // native 侧也会 create_dir_all，但先在这里建好能给出更准确的失败位置：
        // 沙箱权限问题应当在 Swift 侧就暴露，而不是让 60 秒的就绪等待超时。
        try? fileManager.createDirectory(at: home, withIntermediateDirectories: true)

        return home.path
    }
}

// MARK: - 注册
//
// 注册动作在 `AppDelegate.swift` 的 `KeepAliveBridgeViewController.capacitorDidLoad()` 里，
// 与 KeepAlive 并列（那一处是 Capacitor 唯一认的注册点，也是唯一的 rootViewController）。
//
// 这里原本有一个 `LocalGatewayBridgeViewController: KeepAliveBridgeViewController`，
// 注释写着「把根视图换成它即可启用」。它确实编译得过，但**从来没有被装成根视图**：
// `KeepAliveSceneDelegate` 装的一直是父类。于是插件恒为未注册，JS 侧
// `Capacitor.isPluginAvailable('LocalGateway')` 恒为 false —— 首屏「用本机网关」
// 永远点不动，且与 `libagent2api_server.a` 有没有链上无关。该类已删除，
// 避免「改一行就能启用」的错觉再次出现。
