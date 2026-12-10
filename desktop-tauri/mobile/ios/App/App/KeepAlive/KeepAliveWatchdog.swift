// SPDX-License-Identifier: AGPL-3.0-only
//
//  KeepAliveWatchdog.swift — 原生层看门狗 + 网关心跳
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  职责（不含 UI、不含定位、不含存储）：
//    1. 5s 一 tick 检查 AudioKeeper.isPlaying，掉线就 rearm（音频中断的最后一道兜底）；
//    2. 每 30s 向网关发一次心跳 `GET {gatewayBase}/health?probe=&seq=&bg=&th=&bat=&`，
//       8s 超时，成败都记进 KeepAliveState；
//    3. 维护常驻等级并对外暴露一行 `summary` 供 UI 展示。
//
//  为什么放在原生层：WKWebView 在后台会被冻结，JS 定时器与 fetch 都不可靠；
//  心跳与自愈必须走 DispatchSourceTimer + URLSession，与 WebView 生命周期无关。
//

import Foundation
import UIKit

final class KeepAliveWatchdog {

    static let shared = KeepAliveWatchdog()

    /// 与 Info.plist 的 BGTaskSchedulerPermittedIdentifiers 逐字一致（S5 壳负责注册）。
    static let refreshTaskIdentifier = "com.agent2api.mobile.refresh"
    static let processingTaskIdentifier = "com.agent2api.mobile.processing"

    struct Configuration {
        /// 网关根地址，例如 http://192.168.1.10:3065（不带尾斜杠也行）。
        var gatewayBase: URL
        /// 安装标识，由 S5 壳生成并持久化（容器内加密文件 / Keychain 均可）。
        var installId: String
        /// watchdog tick 间隔（秒）。
        var tick: TimeInterval = 5
        /// 心跳间隔（秒）。
        var heartbeat: TimeInterval = 30
        /// 心跳超时（秒）。
        var timeout: TimeInterval = 8
    }

    /// 供 UI 直接读取的常驻状态。
    let state = KeepAliveState()

    private let audio = AudioKeeper.shared
    private let queue = DispatchQueue(label: "com.agent2api.mobile.keepalive.watchdog")
    private var config: Configuration?
    private var timer: DispatchSourceTimer?
    private var session: URLSession?
    private var heartbeatInFlight = false
    /// A2A-PLATFORM KEEPALIVE-IMPL：心跳发起时刻。回调丢失时用它复位，
    /// 否则 heartbeatInFlight 永久为 true，心跳静默停摆且不报错。
    private var heartbeatStartedAt: Date?
    private var lastAttemptAt: Date?

    private init() {}

    // MARK: - 对外

    /// 一行人类可读状态，例：`音频常驻 · 连续 3h12m · 上次心跳 12s 前`。
    var summary: String {
        state.summary()
    }

    var isAudioPlaying: Bool {
        audio.isPlaying
    }

    /// 启动 watchdog 并同时拉起音频常驻。可重复调用（已在跑时只更新配置）。
    func start(gatewayBase: URL, installId: String, audioEnabled: Bool = true) {
        queue.sync {
            config = Configuration(gatewayBase: gatewayBase, installId: installId)
            guard timer == nil else { return }
            state.reset()
            lastAttemptAt = nil
            if session == nil {
                session = KeepAliveWatchdog.makeSession(timeout: config?.timeout ?? 8)
            }
            let source = DispatchSource.makeTimerSource(queue: queue)
            source.schedule(deadline: .now() + 1.0,
                            repeating: config?.tick ?? 5,
                            leeway: .milliseconds(300))
            source.setEventHandler { [weak self] in
                self?.tick()
            }
            source.resume()
            timer = source
        }
        if audioEnabled {
            audio.start()
        } else {
            audio.stopForUserOptOut()
        }
    }

    /// 停止 watchdog。不动音频会话：那是 AudioKeeper 的事，避免这里误 deactivate。
    func stop() {
        queue.sync {
            timer?.cancel()
            timer = nil
            session?.invalidateAndCancel()
            session = nil
            heartbeatInFlight = false
            lastAttemptAt = nil
        }
    }

    /// 停止 watchdog；`stopAudio == true` 时同时关闭音频常驻（仅用户在设置里关掉保活时用）。
    func shutdown(stopAudio: Bool = false) {
        stop()
        if stopAudio { audio.stopForUserOptOut() }
    }

    /// App 进前台（S5 壳在 `applicationDidBecomeActive` / `willEnterForeground` 里调）。
    func bringToForeground() {
        queue.async { [weak self] in
            self?.state.bringToForeground()
        }
    }

    /// App 进后台（S5 壳在 `applicationDidEnterBackground` 里调）。
    /// 这里顺手把心跳计时清零，退到后台 5s 内就会发一次带真实 `bg` 的探针。
    func bringToBackground() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.state.sendToBackground()
            self.lastAttemptAt = nil
        }
        audio.rearm(reason: "enter background")
    }

    /// 增强常驻（显著位置变化）开关，仅记账；真正申请 Always 授权由 S5 壳做。
    func setEnhancedResidency(_ enabled: Bool) {
        queue.async { [weak self] in
            self?.state.setEnhanced(enabled)
        }
    }

    // MARK: - WebView 低内存事件（A2A-PLATFORM IOS-WEBVIEW-RESILIENCE）

    /// WebContent 进程被系统回收后由桥控制器上报。走 watchdog 的串行队列，与 tick 里的
    /// 状态读写同一个串行域，避免在别的线程直接碰 `state` 造成读写交错。
    /// watchdog 没启动（off 档 / 未配网关）时照样记账 —— 这两个计数是给白屏排查用的，
    /// 与「有没有在常驻」无关。
    func noteWebContentProcessTerminated() {
        queue.async { [weak self] in
            self?.state.noteWebContentRestart()
        }
    }

    /// 系统内存警告。同上，只记账。
    func noteMemoryWarning() {
        queue.async { [weak self] in
            self?.state.noteMemoryWarning()
        }
    }

    // MARK: - tick

    private func tick() {
        guard let config = config else { return }
        let now = Date()

        let playing = audio.isPlaying
        state.noteAudio(playing: playing, now: now)
        if !playing {
            audio.rearm(reason: "watchdog tick: isPlaying=false")
        }

        if heartbeatInFlight {
            if let started = heartbeatStartedAt,
               now.timeIntervalSince(started) > config.timeout * 2 {
                heartbeatInFlight = false
                heartbeatStartedAt = nil
                state.recordHeartbeat(ok: false, error: "心跳超时未回调（已复位）", now: now)
            } else {
                return
            }
        }
        if let last = lastAttemptAt, now.timeIntervalSince(last) < config.heartbeat { return }
        scheduleHeartbeat(config: config, now: now)
    }

    private func scheduleHeartbeat(config: Configuration, now: Date) {
        heartbeatInFlight = true
        heartbeatStartedAt = now
        lastAttemptAt = now
        let seq = state.nextSequence()
        onMain { [weak self] in
            guard let self = self else { return }
            let probe = Probe.current()
            self.queue.async {
                self.sendHeartbeat(config: config, seq: seq, probe: probe)
            }
        }
    }

    private func sendHeartbeat(config: Configuration, seq: Int, probe: Probe) {
        guard let session = session,
              let url = KeepAliveWatchdog.heartbeatURL(base: config.gatewayBase,
                                                       installId: config.installId,
                                                       seq: seq,
                                                       probe: probe) else {
            heartbeatInFlight = false
            heartbeatStartedAt = nil
            state.recordHeartbeat(ok: false, error: "心跳 URL 构造失败", now: Date())
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = config.timeout
        request.cachePolicy = .reloadIgnoringLocalCacheData

        let began = Date()
        let task = session.dataTask(with: request) { [weak self] _, response, error in
            guard let self = self else { return }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            let ok = (error == nil) && (200..<300).contains(code)
            let elapsed = Int(Date().timeIntervalSince(began) * 1000)

            let detail: String?
            if ok {
                detail = nil
            } else if let error = error {
                detail = "心跳失败 \(elapsed)ms: \(error.localizedDescription)"
            } else {
                detail = "心跳失败: HTTP \(code)"
            }

            self.queue.async {
                self.heartbeatInFlight = false
                self.heartbeatStartedAt = nil
                self.state.recordHeartbeat(ok: ok, error: detail, now: Date())
            }
        }
        task.resume()
    }

    // MARK: - 心跳 URL

    /// `GET {base}/health?probe=<installId>&seq=<n>&bg=<backgroundTimeRemaining>&th=<thermal>&bat=<level>`
    static func heartbeatURL(base: URL, installId: String, seq: Int, probe: Probe) -> URL? {
        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        var path = components.path
        if path.hasSuffix("/") { path.removeLast() }
        components.path = path + "/health"

        var items = components.queryItems ?? []
        items.append(URLQueryItem(name: "probe", value: installId))
        items.append(URLQueryItem(name: "seq", value: String(seq)))
        items.append(URLQueryItem(name: "bg", value: probe.backgroundText))
        items.append(URLQueryItem(name: "th", value: probe.thermal))
        items.append(URLQueryItem(name: "bat", value: probe.batteryText))
        components.queryItems = items
        return components.url
    }

    // MARK: - 设备快照

    /// 心跳里要带的三项设备状态。`UIApplication` / `UIDevice` 必须在主线程读，
    /// 所以 `current()` 只能从主线程调用（内部会经 `onMain` 跳过去）。
    struct Probe {
        /// 剩余后台时间（秒）。前台或不受限时系统给 `Double.greatestFiniteMagnitude`，记成 "inf"。
        var backgroundRemaining: Double
        /// `ProcessInfo.ThermalState` 文本：nominal / fair / serious / critical。
        var thermal: String
        /// 电池电量 0.0-1.0，未知为 -1。
        var battery: Double

        var backgroundText: String {
            backgroundRemaining >= 1e7 ? "inf" : String(format: "%.1f", backgroundRemaining)
        }

        var batteryText: String {
            String(format: "%.2f", battery)
        }

        static func current() -> Probe {
            if !UIDevice.current.isBatteryMonitoringEnabled {
                // 只在心跳里读电量；开启监控的额外唤醒可以忽略，进程内开一次即可。
                UIDevice.current.isBatteryMonitoringEnabled = true
            }
            return Probe(backgroundRemaining: UIApplication.shared.backgroundTimeRemaining,
                         thermal: KeepAliveWatchdog.thermalText(ProcessInfo.processInfo.thermalState),
                         battery: Double(UIDevice.current.batteryLevel))
        }
    }

    static func thermalText(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }

    // MARK: - 内部工具

    private static func makeSession(timeout: TimeInterval) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = max(timeout, 15)
        configuration.waitsForConnectivity = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = ["User-Agent": "Agent2API-iOS-KeepAlive/1"]
        return URLSession(configuration: configuration)
    }

    /// 主线程上执行（`UIApplication.shared` / `UIDevice.current` 的安全入口），
    /// 已在主线程时直接同步执行，避免多余的一跳。
    private func onMain(_ body: @escaping () -> Void) {
        if Thread.isMainThread {
            body()
        } else {
            DispatchQueue.main.async(execute: body)
        }
    }
}
