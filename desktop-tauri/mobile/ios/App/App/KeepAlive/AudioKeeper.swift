// SPDX-License-Identifier: AGPL-3.0-only
//
//  AudioKeeper.swift — 音频常驻（iOS 签名安装的默认保活档）
//  Agent2API · iOS 后台保活骨架（platform/ios/KeepAlive/README.md）
//
//  做法：AVAudioSession(.playback, options: [.mixWithOthers]) + 循环播放 1 秒全零 WAV，
//  把进程钉在 `UIBackgroundModes: audio` 上。无声、可后台、能被系统长期调度。
//
//  两条不能破的约束：
//    1. 后台路径永不 `setActive(false)`。一旦 deactivate，audio 后台模式立刻失效，
//       进程会在几秒内被挂起，watchdog 再 rearm 也拉不回来。
//       `stopForUserOptOut()` 是唯一会 deactivate 的入口，且只允许前台、用户显式关档时调用。
//    2. 中断后必须自己重连：系统不会替我们恢复播放，interruption / routeChange /
//       mediaServicesWereReset 三条通知 + watchdog 5s 轮询是全部入口。
//
//  自洽约束：只用 AVFoundation + Foundation，不引用仓库外类型，不依赖第三方库。
//

import AVFoundation
import Foundation

final class AudioKeeper {

    /// 全进程唯一实例：两个 AVAudioPlayer 抢同一个会话只会互相踩。
    static let shared = AudioKeeper()

    // MARK: - 可调参数

    /// 循环片段的时长（秒）。1s 足够，`numberOfLoops = -1` 会无缝循环。
    static let tickSeconds: Double = 1.0

    /// 采样率。8kHz 单声道 16bit = 每秒 16KB 全零数据，对 CPU / 内存都近乎零成本。
    static let sampleRate: Int = 8000

    /// 重连指数退避起点（秒）。
    static let baseBackoff: Double = 1.0

    /// 重连指数退避上限（秒）。
    static let maxBackoff: Double = 60.0

    /// 播放音量。默认 0.0（完全静音）。
    ///
    /// 兜底方案：个别 iOS 版本在「音量恒为 0」时会把这次播放判定成无实际音频输出，
    /// 进程照样在后台被挂起。若 8 小时探针发现被提前回收，把本值改成 0.02
    /// （约 -34 dBFS，安静房间贴耳才可能听到极轻底噪），仍不行再试 0.05。
    /// 实测方法见 README「验证方法」：锁屏 8h 探针 + 主机侧日志查 jetsam / 0xdead10cc /
    /// EXC_RESOURCE + 网关 `/health?probe=` 的 seq 连续性。
    ///
    /// 只在 `start()` 之前设置；运行中改它要重建 player（`rearm(reason:)` 不会重建）。
    var playbackVolume: Float = 0.0

    // MARK: - 内部状态

    private let queue = DispatchQueue(label: "com.agent2api.mobile.keepalive.audio")
    private let queueKey = DispatchSpecificKey<UInt8>()
    private var player: AVAudioPlayer?
    private var observers: [NSObjectProtocol] = []
    private var rearmWork: DispatchWorkItem?
    private var rearmAttempt = 0
    private var sessionActive = false
    /// 用户档位是否允许保活（三档里的「关」= false）。
    /// A2A-PLATFORM KEEPALIVE-IMPL：没有这一位时，用户关档后任何系统通知都会把它拉起来。
    private var enabled = false
    private var lastErrorText: String?

    private init() {
        queue.setSpecific(key: queueKey, value: 1)
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        rearmWork?.cancel()
    }

    // MARK: - 对外只读状态

    /// 当前是否真的在播 —— 后台常驻的唯一判据（会话激活但没播不算常驻）。
    var isPlaying: Bool {
        onQueue { isPlayingLocked() }
    }

    /// 最近一次失败原因，成功后清空。
    var lastError: String? {
        onQueue { lastErrorText }
    }

    // MARK: - 生命周期

    /// 打开音频常驻，可重复调用（幂等）。
    func start() {
        onQueue {
            enabled = true
            installObserversIfNeeded()
            activateSession()
            _ = ensurePlaying()
        }
    }

    /// 掉线后的重连入口：先原地重试一次，失败按 1,2,4…（上限 60s）指数退避，
    /// 成功后计数归零。可被 watchdog / 通知回调高频调用，内部自己去重。
    func rearm(reason: String = "unspecified") {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.rearmIfNeeded(reason: reason)
        }
    }

    /// 用户显式关闭保活（三档里的「关」）：停播并释放音频会话。
    ///
    /// 只允许在前台、由用户操作触发。后台任何路径（中断回调、路由变化、watchdog、
    /// 媒体服务重置）都不许调到这里 —— 见文件头约束 1。
    func stopForUserOptOut() {
        onQueue {
            enabled = false
            removeObservers()
            rearmWork?.cancel()
            rearmWork = nil
            rearmAttempt = 0
            player?.stop()
            player = nil
            guard sessionActive else { return }
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
            } catch {
                lastErrorText = "setActive(false) 失败: \(error.localizedDescription)"
            }
            sessionActive = false
        }
    }

    // MARK: - 会话与播放器

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            // .playback + .mixWithOthers：后台可播，且不打断用户正在听的其他 App。
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])

            if #available(iOS 14.5, *) {
                // 系统提示音（部分弹窗 / 提醒）默认会打断播放。关掉它只是降低中断概率，
                // 失败也不致命：还有 interruption 回调 + watchdog 兜底。
                try? session.setPrefersNoInterruptionsFromSystemAlerts(true)
            }

            if #available(iOS 17.0, *) {
                // 默认值是 false：拔耳机 / 蓝牙断开时系统不当作 interruption，
                // 只给一次 routeChange(oldDeviceUnavailable)，部分版本连这个回调都不给，
                // 表现就是「静默停播 + 无回调」，只能等 watchdog 5s 轮询才发现。
                // 置 true 让系统在路由断开时补一次 interruption，rearm 立刻就能跑。
                try? session.setPrefersInterruptionOnRouteDisconnect(true)
            }

            try session.setActive(true)
            sessionActive = true
            lastErrorText = nil
        } catch {
            sessionActive = false
            lastErrorText = "AVAudioSession 激活失败: \(error.localizedDescription)"
        }
    }

    private func makePlayer() -> AVAudioPlayer? {
        do {
            let wav = SilentWav.mono(seconds: AudioKeeper.tickSeconds, sampleRate: AudioKeeper.sampleRate)
            let player = try AVAudioPlayer(data: wav)
            player.numberOfLoops = -1      // 无限循环
            player.volume = playbackVolume // 默认 0.0，兜底方案见属性注释
            _ = player.prepareToPlay()
            return player
        } catch {
            lastErrorText = "AVAudioPlayer 初始化失败: \(error.localizedDescription)"
            return nil
        }
    }

    private func isPlayingLocked() -> Bool {
        guard let player = player else { return false }
        return sessionActive && player.isPlaying
    }

    @discardableResult
    private func ensurePlaying() -> Bool {
        guard enabled else { return false }
        if !sessionActive { activateSession() }
        if player == nil { player = makePlayer() }
        guard let player = player else {
            if lastErrorText == nil { lastErrorText = "AVAudioPlayer 不可用" }
            return false
        }
        if player.isPlaying {
            rearmAttempt = 0
            return true
        }
        if player.play() {
            rearmAttempt = 0
            rearmWork?.cancel()
            rearmWork = nil
            lastErrorText = nil
            return true
        }
        lastErrorText = "player.play() 返回 false"
        return false
    }

    // MARK: - 重连与退避

    private func rearmIfNeeded(reason: String) {
        guard enabled else { return }
        // 先原地试一次：来电挂断、闹钟弹窗结束后，播放通常立刻就能恢复。
        if ensurePlaying() { return }
        if rearmWork == nil {
            lastErrorText = (lastErrorText ?? "播放中断") + "（rearm: \(reason)）"
            scheduleRetry(reason: reason)
        }
    }

    private func scheduleRetry(reason: String) {
        rearmAttempt += 1
        let exponent = min(rearmAttempt - 1, 6)   // 1,2,4,8,16,32,64
        let delay = min(AudioKeeper.maxBackoff, AudioKeeper.baseBackoff * Double(1 << exponent))
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.rearmWork = nil
            if self.ensurePlaying() { return }
            if self.rearmAttempt < 32 {          // 计数封顶，避免无限增长
                self.scheduleRetry(reason: reason)
            }
        }
        rearmWork = work
        queue.asyncAfter(deadline: .now() + delay, execute: work)
    }

    // MARK: - 系统通知

    private func installObserversIfNeeded() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default

        // 来电 / 闹钟 / 其他 App 抢占音频会话
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification,
                                            object: nil,
                                            queue: nil) { [weak self] note in
            guard let self = self else { return }
            self.queue.async { self.handleInterruption(note) }
        })

        // 拔耳机 / 蓝牙断开 / 路由切换
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification,
                                            object: nil,
                                            queue: nil) { [weak self] note in
            guard let self = self else { return }
            self.queue.async { self.handleRouteChange(note) }
        })

        // 媒体服务守护进程被打掉（越狱调试常见）：旧会话与旧 player 全部作废
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification,
                                            object: nil,
                                            queue: nil) { [weak self] note in
            guard let self = self else { return }
            self.queue.async { self.handleMediaServicesReset() }
        })
    }

    private func removeObservers() {
        let center = NotificationCenter.default
        for observer in observers {
            center.removeObserver(observer)
        }
        observers.removeAll()
    }

    private func handleInterruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }

        switch type {
        case .began:
            // A2A-PLATFORM S-04-IMPL：系统在中断开始时就已停用会话，必须把
            // sessionActive 置 false；否则 ended 后 ensurePlaying 会跳过 setActive(true)，
            // 播放永远起不来（真机必现）。
            sessionActive = false
            player?.pause()
            lastErrorText = "音频被系统中断（interruption began）"
        case .ended:
            // 不管有没有 AVAudioSession.InterruptionOptions.shouldResume 都要重连：
            // 目标是「常驻」，不是替用户恢复他并没有在听的播放。
            rearmIfNeeded(reason: "interruption ended")
        @unknown default:
            rearmIfNeeded(reason: "interruption unknown")
        }
    }

    private func handleRouteChange(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }

        if reason == .oldDeviceUnavailable {
            // 拔耳机 / 蓝牙断开：iOS 17 以下这是唯一稳定能拿到的信号，必须 rearm。
            rearmIfNeeded(reason: "route change: oldDeviceUnavailable")
            return
        }
        // 其余路由变化（新设备接入、类别切换、唤醒等）先确认还在播，不在播才重连。
        if !ensurePlaying() {
            rearmIfNeeded(reason: "route change: \(reason.rawValue)")
        }
    }

    private func handleMediaServicesReset() {
        // 重置后会话必须重新 setCategory + setActive，旧 player 也不可复用。
        player?.stop()
        player = nil
        sessionActive = false
        rearmAttempt = 0
        lastErrorText = "mediaServicesWereReset：重建 player 与会话"
        if !ensurePlaying() {
            rearmIfNeeded(reason: "mediaServicesWereReset")
        }
    }

    // MARK: - 队列工具

    /// 允许从任意队列读状态；已在音频队列上时直接执行，避免 `queue.sync` 自锁。
    private func onQueue<T>(_ body: () -> T) -> T {
        if DispatchQueue.getSpecific(key: queueKey) != nil { return body() }
        return queue.sync(execute: body)
    }
}
