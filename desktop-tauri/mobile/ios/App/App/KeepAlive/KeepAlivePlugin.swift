// SPDX-License-Identifier: AGPL-3.0-only
//
//  KeepAlivePlugin.swift — 保活档位与网关配置的写方（Capacitor 桥）
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  背景：`keepAliveMode` 之前只有读方（AppDelegate.swift 的 KeepAliveMode.current），
//  没有任何写方，所以 AudioKeeper 永不启动；`gatewayBase` / `installId` 也只有读方
//  （AppDelegate.swift 的 KeepAliveBootstrap.resolveGateway），JS 侧没有任何办法把
//  网关地址落盘，watchdog 心跳因此永远起不来。本插件补上这两组写方：
//
//      const KeepAlive = registerPlugin('KeepAlive')
//      if (Capacitor.isPluginAvailable('KeepAlive')) {
//        await KeepAlive.setGateway({ gatewayUrl: 'http://192.168.1.10:3065' })
//        await KeepAlive.setMode({ mode: 'audio' })
//      }
//
//  四个方法：
//    setMode({mode})                      off / audio 二选一，落 UserDefaults，并按档位起停 AudioKeeper
//    setGateway({gatewayUrl, installId})  校验后落 gatewayBase / installId；audio 档下立刻拉起心跳
//    getMode()                            读当前档位，缺省 off
//    status()                             档位 + 音频是否真在播 + 最近一次错误 + watchdog 一行摘要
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
import UIKit
import Capacitor

@objc(KeepAlivePlugin)
public class KeepAlivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KeepAlivePlugin"
    public let jsName = "KeepAlive"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setGateway", returnType: CAPPluginReturnPromise),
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

    // MARK: - setGateway

    /// 写入网关根地址与安装 ID，audio 档下立刻让心跳跑起来（不用等下一次冷启动）。
    ///
    /// 入参：
    /// - `gatewayUrl`：必填。只接受 http / https 且必须带 host，否则 `reject("invalid_gateway")`
    ///   —— 判据与 AppDelegate.KeepAliveBootstrap.resolveGateway 完全一致，两边不能各判一套：
    ///   这里放行的值冷启动必须读得回来，这里拒绝的值也不该出现在 UserDefaults 里。
    /// - `installId`：可选。取值顺序 入参 → 已落盘值 → identifierForVendor → 新 UUID。
    ///
    /// 落盘键名与 KeepAliveBootstrap 共用同一组常量（`gatewayBase` / `installId`），
    /// 不另起键名：冷启动那条路径读的就是这里写下的值。
    @objc func setGateway(_ call: CAPPluginCall) {
        let raw = call.getString("gatewayUrl") ?? ""

        guard let normalized = KeepAlivePlugin.normalizeGateway(raw) else {
            call.reject("gatewayUrl 只接受 http/https 且必须带 host，收到：\(raw.isEmpty ? "nil" : raw)",
                        "invalid_gateway")
            return
        }

        let installId = KeepAlivePlugin.resolveInstallId(call.getString("installId"))

        let defaults = UserDefaults.standard
        defaults.set(normalized.text, forKey: KeepAliveBootstrap.gatewayBaseKey)
        defaults.set(installId, forKey: KeepAliveBootstrap.installIdKey)

        // 只有档位已经是 audio 才拉心跳：off 档照样落盘，但不偷偷开工 —— 档位语义仍是
        // 「用户/JS 显式开了常驻」。start() 可重复调用（KeepAliveWatchdog.swift:68-92），
        // 已在跑时只把 config 更新成新地址，下一次 tick 就按新 gatewayBase 打心跳。
        if KeepAliveMode.current == .audio {
            KeepAliveWatchdog.shared.start(gatewayBase: normalized.url,
                                           installId: installId,
                                           audioEnabled: true)
        }

        call.resolve([
            "gatewayBase": normalized.text,
            "installId": installId
        ])
    }

    // MARK: - getMode

    /// 读当前档位。键不存在 / 值越界时回落 `off`（KeepAliveMode.current 的既定语义）。
    /// `gatewayBaseConfigured` 是给 JS 的单一事实位：网关留空时它就不该去开 audio 档。
    @objc func getMode(_ call: CAPPluginCall) {
        call.resolve([
            "mode": KeepAliveMode.current.rawValue,
            "gatewayBaseConfigured": KeepAlivePlugin.gatewayBaseConfigured
        ])
    }

    // MARK: - status

    /// 一行状态 + 若干事实位。`playing` 是「音频真的在播」而不是「档位是 audio」——
    /// 两者不同：档位 audio 但会话被系统打断时 playing 为 false，watchdog 会 rearm。
    @objc func status(_ call: CAPPluginCall) {
        let keeper = AudioKeeper.shared

        var payload: PluginCallResultData = [
            "mode": KeepAliveMode.current.rawValue,
            "playing": keeper.isPlaying,
            "gatewayBaseConfigured": KeepAlivePlugin.gatewayBaseConfigured,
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

    // MARK: - 网关参数解析

    /// `gatewayBase` 是否已落盘且非空。只读键、不校验格式 —— 不合格的值写不进来，
    /// 因为 setGateway 先校验再落盘；格式判据只有 setGateway 一处，别在两处各写一份。
    private static var gatewayBaseConfigured: Bool {
        KeepAlivePlugin.trimmed(UserDefaults.standard.string(forKey: KeepAliveBootstrap.gatewayBaseKey)) != nil
    }

    /// 校验 + 规范化 gatewayUrl，返回 nil 即 `invalid_gateway`。
    ///
    /// 校验三条（与 AppDelegate.swift:35-46 同一组条件）：非空、scheme 为 http/https、host 非空。
    /// 规范化两件：scheme 转小写；去掉尾部 `/` —— 心跳地址由
    /// `KeepAliveWatchdog.heartbeatURL`（KeepAliveWatchdog.swift:222-236）拼成 `{base}/health`，
    /// 落盘值带尾斜杠会让两边看到的字符串不同形，排查时对不上。
    static func normalizeGateway(_ raw: String) -> (text: String, url: URL)? {
        guard let trimmed = KeepAlivePlugin.trimmed(raw),
              var components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host, !host.isEmpty else {
            return nil
        }

        components.scheme = scheme

        var path = components.path
        while path.hasSuffix("/") { path.removeLast() }
        components.path = path

        guard let url = components.url else { return nil }

        var text = url.absoluteString
        while text.hasSuffix("/") { text.removeLast() }
        return (text, url)
    }

    /// installId 的取值顺序：入参 → 已落盘 → identifierForVendor → 新 UUID。
    /// UUID 那一步放最后：它每个进程都不一样，一旦落盘不稳，网关侧就数不清设备数。
    /// 落盘后下次调用命中第二步，所以正常只会生成一次。
    private static func resolveInstallId(_ provided: String?) -> String {
        if let value = KeepAlivePlugin.trimmed(provided) { return value }
        if let stored = KeepAlivePlugin.trimmed(UserDefaults.standard.string(forKey: KeepAliveBootstrap.installIdKey)) {
            return stored
        }
        // identifierForVendor 在同一 vendor 的 App 全删后仍可能为 nil（AppDelegate.swift:54-57 同款兜底）。
        if let vendor = KeepAlivePlugin.trimmed(UIDevice.current.identifierForVendor?.uuidString) {
            return vendor
        }
        return UUID().uuidString
    }

    private static func trimmed(_ value: String?) -> String? {
        guard let value = value else { return nil }
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }
}
