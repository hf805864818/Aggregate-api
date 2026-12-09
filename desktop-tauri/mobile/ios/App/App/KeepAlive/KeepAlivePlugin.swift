// SPDX-License-Identifier: AGPL-3.0-only
//
//  KeepAlivePlugin.swift — 保活档位的唯一写方（Capacitor 桥）
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  背景：`keepAliveMode` 之前只有读方（AppDelegate.swift 的 KeepAliveMode.current），
//  没有任何写方，所以 AudioKeeper 永不启动。本插件补上写方，JS 侧一行即可开档：
//
//      const KeepAlive = registerPlugin('KeepAlive')
//      if (Capacitor.isPluginAvailable('KeepAlive')) await KeepAlive.setMode({ mode: 'audio' })
//
//  三个方法：
//    setMode({mode})  off / audio 二选一，落 UserDefaults，并按档位起停 AudioKeeper
//    getMode()        读当前档位，缺省 off
//    status()         档位 + 音频是否真在播 + 最近一次错误 + watchdog 一行摘要
//
//  注册方式与 ImageSaverPlugin.swift:4-10 逐字同构（不臆造宏）：
//    @objc(KeepAlivePlugin) public class KeepAlivePlugin: CAPPlugin, CAPBridgedPlugin
//    identifier / jsName / pluginMethods（CAPPluginMethod + CAPPluginReturnPromise）
//    方法体是 @objc func xxx(_ call: CAPPluginCall)，Capacitor 用 selector 派发，参数标签必须省略。
//  挂载点：AppDelegate.swift 的 KeepAliveBridgeViewController.capacitorDidLoad()。
//    Capacitor 8.5.3 的注册入口只有 CAPBridgeViewController.capacitorDidLoad()
//    （CAPBridgeViewController.swift:53，在 loadView 内、viewDidLoad → loadWebView 之前）；
//    JSExport.exportJS 用 WKUserContentController.addUserScript 注入插件表，
//    晚于 WebView 导航就赶不上本次页面，JS 侧 isPluginAvailable() 会一直是 false。
//
//  线程：Capacitor 默认在主线程派发插件调用；AudioKeeper / KeepAliveWatchdog 各自持有
//  串行队列并用 queue.sync 收口状态读取，主线程进来不会自锁。
//

import Foundation
import Capacitor

@objc(KeepAlivePlugin)
public class KeepAlivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KeepAlivePlugin"
    public let jsName = "KeepAlive"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    // MARK: - setMode

    /// 写档位并立即生效。只接受 `off` / `audio`，其余值一律 reject，不静默降级。
    /// - audio：先落 UserDefaults，再 AudioKeeper.start()；gatewayBase / installId 齐了顺带拉起 watchdog。
    /// - off：落 UserDefaults 后走 AudioKeeper.stopForUserOptOut() —— 这是唯一会
    ///   setActive(false) 的入口，只允许前台用户显式关档时调用（见 AudioKeeper.swift 文件头约束 1）。
    @objc func setMode(_ call: CAPPluginCall) {
        let requested = call.getString("mode") ?? ""
        let normalized = requested.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        guard let mode = KeepAliveMode(rawValue: normalized) else {
            call.reject("mode 只接受 off / audio，收到：\(requested.isEmpty ? "nil" : requested)", "invalid_mode")
            return
        }

        UserDefaults.standard.set(mode.rawValue, forKey: KeepAliveMode.defaultsKey)

        switch mode {
        case .audio:
            AudioKeeper.shared.start()
            // watchdog 只是心跳与自愈兜底：gatewayBase / installId 缺失时它不启，音频照常常驻。
            // 与 AppDelegate 冷启动走同一个解析函数，避免两处各写一套键。
            KeepAliveBootstrap.startWatchdogIfConfigured(audioEnabled: true)
        case .off:
            AudioKeeper.shared.stopForUserOptOut()
        }

        call.resolve(["mode": mode.rawValue])
    }

    // MARK: - getMode

    /// 读当前档位。键不存在 / 值越界时回落 `off`（KeepAliveMode.current 的既定语义）。
    @objc func getMode(_ call: CAPPluginCall) {
        call.resolve(["mode": KeepAliveMode.current.rawValue])
    }

    // MARK: - status

    /// 一行状态 + 三个事实位。`playing` 是「音频真的在播」而不是「档位是 audio」——
    /// 两者不同：档位 audio 但会话被系统打断时 playing 为 false，watchdog 会 rearm。
    @objc func status(_ call: CAPPluginCall) {
        let keeper = AudioKeeper.shared

        var payload: PluginCallResultData = [
            "mode": KeepAliveMode.current.rawValue,
            "playing": keeper.isPlaying,
            "summary": KeepAliveWatchdog.shared.summary
        ]
        // summary 取的是 KeepAliveWatchdog.shared.summary：它内部转调
        // KeepAliveState.summary()（KeepAliveWatchdog.swift:59-61）。KeepAliveState 没有
        // shared 单例（由 watchdog 持有），所以不存在 `KeepAliveState.shared.summary` 这个写法。
        if let error = keeper.lastError {
            payload["lastError"] = error
        } else {
            payload["lastError"] = NSNull()
        }

        call.resolve(payload)
    }
}
