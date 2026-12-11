<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# iOS 签名安装 · 后台保活（音频为主 · 定位可选）

> 位置：`platform/ios/KeepAlive/`（早期参考副本）。**交付实现**在
> `desktop-tauri/mobile/ios/App/App/KeepAlive/`，比本目录多一份 `KeepAlivePlugin.swift`（Capacitor 桥），
> 并已由 `App.xcodeproj/project.pbxproj` 接入 target；本目录 4 份 `.swift` 与交付副本同尺寸
> （`SilentWav.swift` 已逐字节比对一致）。
> 设计依据：`docs/ADR-001-gateway-ownership.md`
> 状态：**已落地（2026-12-10）**。桥与 Xcode 接线都在 `mobile/` 下；`AppDelegate.swift` 仍是 Capacitor 默认实现，
> 保活的启停由桥（`KeepAlivePlugin`）从 JS 侧驱动。
> 编译 / 真机验证：**Swift 已由 CI 编译进 App target**（`App-ipa*` 出包即证明
> `xcodebuild` 编过了这几份 `.swift`）；**真机未验证** —— 设备侧 8 小时探针、中断重连都还没跑。
> 保守写法：只用 `AVFoundation` / `UIKit` / `Foundation` / `Darwin`，不引用仓库外类型，不引第三方库，
> `final class` + 单例，所有状态读写都在私有串行队列上。
> Info.plist 已用 Python `plistlib` 解析验证（见第 7 节）；**BGTask 相关键并不存在**，见第 7 节的说明。

---

## 1. 这里承诺什么、不承诺什么

ADR-001 已经定过调子：**保活只改善体验，不作为正确性前提**。长任务留在网关侧。

| 形态 | 等级 | 重启后 | 被杀后 |
|---|---|---|---|
| 越狱 deb | 系统级（launchd） | 自动恢复 | launchd 重启，**不走本模块** |
| TrollStore / 重签 IPA · 增强常驻 | 进程级 + 定位拉起 | 不恢复，需点开 App | 显著位置变化事件可拉起 |
| TrollStore / 重签 IPA · 音频常驻 | 进程级 | 不恢复 | **不恢复** |
| 前台 | 仅前台 | — | — |

三档从哪来：`音频常驻` 是默认档；`增强常驻` 在它之上叠显著位置变化（`startMonitoringSignificantLocationChanges`），
多一个「被杀后还能被系统叫醒」的能力，代价是定位权限与额外耗电；`关` 即完全不动音频会话。

## 2. 三档保活

| 档位 | 做什么 | 常驻能力 | 代价 |
|---|---|---|---|
| **关** | 不激活音频会话，不播放 | 仅前台 | — |
| **音频**（默认） | `.playback` + `[.mixWithOthers]`，循环播放 1s 全零 WAV，`volume = 0.0` | 后台常驻（进程级），被系统杀掉 / 重启后不恢复 | 极低功耗；上架审核需解释用途 |
| **增强** | 音频档 + `CLLocationManager.startMonitoringSignificantLocationChanges()`（需 Always 授权 + `UIBackgroundModes: location`） | 进程级 + 被杀后可被位置事件拉起 | 定位权限、额外耗电；用户拒绝授权时自动回落音频档 |

开关行为：

- 从「关」切到「音频」：`AudioKeeper.shared.start()`。
- 从「音频 / 增强」切回「关」：**只能在前台**调 `AudioKeeper.shared.stopForUserOptOut()`
  （这是全模块唯一会 `setActive(false)` 的入口）。后台路径一律不 deactivate，一 deactivate 后台音频模式立刻失效。
- 切到「增强」：`KeepAliveWatchdog.shared.setEnhancedResidency(true)` + 壳侧启动定位；等级随之显示「增强常驻」。

## 3. 电量预期

实测口径以第 8 节 8 小时探针为准，下面是量级参考（屏幕关闭、无其他后台任务、Wi-Fi 在线、心跳 30s 一次）：

| 场景 | 耗电 |
|---|---|
| 音频常驻（静音循环 1s WAV） | 约 0.3 – 1.5 %/小时 |
| 增强常驻（叠加显著位置变化） | 再 +1 – 3 %/小时，取决于移动距离与定位活动 |
| 心跳本身（30s 一次 GET） | 可忽略；Wi-Fi 常连时远低于音频会话本身 |

建议：UI 在电量低于 15% 时提示用户临时切「关」；`AVAudioPlayer` 长时间运行 + 设备过热时，
系统可能在 `ProcessInfo.thermalState == .critical` 下进一步限流，届时等级会如实掉到「降级 / 断开」。

## 4. 安装形态限制（必须如实写进 UI）

- **TrollStore 仅支持到 iOS 17.0**（依赖的 CoreTrust 漏洞在 17.0 之后被修掉；17.1+ 需要新的漏洞，当前没有稳定方案）。
- **iOS 18+ 只能证书**：个人（免费）证书 7 天重签、付费开发者证书 1 年；重签会换 team，
  **Keychain 访问组会断链**，凭据必须放容器内加密文件（ADR-001 已记）。重签同 bundle id 数据保留。
- **重启手机后需要手动打开 App**：音频档没有任何「开机自启」能力，`BGTaskScheduler` 也不保证在重启后马上被调度。
- 关闭 App（上滑）后不会自动恢复；只有增强档在「被系统回收」而非「用户上滑」时可能被位置事件拉起。

## 5. 文件与职责

| 文件 | 职责 | 关键点 |
|---|---|---|
| `SilentWav.swift` | 纯函数生成 16-bit PCM 单声道全零 WAV | `mono(seconds:sampleRate:)`，44 字节头 + 全零数据，无副作用，可单测断言字节 |
| `AudioKeeper.swift` | 音频会话 + 播放器 + 重连 | `.playback` + `.mixWithOthers`；后台永不 `setActive(false)`；iOS 14.5+ 关系统提示打断；iOS 17+ `prefersInterruptionOnRouteDisconnect = true`；监听 interruption / routeChange / mediaServicesWereReset；`rearm()` 指数退避 1,2,4…60s；对外 `isPlaying` / `lastError` |
| `KeepAliveState.swift` | 常驻等级 + 心跳记账 + `summary` | 五态 `foreground / audioResident / enhancedResident / degraded / disconnected`；`NSLock` 保护；`summary` 例：`音频常驻 · 连续 3h12m · 上次心跳 12s 前` |
| `KeepAliveWatchdog.swift` | 5s tick + 30s 心跳 | `DispatchSourceTimer`；心跳 `GET {gatewayBase}/health?probe=&seq=&bg=&th=&bat=`，8s 超时；`summary` 直接转发 `state.summary()` |
| `README.md` | 本文 | 接线点、Info.plist 键、验证方法、踩坑 |

所有类型：`final class` + `static let shared`，私有串行队列，不跨线程读可变状态。

交付副本还多一份 `KeepAlivePlugin.swift`（`@objc(KeepAlivePlugin)`、`jsName = "KeepAlive"`，
方法 `setMode` / `setGateway` / `getMode` / `status`）：JS 侧 `mobile/src/core/keepalive.ts`
经它驱动保活档位并读 `status`。本目录只收 4 份核心实现。

## 6. 接线点（交付副本的 `KeepAlivePlugin` 已接，`AppDelegate.swift` 不动）

`desktop-tauri/mobile/ios/App/App/AppDelegate.swift` 仍是 Capacitor 默认实现，刻意不碰：保活由桥驱动。
新壳里要接的位置如下（顺序即依赖顺序）：

1. **加进 target**：把 4 个 `.swift` 文件加进 iOS target 的 Compile Sources（本目录不是在编工程里的路径，
   需要在 Xcode 里引用或复制到 `App/KeepAlive/`）。
2. **启动**（`application(_:didFinishLaunchingWithOptions:)`）：
   ```swift
   KeepAliveWatchdog.shared.start(gatewayBase: gatewayURL,   // 用户在设置里填的地址
                                  installId: installId)      // 壳生成并持久化，容器内加密文件
   // 三档读取用户偏好：
   switch keepAliveMode {
   case .off:     break
   case .audio:   AudioKeeper.shared.start()
   case .enhanced: AudioKeeper.shared.start()
                   KeepAliveWatchdog.shared.setEnhancedResidency(true)
                   // 壳侧再启动 CLLocationManager 并申请 Always 授权
   }
   ```
3. **进后台**（`applicationDidEnterBackground`）：
   ```swift
   KeepAliveWatchdog.shared.bringToBackground()   // 下一次 tick 内会发一次带真实 bg 的探针
   // 关键：在返回前 checkpoint 并把 SQLite 句柄关掉，否则后台持有数据库文件锁会被 0xdead10cc 杀掉
   ```
4. **回前台**（`applicationWillEnterForeground` / `applicationDidBecomeActive`）：
   `KeepAliveWatchdog.shared.bringToForeground()`，UI 读 `KeepAliveWatchdog.shared.summary`。
5. **退出**（`applicationWillTerminate`）：`KeepAliveWatchdog.shared.stop()`（不要顺手 deactivate 会话）。
6. **BGTask 注册**（可选，**未做**）：`BGTaskScheduler.shared.register(forTaskWithIdentifier:)`
   用 `KeepAliveWatchdog.refreshTaskIdentifier` / `KeepAliveWatchdog.processingTaskIdentifier`。
   ⚠️ **Info.plist 里没有 `BGTaskSchedulerPermittedIdentifiers`**，所以现在即使注册也不会被调度；
   要启用得先往 plist 加这个键，且键值必须与代码里的标识符逐字一致。
   音频档也不依赖它；这两个 id 是给将来的短刷新 / 长兜底预留的。

UI 展示要求（ADR-001「UI 必须如实展示」）：等级直接取 `KeepAliveWatchdog.shared.summary`，
不要自己再拼一套文案；`lastError` 走 `AudioKeeper.shared.lastError` 或 `state.lastError`。

> 2026-12-10 更正：上面 6 步里的 2~5 由交付副本的 `KeepAlivePlugin.swift` 承担（它用
> `AudioKeeper.shared` / `KeepAliveWatchdog.shared` 驱动，不依赖 `AppDelegate.swift`）；
> 第 6 步（BGTask）仍然没做。

## 7. `Info.plist` 改动（`desktop-tauri/mobile/ios/App/App/Info.plist`）

**只加键，未动任何已有键**（ATS 的 `NSAllowsArbitraryLoads*`、`NSBonjourServices`、`UIApplicationSceneManifest` 等原样保留）。

| 新增键 | 值 | 说明 |
|---|---|---|
| `UIBackgroundModes` | `["audio"]` | 音频常驻必需；`location` 先以注释形式写在数组里，增强档启用时再放出来 |
| `NSLocationWhenInUseUsageDescription` | 中文说明 | 增强档申请「使用期间」定位时的系统弹窗文案 |
| `NSLocationAlwaysAndWhenInUseUsageDescription` | 中文说明 | 增强档申请「始终」定位时的弹窗文案（后台拉起依赖它） |

> ⚠️ **`BGTaskSchedulerPermittedIdentifiers` 并不存在**（2026-12-10 用 `plistlib` 复核：plist 里没有任何
> `BGTask*` 键，`UIBackgroundModes` 只有 `audio`）。早前文档把它列成「已加的键」是不实陈述，已删。
> `BGTaskScheduler` 要走通，得先补这个键。

为什么 `location` 先注释：

1. 声明 `location` 后台模式却没真正启动 `CLLocationManager`，只会招审核质疑，不产生任何唤醒；
2. 定位权限被拒后系统会持续降级，体验与耗电都不划算；
3. 启用时必须成对出现：`UIBackgroundModes` 里加 `location` + `allowsBackgroundLocationUpdates = true` + Always 授权，
   缺一个都不会有后台定位事件。

## 8. 验证方法

### 8.1 锁屏 8 小时探针（判断「到底有没有活下来」）

1. 装好 App，接上网关，切「音频」档，退到后台 → 确认 `summary` 从「前台」变成「音频常驻」。
2. 锁屏，放着 8 小时（别插着 Xcode 调试，调试器连着会改变 jetsam 行为）。
3. 8 小时后开屏、回 App，看两处证据：
   - App 内：`summary` 应为「音频常驻 · 连续 7h5xm · 上次心跳 xx 前」，连续时长 ≈ 真实时长；
   - 网关侧：`/health?probe=<installId>` 的 `seq` 是否连续。30s 一次，一小时约 120 次，
     断档处就是被系统挂起或被回收的时刻；`bg` 字段应从约 180 一路降到 0 附近。
4. 重复 2–3 次；只要有一次断档，就按第 9 节排查（先换 `playbackVolume = 0.02` 再试）。

### 8.2 崩溃 / 被杀原因（jetsam、0xdead10cc、EXC_RESOURCE）

这些日志在 **iPhone 上**，三种取法按现成工具选：

```bash
# A. 实时流（USB 连 Mac，libimobiledevice 或 pymobiledevice3）
idevicesyslog | grep -i -E 'agent2api|jetsam|0xdead10cc|EXC_RESOURCE'
pymobiledevice3 syslog live --process Agent2API

# B. 崩溃与 Jetsam 报告（随设备备份 / Xcode Devices 导出）
#    macOS: ~/Library/Logs/CrashReporter/MobileDevice/<设备名>/
#    文件名形如 JetsamEvent-2026-12-09-*.ips、<App名>-2026-12-09-*.ips
grep -l -E '0xdead10cc|EXC_RESOURCE|per-process-limit' ~/Library/Logs/CrashReporter/MobileDevice/*/JetsamEvent-*.ips

# C. 主机侧统一日志（设备 sysdiagnose 拉回 Mac 后，用 log show 读归档）
log show --archive ~/Downloads/sysdiagnose_*/system_logs.logarchive --last 8h \
  --predicate 'eventMessage CONTAINS "0xdead10cc" OR eventMessage CONTAINS "EXC_RESOURCE" OR eventMessage CONTAINS "memorystatus"'
```

判读：

| 现象 | 含义 | 处理 |
|---|---|---|
| `0xdead10cc` | 后台被系统杀，常见原因是进程在后台持有文件锁 / 数据保护文件（SQLite） | 壳在 `applicationDidEnterBackground` 里 checkpoint 并关闭句柄；交付实现不含存储 |
| `EXC_RESOURCE`（CPU / wakeups） | 后台占用超限 | 收小心跳频率（30s 已很宽松）、别在 tick 里做重活 |
| `JetsamEvent` 的 `per-process-limit` | 内存超限被杀 | 看壳侧 WebView 与插件内存，与保活无关 |
| `mediaServicesWereReset` 出现在日志 | 媒体服务被重置，播放中断 | 本模块会自动重建 player；若日志后没有新的播放，查 `lastError` |

### 8.3 中断与重连（每次都应 5s 内回到「音频常驻」）

- 播放中拔耳机（iOS 17+ 期望 `prefersInterruptionOnRouteDisconnect = true` 带来的 interruption 回调）。
- 蓝牙耳机断连 / 切换输出设备。
- 来电挂断、闹钟弹窗、其他 App 抢占音频（`interruption began → ended`）。
- 越狱机：`killall -9 mediaserverd` 触发 `mediaServicesWereReset`，player 应被重建。

### 8.4 单元级验证（不需要真机）

`SilentWav.mono(seconds: 1, sampleRate: 8000)`：断言总长 16044 字节、
`RIFF` / `WAVE` / `fmt ` / `data` 四个 chunk id 位置正确、`data` 之后全零、`byteRate == 16000`、`blockAlign == 2`。
`KeepAliveState.summary()`：喂入固定 `Date`，断言输出形如 `音频常驻 · 连续 3h12m · 上次心跳 12s 前`。

## 9. 已知边界与踩坑

- **被杀后不自动恢复**（音频档没有拉起机制）。重启手机、上滑关闭 App，都必须手动再打开。
- **`UIBackgroundModes: audio` 上架 App Store 会被审核质疑**（2.5.4 / 4.2）。签名安装 / TrollStore 场景不受此限；
  若将来上架，需要在审核说明里讲清「这是网关控制台，常驻用于保持与局域网网关的连接」。
- **音量 0.0 的兼容兜底**：个别版本会把「恒为 0 输出」判成无音频、照样挂起进程；
  这时把 `AudioKeeper.shared.playbackVolume` 设成 `0.02`（约 -34 dBFS）再跑 8h 探针，仍不行再试 `0.05`。
- **网关 `/health` 若要求鉴权**，心跳会连续 401 → 等级落到「断开」。实现刻意不往 URL 里塞 key（URL 会进日志），
  要带鉴权请由壳在 `makeSession` 上加 header，或在网关放行 `probe/seq/bg/th/bat` 这类只读探针参数。
- **`UGDevice` 电池监控**：`Probe.current()` 首次调用会打开 `isBatteryMonitoringEnabled`，进程内一次性开启，不回滚。
- **模拟器**：音频后台模式行为与真机不同（模拟器没有 jetsam、没有真实路由切换），所有结论以真机为准。
- **`isPlaying` 只是必要判据**：系统挂起前不会先通知你，watchdog 只能靠 5s 轮询确认「还在播」。

## 10. 参数一览

| 参数 | 值 | 位置 |
|---|---|---|
| tick 间隔 | 5s（leeway 300ms） | `KeepAliveWatchdog.Configuration.tick` |
| 心跳间隔 | 30s | `Configuration.heartbeat` |
| 心跳超时 | 8s（`timeoutIntervalForRequest` 与 `URLRequest.timeoutInterval` 双设） | `Configuration.timeout` |
| 重连退避 | 1, 2, 4, 8, 16, 32, 60（上限）秒 | `AudioKeeper.baseBackoff` / `maxBackoff` |
| 音频掉线判「断开」 | 120s | `KeepAliveState.audioDownGrace` |
| 心跳连续失败判「断开」 | 3 次（约 90s） | `KeepAliveState.heartbeatFailThreshold` |
| WAV 片段 | 1s / 8kHz / 单声道 / 16bit / 全零 | `AudioKeeper.tickSeconds`、`sampleRate`、`SilentWav` |
| 音量 | 0.0（兜底 0.02） | `AudioKeeper.playbackVolume` |

## 11. 验证状态

| 项 | 状态 | 说明 |
|---|---|---|
| `plistlib` 解析 Info.plist | PASS | 见提交回报里的校验输出（键数、新增键、已有键未变） |
| Swift 编译 | **PASS（CI）** | 已由 `xcodebuild` 编译进 App target（`App-ipa*` 出包即证据）；本机仍无 Xcode，未在本地产物上复验 |
| 8h 真机探针 | **NOT RUN** | 需要签名安装 + 网关；按第 8.1 节执行 |
| 中断 / 媒体服务重置回放 | **NOT RUN** | 按第 8.3 节执行 |
| 单元级字节断言 | **NOT RUN** | 用例写在 8.4，尚未建测试 target |
