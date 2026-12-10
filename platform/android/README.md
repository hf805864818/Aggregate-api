<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Android 本机模式 · 前台服务 + JNI 薄壳

> 状态：**已落地（2026-12-10）**。交付实现是
> `desktop-tauri/mobile/android/app/src/main/java/com/agent2api/platform/` 下的三份 Kotlin
> （`GatewayForegroundService` / `GatewayRuntime` / `LocalGatewayPlugin`），
> 本目录的两份 `.kt` 是**早期参考副本**：`GatewayRuntime.kt` 与交付一致，
> `GatewayForegroundService.kt` 已分叉（本目录 14732 B / 交付 22418 B），
> 且 `LocalGatewayPlugin.kt` 本目录没有。
> native 侧已落地为 [`platform/native/android`](../native/android/README.md)（cdylib + JNI）：
> `android-build.yml` 的 `native-lib` job 真编 `libagent2api_server.so`，`assemble` 再把它放进
> `app/src/main/jniLibs/arm64-v8a/` 并断言 APK 里有 `lib/arm64-v8a/libagent2api_server.so`。
> **未做**：真机验证 `NOT RUN` —— 没有在设备上跑过前台服务与 `127.0.0.1:3065` 的联通。
> 依据：`docs/ADR-001-gateway-ownership.md` 第 3 条 ——「Android：内嵌 `.so` + 前台服务
> （`FOREGROUND_SERVICE_DATA_SYNC`）+ WakeLock」。

## 1. 这套东西干什么

F6 双形态里「本机」的那一半：网关跑在手机里，App 自己连 `127.0.0.1`，不需要另一台机器。

```
App UI ──HTTP──> 127.0.0.1:3065
                    ▲ 监听（只绑 127.0.0.1，不绑 0.0.0.0）
                    │
   GatewayForegroundService   前台服务：通知渠道 + START_STICKY + PARTIAL_WAKE_LOCK
                    │
                    ▼
   GatewayRuntime             JNI 薄壳：加载 .so、归一错误码、不把异常抛给调用方
                    │
                    ▼
   libagent2api_server.so     Rust 网关（由 platform/native/android 编出，落点 app/src/main/jniLibs/arm64-v8a/）
```

| 文件 | 职责 |
|---|---|
| `GatewayForegroundService.kt` | 前台服务：渠道 `agent2api-gateway`、`START_STICKY`、WakeLock 获取/释放、`start(context)/stop(context)` 静态入口 |
| `GatewayRuntime.kt` | JNI 薄壳：`start/stop/isRunning` + `available/lastError`；库加载失败不抛，落到 `available=false`（与交付副本逐字节相同） |
| `manifest-additions.xml` | 四条权限 + `service` 声明；**已合并进宿主** `AndroidManifest.xml`（电池优化那条仍刻意没加），此文件留作参考 |
| `build-notes.md` | 交叉编译 `aarch64-linux-android`：NDK r27、16 KB page 对齐、产物落点 |

## 2. 为什么必须是前台服务

Android 上「在后台一直活着」不是姿势问题，是系统给的配额问题：

- **后台服务没有配额。** Android 8（API 26）起，应用进后台后 `startService` 起的服务约 1 分钟内被系统停掉；`startForegroundService` 起的服务必须在 **5 秒内** `startForeground`，否则抛 `RemoteServiceException`（表现就是「一启动就闪退」）。
- **只有前台服务（FGS）被允许长期跑。** 这是系统**明示**的常驻形态，交换条件是必须挂一条用户看得见、划不掉的通知。
- **Doze / App Standby 会掐网络。** `PARTIAL_WAKE_LOCK` 只保证 CPU 不休眠（息屏不降频），保不住网络与后台调度；所以还要引导用户把本应用加进电池优化白名单（第 4 节）。
- **别的调度器顶不上。** `JobScheduler` / `WorkManager` 的最短周期是 15 分钟级的，做不了「App 一打开就能连上网关」。

所以 ADR-001 第 3 条的结论是：Android 用 FGS + WakeLock，把「在线」这件事写在通知栏上，而不是偷偷跑。

**明确不做的两件事**：不隐藏通知（系统会把 FGS 降级成普通通知甚至直接杀进程）；不做「复活式」保活（互相拉起、无障碍模拟点击这类，商店直接判恶意，自签分发也不该这么写）。

## 3. Android 14+ 的 `foregroundServiceType`

- `targetSdkVersion >= 34`（本仓库现在是 36）时，**FGS 必须声明类型**。缺了不是「不生效」，而是启动瞬间抛 `MissingForegroundServiceTypeException`，App 闪退。
- 类型要**两处一致**：Manifest 的 `android:foregroundServiceType="dataSync"`，运行时 `Service.startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)`。对不上抛 `IllegalArgumentException`（形如 `Starting FGS with type dataSync ... requires permissions ...`）。
- **为什么选 `dataSync`**：网关干的是「在本机持续收发并同步数据」，不属于 media / location / camera / mic / phoneCall 任何一类。ADR-001 第 3 条写的也是这个类型，保持一致。
- 权限两条：`FOREGROUND_SERVICE`（API 28+）与 `FOREGROUND_SERVICE_DATA_SYNC`（API 34+），见 `manifest-additions.xml`。
- **Android 15（API 35）的 6 小时上限**：`dataSync` 类 FGS 在 24 小时窗口内累计运行满 6 小时会被系统强制停止，并回调 `Service.onTimeout(startId, fgsType)`。对本机网关是硬限制 —— 用户长期挂后台后网关会被停，需回前台重新拉起，这条路径上 `START_STICKY` 不生效。

  > **结论：本机模式在 Android 15+ 上不承诺 7×24。** UI 必须按 ADR-001 的常驻等级如实展示，不能把「有前台服务」说成「永远在线」。

  接 S5 时补 `onTimeout` 覆写（需 `compileSdk >= 35`，本仓库是 36，够用）并把「已被系统停下」回传 UI。

## 4. 电池优化白名单引导

两层，缺哪层都会出现「图标还在、实际连不上」。

**第一层：Doze 白名单（系统级）**

```kotlin
val pm = context.getSystemService(PowerManager::class.java)
if (pm != null && !pm.isIgnoringBatteryOptimizations(context.packageName)) {
    // 首选：直接弹「是否允许忽略电池优化」，需要 REQUEST_IGNORE_BATTERY_OPTIMIZATIONS 权限
    context.startActivity(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${context.packageName}"))
    )
    // 备选：不需要权限，但要用户自己在列表里找到本应用
    // Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
}
```

- `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 在 Google Play 上审核很严（只批少数场景）；本仓库走官网 / 自签分发，可以用，但**设置页必须写清为什么**（例：本机网关需要在后台维持连接，否则 App 一退到后台请求就超时）。
- 判定只看 `isIgnoringBatteryOptimizations(pkg)`，不要「用户说点过了」就当过。

**第二层：厂商自启动 / 省电策略（无统一 API）**

国产 ROM 会额外杀 FGS，且没有标准接口。只能给逐厂商路径 + 行为观测：

| 厂商 | 位置 |
|---|---|
| 小米 / HyperOS | 设置 → 应用设置 → 应用管理 → 本应用 → 自启动 + 省电策略「无限制」（另需「后台弹出界面」才收得到通知） |
| 华为 / HarmonyOS | 设置 → 应用 → 应用启动管理 → 改「手动管理」（自启动 / 关联启动 / 后台活动） |
| OPPO / ColorOS | 设置 → 电池 → 应用耗电管理 → 允许后台运行（部分机型另有「耗电异常优化」） |
| vivo / OriginOS | 设置 → 电池 → 后台耗电管理 → 允许后台高耗电 |
| 三星 One UI | 设置 → 电池 → 后台使用限制 → 把本应用移出「休眠应用」 |

行为观测（唯一可靠的检测）：App 内诊断页记录「通知图标消失」「服务本应存活但 `GatewayRuntime.isRunning()` 返回 false」两个事件。**不猜**。

**不做**：静默拉起白名单、用无障碍服务替用户点设置页。这两件事是信任问题，不是技术问题。

## 4.1 不做：开机自启（`RECEIVE_BOOT_COMPLETED`）

**现状核对（2026-12-11）**：宿主
`desktop-tauri/mobile/android/app/src/main/AndroidManifest.xml` 里**没有**
`RECEIVE_BOOT_COMPLETED` 权限，也没有任何监听 `android.intent.action.BOOT_COMPLETED` 的
receiver；本目录的 `manifest-additions.xml` 同样没有（它只有第 3 节那四条权限 + `service` 声明）。
所以「重启后网关自动回来」这件事现在**不发生**，不是漏配。

**为什么刻意不做**（三条，按重要性排）：

1. **用户预期**：开机自启 = 用户没打开 App，网关就在后台常驻、通知栏常挂一条。
   Android 13+ 用户没给 `POST_NOTIFICATIONS` 时连这条通知都看不见 —— 变成纯静默常驻。
   这和本文件开头「把『在线』写在通知栏上，而不是偷偷跑」是同一条线，不能自己绕过去。
2. **省电与系统配额换不来 7×24**：Doze / App Standby 会掐网络与后台调度；Android 15+
   的 `dataSync` 前台服务在 24 小时窗口内累计跑满 6 小时会被系统停（第 3 节）。
   开机拉起只是把「被停」这件事提前发生，不改变上限，还把耗电算在用户头上。
3. **口径一致**：ADR-001 的常驻等级要求如实展示（第 5 节）。开机自启最容易让 UI 把
   「进程级 + 系统允许的前台服务」吹成「系统级」，那正是第 5 节明确反对的写法。

**不做的后果（用户可见行为）**：重启或杀进程后网关不会自动回来；`GatewayRuntime.isRunning()`
返回 `false`，设置页照 `lastError` 展示，用户手动打开 App 才重新拉起。这是当前**设计内**的行为。

**如果将来要做**，先满足三个前置条件，否则只是把「静默失败」藏得更深：
① 改 `docs/ADR-001-gateway-ownership.md` 与本 PRD 的「不做项」，把结论改成「做」；
② 定 `POST_NOTIFICATIONS` 的请求时机（现在只在 MainActivity 里申请，开机路径拿不到）；
③ 第 4 节的电池优化白名单引导入口要先有界面 —— 那条**仍未做**，没有它，开机拉起后
大概率在几分钟内被厂商 ROM 再杀一次。

## 5. 与 iOS 音频保活的区别

同一份 ADR，两套机制，根子上不一样：

| | Android（本文件） | iOS（签名安装 / TrollStore） |
|---|---|---|
| 机制 | 前台服务 + `PARTIAL_WAKE_LOCK` | `UIBackgroundModes: audio` + 循环播 1s 全零 WAV |
| 系统态度 | **明示允许**（这是系统给的常驻形态） | 借道（复用音频后台模式，本质是钻空子） |
| 用户可见性 | 必须可见：常驻通知，划不掉 | 不可见：后台放「无声的音频」 |
| 被系统杀 | 一般不会被杀；Android 15+ `dataSync` 有 6 小时上限 | 内存压力下会杀；增强常驻靠定位事件拉起 |
| 上架风险 | 无（但 Play 对 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 审核严） | 音频保活是明确的商店红线，只能自签 / TrollStore |
| 实现要点 | 通知渠道 + `foregroundServiceType` + `START_STICKY` | 静音会话 + `prefersInterruptionOnRouteDisconnect = true` + 原生 watchdog |

一句话：**Android 是系统允许的常驻，iOS 是用户不知情的伪装。** 这也决定了 Android 这边的等级不该被吹成「系统级」——ADR-001 的等级表里 Android 应落在「进程级 + 系统允许的前台服务」。

> 待回填：`docs/ADR-001-gateway-ownership.md` 的「常驻等级」表目前只有越狱 deb / TrollStore 两行，**没有 Android 行**，S5 落地时补一行，别让 UI 各写各的。

## 6. 生命周期与线程

- `onCreate` 建通知渠道；`onStartCommand` **先** `startForeground` **再**碰 native —— 5 秒窗口里不做耗时的事。
- 当前实现在 `onStartCommand` 里同步调 `GatewayRuntime.start(...)`。native 启动可能阻塞（读库、建 SQLite、起插件），**理想上应丢到工作线程**，成功后再更新通知文案；现在保留同步调用是为了让接口形状先定下来（这条仍是待办，见第 9 节）。
- `onStartCommand` 返回 `START_STICKY`：进程被系统回收后由系统拉起，但 **`intent` 为 null，参数全丢**。需要把 `home/ui/port` 持久化（SharedPreferences / DataStore），重启时读回来；现在回落到默认值并在日志里 `Log.w` 标出来（这条仍是待办）。
- `onDestroy` 释放 WakeLock + `GatewayRuntime.stop()`，顺序不能反：先停网关再放锁，否则最后几毫秒的收尾可能被息屏打断。
- 启动失败（错误码 ≠ 0）时**不留在前台空转**：没有网关就没有要守的进程，放锁、撤通知、`stopSelf()`，失败原因留在日志与 `GatewayRuntime.lastError` 里由 UI 展示。

## 7. 错误码

`GatewayRuntime.start/stop` 统一返回 `Int`，`0` 为成功：

| 码 | 常量 | 含义 / 下一步 |
|---:|---|---|
| `0` | `OK` | 成功 |
| `-100` | `ERR_NOT_LOADED` | `libagent2api_server.so` 没加载上（ABI 不匹配 / 没打进 `jniLibs`）→ 看 `lastError` 原文 |
| `-101` | `ERR_BAD_ARGS` | 参数不合法（`home` 空、端口越界）→ 这不是 native 报的，是 Kotlin 侧拦下的 |
| `-102` | `ERR_NATIVE_CODE` | native 正常返回了一个非 0 码（它自己的错误分类）→ 查 native 日志 |
| `-103` | `ERR_NATIVE_MISSING` | 库在但符号找不到 / 签名不符（`.so` 里的三个 JNI 符号没对上时会看到它） |

## 8. 接入步骤（2026-12-10 已全部落地）

1. **已做**：三份 Kotlin 放在
   `desktop-tauri/mobile/android/app/src/main/java/com/agent2api/platform/`
   （`GatewayForegroundService.kt`、`GatewayRuntime.kt`、`LocalGatewayPlugin.kt`）；本目录的两份是早期副本。
2. **已做**：`manifest-additions.xml` 的两块合并进
   `desktop-tauri/mobile/android/app/src/main/AndroidManifest.xml`
   （`service android:foregroundServiceType="dataSync"` + `FOREGROUND_SERVICE` /
   `FOREGROUND_SERVICE_DATA_SYNC` / `POST_NOTIFICATIONS` / `WAKE_LOCK`）。
   仍**刻意没加** `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`（第 4 节那条引导还没有界面，权限先不加）。
3. **已做**：`app/build.gradle` 已 `apply plugin: 'kotlin-android'`，`jvmTarget = 21`，
   依赖见下节。
4. **已做**：`.so` 由 `android-build.yml` 的 `native-lib` job 编出（crate：`platform/native/android`），
   `assemble` 用 `download-artifact` 放进 `app/src/main/jniLibs/arm64-v8a/` 再打包，
   并断言 APK 内存在 `lib/arm64-v8a/libagent2api_server.so`。仓库里**不入库** `.so`。
5. **已做**：`MainActivity` 在 Android 13+ 申请 `POST_NOTIFICATIONS`。
6. **已做**：JS 侧 `mobile/src/core/local-gateway.ts` 通过 Capacitor 插件 `LocalGateway`
   （Android 实现是 `LocalGatewayPlugin.kt`，内部起 `GatewayForegroundService`）调 `start/stop/status`，
   设置页入口在 `mobile/src/views/LocalGatewaySection.tsx`；`available/lastError` 直接用于错误展示。
   第 4 节的电池优化白名单引导入口**仍未做**（见第 9 节）。

### 依赖（已接进 Gradle）

```groovy
// app/build.gradle
plugins {
    id 'org.jetbrains.kotlin.android'          // 已经接进来了（见上）
}

android {
    // ...
    kotlinOptions { jvmTarget = '21' }          // 与 capacitor.build.gradle 的 Java 21 对齐
}

dependencies {
    // 三个 Kotlin 文件只用到这里的 NotificationCompat / ContextCompat，没有别的第三方依赖
    implementation "androidx.core:core-ktx:$androidxCoreVersion"   // variables.gradle 里是 1.17.0
}
```

`NotificationCompat`、`ContextCompat`、`NotificationManagerCompat` 都在 `androidx.core:core`（`core-ktx` 带它）。不引 `lifecycle`、不引 `work-runtime`。

## 9. 落地状态 / 仍待办

| 项 | 状态 |
|---|---|
| `libagent2api_server.so` native 实现 | **已落地（2026-12-10）**：`platform/native/android` 的 cdylib 提供三个 JNI 符号，CI 真编并打进 APK |
| Manifest 实际合并 | **已做**：宿主 `AndroidManifest.xml` 里有 service 与四条权限（不含电池优化权限） |
| Gradle / Kotlin 插件接入 | **已做**：`app/build.gradle` 已挂 `kotlin-android`，三份 `.kt` 在 source set 里 |
| `onTimeout`（Android 15 6 小时上限） | **仍未写**，见第 3 节；S5 补 |
| `start/stop` 参数持久化 | **仍未写**，`START_STICKY` 重启后回落默认值 |
| 通知文案 i18n | **仍未做**，接入时要挪进 `strings.xml` 并按项目规则走 `t()` |
| 小图标 | 仍用系统内置 `android.R.drawable.stat_sys_download`；计划换 `R.drawable.ic_stat_gateway`（单色矢量 24dp） |
| 服务状态回传 UI | 仍只有 `GatewayRuntime.lastError` + 日志，没有广播/Flow |
| 电池优化白名单引导入口 | **仍未做**（第 4 节的 UI 入口），所以 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 也没申请 |
| 真机验证 | **NOT RUN**。没有上过设备；设备侧的 FGS 存活、`127.0.0.1:3065` 联通、6 小时上限都未验证 |
| 开机自启 | **刻意不做**（见 4.1）：不声明 `RECEIVE_BOOT_COMPLETED`、不注册 `BOOT_COMPLETED` receiver |

## 10. 端口与目录（单一真相源）

| 项 | 值 | 落点 |
|---|---|---|
| 端口 | `3065` | `GatewayForegroundService.DEFAULT_PORT`；与桌面端 `AGENT2API_PROXY_PORT` 默认值一致 |
| 数据目录 | `context.filesDir` | 对应桌面端 `AGENT2API_PROXY_HOME` |
| `ui` 目录 | 由调用方传（可空串） | 空串表示只跑 API，不托管前端资源 |
| 监听地址 | 只允许 `127.0.0.1` | native 侧负责；**不得**绑 `0.0.0.0` |

监听地址这条是硬的：`AGENTS.md` 要求冒烟测试显式绑 `127.0.0.1`，手机端同理 —— 本机网关一旦绑到 `0.0.0.0`，同一个 Wi-Fi 下任何人都能连上来。
