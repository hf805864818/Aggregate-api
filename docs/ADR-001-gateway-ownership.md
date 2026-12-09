<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# ADR-001 · 谁拥有网关，各形态靠什么常驻

- 状态：已接受（2026-12-09）
- 背景：三轮审计发现"App 心跳 + supervisor 子进程 + 内嵌回退 + 旧脚本直启"四套模型并存；
  且上游文档明确"网关要读宿主登录态/写配置，手机上跑不了"（docs/install.md:403）。

## 决定

1. **越狱 deb**：`agent2api-supervisor` 由 launchd 常驻，**开机自启网关**；App 只是控制面客户端。
2. **TrollStore / 个人重签 IPA**：无 launchd → 内嵌网关 + **音频保活**为默认，
   `startMonitoringSignificantLocationChanges` 作为可选"增强常驻"（能在被系统杀掉后拉起）。
3. **Android**：内嵌 `.so` + 前台服务（`FOREGROUND_SERVICE_DATA_SYNC`）+ WakeLock。
4. **长任务留在网关侧**：定时任务、插件执行、队列消费不在手机端承诺；
   手机只承诺"在线时能看能操作"。保活只改善体验，不作为正确性前提。

## 常驻等级（UI 必须如实展示）

| 形态 | 等级 | 重启后 | 被杀后 |
|---|---|---|---|
| 越狱 deb | 系统级（launchd） | 自动恢复 | KeepAlive 重启 |
| TrollStore / 重签 IPA · 增强常驻 | 进程级 + 定位拉起 | 不恢复，需点开 App | 定位事件可拉起 |
| TrollStore / 重签 IPA · 音频常驻 | 进程级 | 不恢复 | 不恢复 |
| Android 本机（内嵌 .so + FGS + WakeLock） | 进程级（系统允许的前台服务） | 不自动恢复（无 BOOT_COMPLETED） | 一般不被杀；被系统回收可 `START_STICKY` 拉起（参数丢失）；Android 15+ `dataSync` 满 6h 被系统停 |
| 前台 | 仅前台 | — | — |

## 保活实现要点（来自第四轮审计）

- `UIBackgroundModes: audio` + 循环播放 1s 全零 WAV；`AVAudioSession(.playback, options: [.mixWithOthers])`。
- iOS 17+ 必须 `prefersInterruptionOnRouteDisconnect = true`（默认 false 会静默停播无回调）。
- 监听 interruption / routeChange / `mediaServicesWereReset`；watchdog 在原生层，5s tick。
- 进后台必须 checkpoint/close SQLite，否则 `0xdead10cc` 被杀。
- 重签同 bundle id 数据保留，但 Keychain 跨 team 断链 → 凭据放容器内加密文件。

## TrollStore 与签名安装的硬约束（实施依据）

- TrollStore 只支持 **iOS 14.0b2–16.6.1 / 16.7RC / 17.0**；iOS 18+ 只能走证书签名（免费 7 天、付费 ad-hoc 1 年）。
- 签名安装**没有 launchd**，也**没有 exec**：原生插件包不可用，WASM 只能走 Pulley 解释执行。
- 重签换 team 会断 Keychain：凭据必须放容器内加密文件，不能只依赖 Keychain。
- 同一份 IPA 不能同时服务 ldid / TrollStore / 个人重签三种装法。

## 后果

- 不再承诺"签名安装也能 7×24 常驻"；UI 用常驻等级表达真实能力。
- 原生 provider 插件在签名安装下只能走 Pulley 解释执行（无 JIT）；`native.helpers` 类不可用。
