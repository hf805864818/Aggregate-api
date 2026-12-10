// SPDX-License-Identifier: AGPL-3.0-only
//
//  KeepAliveState.swift — 常驻等级与心跳汇总
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  只存事实与判定，不发通知、不碰 AVFoundation / UIKit：UI 读 `summary` 直接展示，
//  S5 壳按 `level` 决定是否显示「音频常驻 / 增强常驻 / 降级 / 断开」。
//
//  等级定义（ADR-001「常驻等级」的进程级两档 + 两档异常态）：
//    foreground        前台，不声明任何常驻
//    audioResident     后台 + 音频在播（本骨架默认档）
//    enhancedResident  后台 + 音频在播 + 已开启显著位置变化（可选增强）
//    degraded          后台，音频掉线未超过宽限，或心跳最近一次失败，正在自愈
//    disconnected      后台，音频掉线超过宽限，或网关连续多次不可达
//
//  A2A-PLATFORM IOS-WEBVIEW-RESILIENCE
//  额外记两类 WebView 事实：`webcontent 重启`（WebContent 进程被系统回收后重载）与
//  `内存警告`。它们不是常驻等级的一部分，不进 levelLocked —— 只作为 summary 里的可见计数，
//  用来区分「用户主动刷新」与「系统杀进程后被动重载」，并给白屏排查留下证据。
//  计数不随 reset() 清零：reset 表达的是「常驻状态重新计时」，不是「WebView 历史清零」。

import Foundation

final class KeepAliveState {

    enum Level: String {
        case foreground
        case audioResident
        case enhancedResident
        case degraded
        case disconnected

        var label: String {
            switch self {
            case .foreground: return "前台"
            case .audioResident: return "音频常驻"
            case .enhancedResident: return "增强常驻"
            case .degraded: return "降级"
            case .disconnected: return "断开"
            }
        }
    }

    /// 音频掉线宽限：watchdog 5s 一 tick，正常中断（来电挂断、闹钟弹窗）1s 内就恢复；
    /// 连续掉线超过这个时长还起不来，才判「断开」而不是「降级」。
    static let audioDownGrace: TimeInterval = 120

    /// 心跳连续失败到这个次数判「断开」（30s 一次 → 约 90s 网关不可达）。
    static let heartbeatFailThreshold = 3

    private enum Phase {
        case foreground
        case background
    }

    private let lock = NSLock()
    private var phase: Phase = .foreground
    private var enhanced = false
    private var audioPlaying = false
    private var audioDownSince: Date?
    private var audioFails = 0
    private var heartbeatOK: Bool?
    private var heartbeatFails = 0
    private var heartbeatAt: Date?
    private var residentSince: Date
    private var errorText: String?
    private var seq = 0
    /// WebContent 进程被回收后重载的次数（A2A-PLATFORM IOS-WEBVIEW-RESILIENCE）。
    private var webContentRestarts = 0
    /// 最近一次 WebContent 重启时刻，用于 summary 里给「最近多久前」。
    private var lastWebContentRestartAt: Date?
    /// 系统内存警告次数。
    private var memoryWarnings = 0

    init(now: Date = Date()) {
        residentSince = now
    }

    // MARK: - 只读快照

    var level: Level {
        lock.lock()
        defer { lock.unlock() }
        return levelLocked(now: Date())
    }

    /// 最近一次失败原因（音频或心跳，后写的覆盖先写的）。
    var lastError: String? {
        lock.lock()
        defer { lock.unlock() }
        return errorText
    }

    /// 最近一次心跳时间（成功或失败都算）。
    var lastHeartbeatAt: Date? {
        lock.lock()
        defer { lock.unlock() }
        return heartbeatAt
    }

    /// 已发出的心跳序号，网关侧用它判断探针连续性。
    var heartbeatSequence: Int {
        lock.lock()
        defer { lock.unlock() }
        return seq
    }

    /// WebContent 重启次数 + 最近一次时刻（A2A-PLATFORM IOS-WEBVIEW-RESILIENCE）。
    var webContentRestartSnapshot: (count: Int, lastAt: Date?) {
        lock.lock()
        defer { lock.unlock() }
        return (webContentRestarts, lastWebContentRestartAt)
    }

    /// 系统内存警告次数。
    var memoryWarningCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return memoryWarnings
    }

    // MARK: - 状态迁移

    func reset(now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        phase = .foreground
        enhanced = false
        audioPlaying = false
        audioDownSince = nil
        audioFails = 0
        heartbeatOK = nil
        heartbeatFails = 0
        heartbeatAt = nil
        residentSince = now
        errorText = nil
        seq = 0
    }

    func bringToForeground(now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        phase = .foreground
        residentSince = now
    }

    func sendToBackground(now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        if phase == .foreground { residentSince = now }
        phase = .background
    }

    /// 显著位置变化（增强常驻）开关。是否真的申请定位由 S5 壳决定，这里只记账。
    func setEnhanced(_ on: Bool) {
        lock.lock()
        defer { lock.unlock() }
        enhanced = on
    }

    /// 每次 watchdog tick 上报音频是否在播。
    func noteAudio(playing: Bool, now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        audioPlaying = playing
        if playing {
            audioDownSince = nil
            audioFails = 0
        } else {
            audioFails += 1
            if audioDownSince == nil { audioDownSince = now }
        }
    }

    /// 心跳序号（单调递增）。
    func nextSequence() -> Int {
        lock.lock()
        defer { lock.unlock() }
        seq += 1
        return seq
    }

    func recordHeartbeat(ok: Bool, error: String?, now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        heartbeatAt = now
        heartbeatOK = ok
        if ok {
            heartbeatFails = 0
        } else {
            heartbeatFails += 1
            if let error = error { errorText = error }
        }
    }

    /// WebContent 进程被回收：计数 + 记时刻。**不**动 level / errorText ——
    /// 这是 WebView 的事件，不是保活链的失败，混进 errorText 会让「断开」的判据变浑。
    func noteWebContentRestart(now: Date = Date()) {
        lock.lock()
        defer { lock.unlock() }
        webContentRestarts += 1
        lastWebContentRestartAt = now
    }

    /// 系统内存警告：只计数。
    func noteMemoryWarning() {
        lock.lock()
        defer { lock.unlock() }
        memoryWarnings += 1
    }

    // MARK: - 汇总文本

    /// 一行人类可读状态，例：`音频常驻 · 连续 3h12m · 上次心跳 12s 前`。
    func summary(now: Date = Date()) -> String {
        lock.lock()
        let level = levelLocked(now: now)
        let since = residentSince
        let heartbeat = heartbeatAt
        let heartbeatWasOK = heartbeatOK
        let fails = heartbeatFails
        let audioFailStreak = audioFails
        let lastErr = errorText
        let restarts = webContentRestarts
        let lastRestart = lastWebContentRestartAt
        let warnings = memoryWarnings
        lock.unlock()

        var parts: [String] = [level.label]

        switch level {
        case .foreground:
            break
        case .degraded:
            if audioFailStreak > 0 {
                parts[0] = Level.degraded.label + "（音频重连中）"
            } else {
                parts[0] = Level.degraded.label + "（心跳异常）"
            }
            parts.append("连续 " + KeepAliveState.durationText(now.timeIntervalSince(since)))
        case .audioResident, .enhancedResident, .disconnected:
            parts.append("连续 " + KeepAliveState.durationText(now.timeIntervalSince(since)))
        }

        if let heartbeat = heartbeat {
            let ago = KeepAliveState.durationText(now.timeIntervalSince(heartbeat))
            parts.append(heartbeatWasOK == true ? "上次心跳 \(ago) 前" : "上次心跳失败 \(ago) 前")
        } else {
            parts.append("尚未心跳")
        }

        if level == .disconnected {
            if fails >= KeepAliveState.heartbeatFailThreshold {
                parts.append("网关连续 \(fails) 次不可达")
            }
            if let lastErr = lastErr { parts.append(lastErr) }
        }

        // A2A-PLATFORM IOS-WEBVIEW-RESILIENCE
        // 有才显示：没被系统杀过进程时，summary 与改动前逐字相同。
        if restarts > 0 {
            var segment = "webcontent 重启 \(restarts) 次"
            if let lastRestart = lastRestart {
                let ago = KeepAliveState.durationText(now.timeIntervalSince(lastRestart))
                segment += "（最近 \(ago) 前）"
            }
            parts.append(segment)
        }
        if warnings > 0 {
            parts.append("内存警告 \(warnings) 次")
        }

        return parts.joined(separator: " · ")
    }

    // MARK: - 内部

    private func levelLocked(now: Date) -> Level {
        if phase == .foreground { return .foreground }
        if heartbeatFails >= KeepAliveState.heartbeatFailThreshold { return .disconnected }
        if let down = audioDownSince, now.timeIntervalSince(down) >= KeepAliveState.audioDownGrace {
            return .disconnected
        }
        if !audioPlaying { return .degraded }
        if heartbeatOK == false { return .degraded }
        return enhanced ? .enhancedResident : .audioResident
    }

    /// `3h12m` / `12m` / `12s`。用于「连续」与「多久以前」两处，单位不混。
    static func durationText(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite else { return "—" }
        let clamped = min(max(seconds, 0), 1e9)   // 先钳制再转 Int，避免异常输入把转换打崩
        let total = Int(clamped.rounded())
        if total < 60 { return "\(total)s" }
        if total < 3600 { return "\(total / 60)m" }
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        return "\(hours)h\(minutes)m"
    }
}
