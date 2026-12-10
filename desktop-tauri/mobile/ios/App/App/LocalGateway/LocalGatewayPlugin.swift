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
//  ## 注册点（唯一需要工程外一行改动的地方）
//
//  Capacitor 的插件必须在 WebView 开始导航**之前**注册，否则 JS 侧
//  `Capacitor.isPluginAvailable('LocalGateway')` 恒为 false —— 这一点在本仓库
//  `AppDelegate.swift:136-142` 的注释里有同样的结论与代码依据（`JSExport.exportJS`
//  → `WKUserContentController.addUserScript`）。
//
//  现有链是 AppDelegate → KeepAliveSceneDelegate → KeepAliveBridgeViewController
//  （`AppDelegate.swift:147-167`），注册动作写在它的 `capacitorDidLoad()` 里。
//  本文件末尾给出的 `LocalGatewayBridgeViewController` 就是往这条链上再加一环，
//  但**把它装成根视图需要在 AppDelegate.swift 里换一个类名**（一行）。那一步
//  不在本文件的改动范围内，见 README 第 6 节。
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
        let ui = (call.getString("ui") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        // 阻塞调用，必须离开主线程。闭包同时强引用 call 与 self：CAPPluginCall 因此
        // 活到 resolve 那一刻，插件实例由 bridge 持有，也不存在提前释放 —— 于是
        // promise 一定会被 resolve 或 reject，不会挂死。
        LocalGatewayPlugin.gatewayQueue.async {
            let result = LocalGateway.start(home: home, ui: ui, port: port)

            DispatchQueue.main.async {
                switch result {
                case .success(let snapshot):
                    self.clearLastError()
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
                call.resolve(self.payload(accepted: nil))
            }
        }
    }

    // MARK: - status

    /// 只读快照。不阻塞，主线程直接答。
    @objc func status(_ call: CAPPluginCall) {
        call.resolve(payload(accepted: nil))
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

// MARK: - 注册链

/// 把 `LocalGatewayPlugin` 挂到 Capacitor 注册链上。
///
/// Capacitor 只认 `CAPBridgeViewController.capacitorDidLoad()` 这一个注册点
/// （`AppDelegate.swift:136-152` 有完整依据），而当前的根视图控制器是
/// `KeepAliveBridgeViewController`。这里再派生一层，`super` 保证
/// ImageSaver / ExternalUrl / KeepAlive 的注册一个不少。
///
/// **启用方式（一行，不在本文件范围内）**：`AppDelegate.swift` 的
/// `KeepAliveSceneDelegate.scene(_:willConnectTo:options:)` 里把
/// `KeepAliveBridgeViewController()` 换成 `LocalGatewayBridgeViewController()`。
/// 不换也不影响编译，只是 JS 侧 `Capacitor.isPluginAvailable('LocalGateway')`
/// 会一直是 false。
final class LocalGatewayBridgeViewController: KeepAliveBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(LocalGatewayPlugin())
    }
}
