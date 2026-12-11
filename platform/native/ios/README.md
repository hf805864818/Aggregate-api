<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# iOS 本机模式 · 内嵌网关的 staticlib

> 状态（2026-12-11 更正）：**crate、Swift 桥、Xcode 接线已落地，`.a` 已由 CI 真编译出来**
> —— `ios-native.yml` 产出 `libagent2api_server.a`（57.8 MB，`aarch64-apple-ios`），
> `ios-ipa-any.yml` 的 `resolve-lib` 已把它取回并链进 IPA（≈36.3 MB，真库）。
> 本机仍然没有 Rust / Xcode 工具链，**真机验证仍是 `NOT RUN`**（见第 8 节）。
> 上位设计：`platform/README.md`；Android 侧的同构实现：
> `platform/native/android/README.md`（JNI 版，生命周期逻辑与本 crate 逐条对应）。

## 1. 这是哪一层

```
LocalGatewayPlugin.swift      Capacitor 桥：start / stop / status
        │  LocalGateway.start(home:ui:port:)      后台队列上同步等待
        ▼
LocalGateway.swift            @_silgen_name 绑三个 C 符号；错误码 → Result + 文案
        │  agent2api_{start,stop,is_running}
        ▼
libagent2api_server.a         ← 本 crate：只做生命周期，不含业务代码
        │
        ▼
agent2api-server (server crate)   ServerState::bootstrap + start_managed
```

网关本体（配置、SQLite、路由、插件、上游转发）一行都没有复制到本 crate：桌面端、
headless 二进制、Android 的 `.so`、这个 `.a` 链接的是**同一个 lib**。业务改动落在
`desktop-tauri/src-tauri/server/`。

| 文件 | 作用 |
|---|---|
| `platform/native/ios/Cargo.toml` | `crate-type = ["staticlib"]`、`lib.name = "agent2api_server"`、自成 workspace、`panic = "unwind"` |
| `platform/native/ios/src/lib.rs` | 三个 `extern "C"` 入口 + 网关线程生命周期 |
| `desktop-tauri/mobile/ios/App/App/LocalGateway/LocalGateway.swift` | C ABI 声明 + `LocalGateway` 门面 |
| `desktop-tauri/mobile/ios/App/App/LocalGateway/LocalGatewayPlugin.swift` | `CAPPlugin + CAPBridgedPlugin`，`jsName = "LocalGateway"` |
| `App.xcodeproj/project.pbxproj` | 两份 Swift 进 Sources；`Build libagent2api_server.a` Run Script；`OTHER_LDFLAGS` / `LIBRARY_SEARCH_PATHS` |

## 2. 上游真正的启动入口（读代码确认，不是照文档头猜的）

`server/src/lib.rs` 的文档头提到 `server::start`，但**它的签名不是**
`start(home, ui, port)`。实际可用的公开入口是这三个：

```rust
// desktop-tauri/src-tauri/server/src/server/mod.rs

/// 装配全部服务（开库、迁移、装日志、建 store/service）。同步、阻塞。
pub fn bootstrap(port: u16, host: IpAddr) -> Result<Self, String>;   // impl ServerState

/// 同步绑定端口 + 起监听。返回的句柄可以等停机完成。
pub fn start_managed(state: &ServerState) -> Result<ServerHandle, PortConflict>;

/// 兼容旧调用方：只给一个 oneshot::Sender<()>，无法等待停机完成，因此没用。
pub fn start(state: &ServerState) -> Result<oneshot::Sender<()>, PortConflict>;
```

三处关键事实：

1. **没有 `home` / `ui` 参数**。数据目录由 `paths::config_dir()` 从环境变量
   `AGENT2API_PROXY_HOME` 读；UI 目录由 `ServerState::set_ui_dir(&mut self, PathBuf)`
   设置，不设 = 只跑 API。所以封装里 `home` → 环境变量、`ui` → `set_ui_dir`、
   端口与监听地址 → `bootstrap(port, host)`。
2. **不依赖 Tauri 类型**。`ServerState` / `ServerHandle` / `PortConflict` 全是纯 Rust
   类型；`start_managed` 只要求「处在 Tokio 运行时上下文里」。纯 lib 形态可以启动。
3. `shutdown::start` 是 `pub(super)`，所以外部只有上面两个入口 —— 走 `start_managed`
   不是绕路。

### 封装方式

```text
agent2api_start(home, ui, port)
  ├─ 幂等检查（已在跑 → 直接 0）
  ├─ 起线程 "a2a-gateway"（栈 16 MiB = WORKER_STACK_BYTES）
  │    ├─ 设 AGENT2API_PROXY_HOME / _PORT / HOST=127.0.0.1
  │    ├─ gateway::build_runtime()   ← 多线程运行时，16 MiB 工作线程栈
  │    └─ runtime.block_on(async {
  │           ServerState::bootstrap(port, 127.0.0.1)
  │           [ui 目录存在则] state.set_ui_dir(dir)
  │           start_managed(&state)                 → ServerHandle
  │       })
  ├─ 等线程回报（上限 60 s）：0 / -100 / -102
  └─ 回报 0 → 存句柄、RUNNING = true

agent2api_stop()
  ├─ 取出句柄（没在跑 → 直接 0）
  ├─ 发停机信号 → 线程调 handle.request_desktop_shutdown(1.5s, 5s)
  ├─ 等 handle.wait_shutdown() 完成、运行时 drop
  └─ join 线程 → RUNNING = false → 0

agent2api_is_running() → RUNNING.load() && 网关线程未结束（join.is_finished() 兜异常退出）
```

**为什么 `start()` 同步等待而不是「受理即返回」**：Swift 侧要靠返回码决定 UI 显示
「运行中」还是把 `lastError` 写出来。返回「已受理」等于把失败吞掉。所以调用线程用
`sync_channel` 等网关线程回报；网关实体仍然跑在自己的线程 + 自己的 Tokio 运行时上。
**代价：调用线程会被占用最长 60 秒**，所以 `LocalGatewayPlugin` 把它派到后台队列
（`DispatchQueue(label: "com.agent2api.gateway.native")`）—— 在 iOS 主线程上卡这么久
就是 watchdog 的 `0x8badf00d`。

**为什么停机用 `request_desktop_shutdown(grace, total)` 而不是 `request_shutdown()`**：
后者预算固定 55 秒，前台/主线程等 55 秒等于被杀。前者是同一个停机协调器上的两阶段
入口（1.5 s 宽限 → 收口流式连接 → 总计 5 s），参数是 `Duration`。

## 3. C ABI 与错误码

```c
int32_t agent2api_start(const char *home, const char *ui, uint16_t port);
int32_t agent2api_stop(void);
bool    agent2api_is_running(void);
```

| 码 | 常量 | 何时返回 |
|---:|---|---|
| `0` | `OK` | 已监听 / 已停止 / 本来没跑 |
| `-100` | `ERR_NOT_INITIALIZED` | 建运行时失败、`bootstrap` 失败、启动阶段 panic |
| `-101` | `ERR_BAD_ARGS` | `home` 为空、`port == 0`、空指针、建不出数据目录 |
| `-102` | `ERR_START_FAILED` | 端口冲突 / 监听器装不起来 / 等启动超时 |

参数约定：

- `home`：必填，NUL 结尾。空指针或空串 → `-101`。目录不存在会被 `create_dir_all` 建出来。
- `ui`：**可以是 `NULL`**。空指针与空串都当「不托管前端资源」。这是与 Android 的唯一
  参数差异（JNI 那边传空串表示无 UI，C 这边多接受一个 `NULL`）。
- `port`：`u16`，`0` 视为参数错误（不是「随机端口」）。

Swift 侧把错误码翻成 `LocalGatewayFailure`，`lastErrorText` = 一句话 + `（code N）`，
落在 `UserDefaults` 键 `agent2api_gateway.lastError`（对应 Android 的
SharedPreferences `agent2api_gateway` / `lastError`）。

## 4. 为什么 `panic = "unwind"`（本 crate 自成 workspace 的唯一原因）

**panic 穿过 FFI 边界**在 iOS 上的表现是 `std::terminate` → `SIGABRT`：用户看到的是
「点一下启动就闪退」，日志里只有一行 `Aborted`。

防护分两层，缺一不可：

1. 每个入口都包在 `catch_unwind` 里（`guard()`；`agent2api_is_running` 单独包）；
2. **`panic` 必须是 `unwind`**。`panic = "abort"` 下 `catch_unwind` 压根不会返回 ——
   它抓到的不是 panic，是进程被 `abort()` 带走。

而 `desktop-tauri/src-tauri/Cargo.toml` 的 workspace 根写的是
`[profile.release] panic = "abort"`。Cargo 的 profile **只认 workspace 根**，成员 crate
里写 `[profile.*]` 会被忽略。所以本 crate **单开一个 workspace**（`Cargo.toml` 里的
空 `[workspace]`），自带 profile 与 Cargo.lock，用 `--manifest-path` 构建。

## 5. 未签名 IPA 里本机网关能跑起来的前提

这一节解释「为什么 iOS 上没有 JIT，网关却还能跑 WASM 插件」，以及哪些前提不成立时
本机网关就是不可用（而不是慢）。

### 5.1 无 JIT → WASM 走 Pulley 解释器

iOS 不允许在数据页上取执行权（`MAP_JIT` 需要 `com.apple.security.cs.allow-jit`
 entitlement，App Store 与未签名 IPA 都没有）。wasmtime 的 cranelift 后端必须分配
可执行内存，因此**在 iOS 上不可用**。

仓库已经为此写了分支（`server/src/server/core/plugin_host/wasm/compilation.rs`）：

```rust
// A2A-PLATFORM: iOS 禁止在数据页上取执行权（没有 JIT），cranelift 无法分配可执行内存。
// 主动声明"不可 JIT"，让 configure_compatible_target() 切到 Pulley 解释执行。
#[cfg(all(target_arch = "aarch64", target_os = "ios"))]
fn jit_supported() -> Result<(), String> {
    Err("iOS 不支持 JIT（无法分配可执行内存）".to_string())
}
```

配套条件：

- `server/Cargo.toml` 的 wasmtime features 里**必须**有 `pulley`
  （`wasmtime = { … features = [..., "pulley", ...] }`，已有）；
- 编译目标必须是 **`aarch64-apple-ios`**（真机 arm64）。Pulley 目标按宿主位宽/字节序
  选 `pulley64` / `pulley32`，选错会在实例化时失败。

**后果（要在 UI 上说清）**：WASM 插件是**解释执行**，不是编译执行。同一个插件在
桌面端和 iOS 上的耗时不是一个量级；重计算型插件在手机上会明显慢。这是平台限制，
不是本 crate 的配置问题。

### 5.2 网关本身是纯 Rust native 代码，不受 JIT 限制

HTTP 服务、SQLite、上游转发、插件包管理全是 native，照常跑。只有 WASM 插件那一段
降级成解释执行。

### 5.3 「未签名 IPA」的含义

仓库的 `.github/workflows/ios-ipa.yml` 打的是 **未签名** IPA（`CODE_SIGNING_ALLOWED=NO`），
用户自己用 Sideloadly / AltStore / TrollStore / 自签工具重签后安装。对本机网关的影响：

- **不受影响**：链进主二进制的 `.a`、`127.0.0.1` 监听、SQLite、`Application Support` 目录。
- **受影响的只有后台存活**：App 进后台后能活多久由 iOS 决定（见 5.4）。
- 重签不改变任何代码路径 —— 本机网关没有依赖任何 entitlement 或私有 API。

### 5.4 后台存活不是本 crate 的事

Android 靠 `GatewayForegroundService`（前台服务 + WakeLock）保证常驻；**iOS 没有等价物**。
后台/前台切换由 `App/KeepAlive/`（静音音频 + watchdog）负责，与本 crate 正交。
本 crate 只回答「起 / 停 / 在不在跑」，不处理前后台切换。

所以「本机网关可用」的准确含义是：**App 在前台时网关在 `127.0.0.1:PORT` 上可用；
App 被系统挂起时请求会失败**。UI 不要承诺「后台常驻」。

## 6. 怎么构建 `.a`

本 crate **不在** `desktop-tauri/src-tauri` 的 workspace 里，必须用 `--manifest-path`
（或先 `cd platform/native/ios`）：

```bash
rustup target add aarch64-apple-ios

# rquickjs-sys 在 iOS 上要现场跑 bindgen，必须有 libclang。
# Xcode 自带一份：$(xcrun --find clang)/../../lib
export LIBCLANG_PATH="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib"

cargo build --release --target aarch64-apple-ios \
  --manifest-path platform/native/ios/Cargo.toml -p agent2api-ios
```

产物：

```text
platform/native/ios/target/aarch64-apple-ios/release/libagent2api_server.a
```

（不设 `CARGO_TARGET_DIR` 时按 Cargo 默认落在该 workspace 的 `target/` 下。）

自检（与 CI 断言同口径）：

```bash
nm -gU platform/native/ios/target/aarch64-apple-ios/release/libagent2api_server.a \
  | grep -E '_agent2api_(start|stop|is_running)'
# 期望三行：
#   _agent2api_start
#   _agent2api_stop
#   _agent2api_is_running

lipo -info libagent2api_server.a       # Non-fat file … architecture: arm64
file libagent2api_server.a             # current ar archive
```

不装 iOS SDK 也能做一次**语法层**自检（只编本 crate 与依赖的 host 版本，产物无用）：

```bash
cargo check --manifest-path platform/native/ios/Cargo.toml
```

### 模拟器

模拟器与真机的 Rust triple 不同，链错了是
`building for iOS Simulator, but linking in object file built for iOS`：

| 场景 | triple |
|---|---|
| 真机 arm64 | `aarch64-apple-ios` |
| Apple Silicon 模拟器 | `aarch64-apple-ios-sim` |
| Intel 模拟器 | `x86_64-apple-ios` |

`App.xcodeproj` 的 Run Script 按 `PLATFORM_NAME` / `ARCHS` 自动选；手工构建时要自己选对。

## 7. Xcode 怎么链接

### 7.1 工程里已经配好的（本次改动）

| 位置 | 内容 |
|---|---|
| `PBXGroup` | 新增 `LocalGateway` 组（`App/LocalGateway/`），两份 Swift 挂进去 |
| `PBXSourcesBuildPhase` | `LocalGateway.swift`、`LocalGatewayPlugin.swift` |
| `PBXNativeTarget.buildPhases` | 新增 `Build libagent2api_server.a`（`PBXShellScriptBuildPhase`，`/bin/sh`，`alwaysOutOfDate = 1`） |
| 目标 Debug / Release `buildSettings` | `LIBRARY_SEARCH_PATHS += $(BUILT_PRODUCTS_DIR)`、`OTHER_LDFLAGS += -lagent2api_server -lc++ -framework Security -framework CoreFoundation -framework SystemConfiguration`、`ENABLE_USER_SCRIPT_SANDBOXING = NO` |

`ENABLE_USER_SCRIPT_SANDBOXING = NO` 是必需的：脚本要 `cp` 到 `$(BUILT_PRODUCTS_DIR)`
并读仓库里的 `Cargo.toml`，沙箱化会让它被静默拦住。

### 7.2 Run Script 的三个来源（按优先级）

```
App/LocalGateway/libagent2api_server.a   ← ios-ipa-any.yml 的 resolve-lib 取回真库后放进来
        ↓ 没有
cargo build --release --target <triple> -p agent2api-ios   （真库，开发机装了 Rust 时）
        ↓ 没有 cargo / 没有 manifest / cargo 失败
占位桩（内联 C 源码 → xcrun clang → xcrun libtool -static）
```

**脚本永不失败构建**：全程 `exit 0`，失败只打 `warning:`。没有 Rust 工具链不该阻塞
一个只想打包 UI 的人。

占位桩的语义是「库没链上」：

- 导出同样的三个符号，`agent2api_start` 恒返回 `-100`；
- 额外导出 `agent2api_is_placeholder_stub`（数据符号，值为 1）；
- `LocalGateway.swift` 用 `dlsym(RTLD_DEFAULT, "agent2api_is_placeholder_stub")`
  探到它就把 `available` 判成 `false`，UI 因此不会谎报「本机网关可用」；
- 桩里的 `agent2api_is_running` 读了一次该标记，防止 `-dead_strip` 把它摘掉、
  导致 dlsym 查不到而误判成真库。

### 7.3 为什么用 `-l` 而不是把 `.a` 拖进 Frameworks 阶段

`-lagent2api_server` + `LIBRARY_SEARCH_PATHS` 让 `.a` 的位置可以变（CI 预置 / 现场编译 /
占位桩三条路径都落到 `$(BUILT_PRODUCTS_DIR)`），工程文件里不需要登记一个"可能不存在"
的文件引用 —— 那种引用在文件缺失时会让 Xcode 直接报红，正是我们要避免的。

### 7.4 链接参数为什么带那三个 framework

- `-lc++`：依赖树里有 C++ 目标（wasmtime / cranelift 那侧），静态链时要显式给出。
- `-framework SystemConfiguration`：`reqwest` 的 `system-proxy` feature 走
  `hyper-util` 的 `client-proxy-system`，Apple 平台读系统代理要这个框架。
- `-framework Security` / `-framework CoreFoundation`：同族依赖（钥匙串 / CF 类型）兜底。

> 这一组是**依据依赖树推断**的、没有在真机上验过。第一次真编译若报
> `Undefined symbols: _SCDynamicStoreCopyProxies` / `_SecItemCopyMatching` 之类，
> 往这里补对应 framework；报 `ignoring duplicate libraries` 则可以删。见第 8 节。

### 7.5 JS 侧插件注册（已接线，无需工程外改动）

Capacitor 只认 `CAPBridgeViewController.capacitorDidLoad()` 一个注册点，且必须在 WebView
开始导航之前完成（依据见 `App/AppDelegate.swift` 里 `KeepAliveBridgeViewController` 的注释）。

全 App 只有一个桥控制器 `KeepAliveBridgeViewController`（`AppBridgeViewController` 的子类，
也是唯一的 rootViewController）：它在 `capacitorDidLoad()` 里注册 KeepAlive 与 LocalGateway
两个插件，`ImageSaver` / `ExternalUrl` 由父类 `AppBridgeViewController` 注册。

> 2026-12 修复（`fix/ios-plugin`）：这里原先写的是「把根视图换成
> `LocalGatewayBridgeViewController()` 即可启用」。那个子类从未被装成根视图，于是插件
> 恒为未注册 —— JS 侧 `Capacitor.isPluginAvailable('LocalGateway')` 恒为 `false`，首屏
> 「用本机网关」永远不可用，且与 `libagent2api_server.a` 有没有链上无关。该类已删除，
> 注册统一收在 `AppDelegate.swift` 一处。

## 8. 现状与未完成（真机仍 `NOT RUN`）

### 8.0 已修复（2026-12-11）：`runtime_capacity/monitor.rs` 在 iOS 上编译不过

> 下面这张表是**当时的**诊断记录，留着是为了说明「为什么 iOS 上会撞到 sysinfo」；
> 结论已经变了 —— **这条阻断已修**，`ios-native.yml` 现在能编出 `.a`。修法见本节末尾。

`sysinfo` 已经从 `server/Cargo.toml` 的通用依赖挪到
`[target.'cfg(not(target_os = "ios"))'.dependencies]`（`ios-build #1` 实测的
`libc::proc_pidinfo` E0425）。但**代码侧的 `use` 没有跟着挪**，于是 iOS 目标上
这个 crate 根本不存在：

```text
desktop-tauri/src-tauri/server/src/server/core/runtime_capacity/monitor.rs
```

模块链是干净的（没有任何 `#[cfg]` 挡着，所以它一定被编进去）：

```text
lib.rs:29            pub mod server
server/mod.rs:144    mod core
core/mod.rs:143      pub(crate) mod runtime_capacity
runtime_capacity/mod.rs:2   mod monitor
```

会报错的 10 处（`monitor.rs`，共 183 行）：

| 行 | 代码 | 预期诊断 |
|---:|---|---|
| 5 | `use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};` | E0432 unresolved import |
| 22 | `system: System,`（`struct Monitor`） | E0412 cannot find type |
| 42 | `sysinfo::set_open_files_limit(0);` | E0433 could not find `sysinfo` |
| 43 | `System::new()` | E0433 |
| 50 | `Pid::from_u32(std::process::id())` | E0433 / E0425 |
| 51 | `ProcessesToUpdate::Some(&[pid])` | E0425 |
| 52 | `ProcessRefreshKind::nothing()` | E0425 |
| 74 / 79 | `fn platform_available_memory(system: &System, …)`（两个平台分支） | E0412 |
| 163 | `fn cgroup_available_memory(cgroup: &sysinfo::CGroupLimits)` — 外层是 `#[cfg(not(target_os = "linux"))]`，**iOS 命中这一支** | E0433 |

> **2026-12-11 已修，取的是方案 ①**：`monitor.rs` 里 sysinfo 那一整块都进了
> `#[cfg(not(target_os = "ios"))]` —— `use sysinfo::{…}`（L5）、`struct Monitor` 的
> `system: System` 字段（L22）、`set_open_files_limit` / `System::new` / `Pid` 那些调用
> （L46 起）都在门里；iOS 侧另给 `#[cfg(target_os = "ios")] fn fallback() -> Resources`（L29），
> `sample()` 在 iOS 上直接返回它。**容量统计在 iOS 上退化成静态缺省值**，不影响本机网关的
> 启动、监听与转发。`ios-native.yml` 已能编出 `libagent2api_server.a`（57.8 MB），
> `ios-ipa-any.yml` 的 `resolve-lib` 也验证过它能被 `force_load` 进 IPA。

**其余模块的静态扫描结论**：把 `server/` 下 1204 个 `.rs` 全扫了一遍
（`sysinfo` / `windows` crate / `/proc` / `membarrier` / `prctl` 等 iOS 敌意模式），
命中 106 处、17 个文件，逐条按「模块链 cfg + 文件内括号层级 cfg」求值后，
**除上面这一个文件外全部被 `#[cfg]` 排除或本来就编得过**：

- `#[cfg(windows)]` 门控的 44 处（`dsh_windows`、`windows_service/{control,security}`、
  `desktop_credentials/autoclaw/crypto`、`process_guard` 的 `mod platform`、
  `compilation/private.rs` 的 `protect`、`claude_subscription/private_fs`、
  `qoder_umid/discovery` 等）；
- `#[cfg(target_os = "linux")]` 门控的 `update/systemd/*`、`desktop_launch/linux.rs`；
- `desktop_launch/windows.rs` 用 `#[path]` 做的三路二选一：
  `#[cfg(windows)] mod platform;` / `#[cfg(target_os="linux")] mod platform;` /
  `#[cfg(not(any(windows, target_os = "linux")))] mod platform { … }` ——
  **iOS 走最后那支内联实现**，`windows/platform.rs` 与 `linux.rs`（各自的 sysinfo 用法）
  都不会被编译；
- `compilation.rs` 的 `membarrier` 探针在
  `#[cfg(all(target_arch = "aarch64", any(target_os = "linux", target_os = "android")))]`
  里，iOS 取的是同一个函数名的第三个定义（返回 `Err("iOS 不支持 JIT…")`）；
- `system_info.rs:112` 的 `/proc/1/cgroup` 读取**编得过**（iOS 上只是 `read_to_string`
  返回 `Err`，`in_container()` 落到 `false`），属行为差异不是编译错误。

> 扫描只覆盖「已知的 iOS 敌意模式」。类型层面的问题（比如某个 `#[cfg]` 分支的返回值
> 对不上）只有 `rustc` 能发现，见 8.1 第一条。

### 8.1 其余未完成项

- **本机没有编译过**（CI 编过了）：本任务所在主机没有 `cargo` / `rustc` / `swift` / `xcodebuild`
  （`where.exe` 全部 not found）。本次只做了三层静态校验：
  Rust 源码 tree-sitter 语法树无 ERROR；两份 Swift 的 tree-sitter 语法树无 ERROR
  （`@_silgen_name` 的无体声明先投影成有体形态，因为 Swift 语法器不建模 C 声明）；
  `project.pbxproj` 用 OpenStep plist 解析器做了对象图校验（57 对象 / 0 悬空引用 /
  0 孤立对象 / `shellScript` 反解析逐字一致）。
- **`.a` 已产出（CI）**：`ios-native.yml` 在 macOS runner 上编出
  `libagent2api_server.a`（57.8 MB，`aarch64-apple-ios`），第 6 节的命令即 CI 走的链路；
  `rquickjs` bindgen 与 `wasmtime` Pulley 在 iOS 上的行为已由实编验证。
  **注意**：`ios-native` 近 3 次（#6 / #7 / #8）都失败，`resolve-lib` 复用的可能是
  12-10 05:15 UTC 的旧产物 —— 见 `docs/release/RELEASE.md` §8 末尾的说明。
- **依赖层风险已验证可行**：`agent2api-server` 的依赖树里有 wasmtime / cranelift、
  `rusqlite`(bundled)、`rquickjs`、`ring` 这些对目标平台敏感的项 —— CI 实编通过，
  说明这条链路成立；本地复现时若红，先查工具链（`LIBCLANG_PATH` / SDK），再查依赖。
  （本 crate 只用了 `build_runtime` / `WORKER_STACK_BYTES` / `bootstrap` /
  `start_managed` / `ServerHandle`。）
- **同一进程内 `stop()` 之后再次 `start()` 未验证**。gateway 侧有若干进程级一次性初始化
  （日志库、配置快照、SQLite 连接的 `OnceLock` 语义），重复 bootstrap 可能失败 ——
  那种情况会返回 `-100`/`-102` 并被 `catch_unwind` 兜住，不会崩进程，但「切一次再切回来」
  这条路径没跑过。
- **`dlsym` 能否看到主二进制的符号未验证**：占位桩检测依赖它。最坏情况是占位桩链上了
  但标记查不到 → `available` 报 true、`start()` 返回 -100 并落进 `lastError`
  （失败可见，不是静默）。真库路径不受影响（入口符号是链接期引用，不存在就编译不过）。
- **`local_panel` 用的是 headless 默认值 `false`**：它的语义是「是否有本地面板窗口」并
  影响 OAuth 本地回调，iOS 该不该置 `true` 没有定论；先不猜，接线时按登录流程实测再定。

## 9. CI 需要怎么配合

**现在的分工**（2026-12-11）：`.github/workflows/ios-native.yml` 负责**编** `.a`
（`aarch64-apple-ios`，产物作为 artifact `libagent2api_server.a`）；
`.github/workflows/ios-ipa-any.yml` 的 **`resolve-lib`** job 负责**取回**它 —— 按
「7 天内、main 分支、最近一次 ios-native」找 artifact，下载、`nm` 验三个入口符号、
算出 sha256，再放进 `App/LocalGateway/libagent2api_server.a` 给 `xcodebuild` 用。

也就是说：**真正把真库塞进包里的不是 `ios-ipa.yml`，而是 `ios-ipa-any.yml` 的 `resolve-lib`**。
`ios-ipa.yml` 既不编 `.a` 也不下载真库，Run Script 只能退到占位桩（IPA ≈4.1 MB，
本机网关 `available=false`）；真库包只能由 `ios-ipa-any.yml` 出（IPA ≈36.3 MB）。

要在**单条** workflow 里自己编（例如临时绕过 `resolve-lib`），就在 `xcodebuild` 之前加一步：

```yaml
      - name: 编译 iOS 静态库（本机网关）
        working-directory: .
        run: |
          rustup target add aarch64-apple-ios
          export LIBCLANG_PATH="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib"
          cargo build --release --target aarch64-apple-ios \
            --manifest-path platform/native/ios/Cargo.toml -p agent2api-ios
          nm -gU platform/native/ios/target/aarch64-apple-ios/release/libagent2api_server.a \
            | grep -E '_agent2api_(start|stop|is_running)'
          mkdir -p desktop-tauri/mobile/ios/App/App/LocalGateway
          cp platform/native/ios/target/aarch64-apple-ios/release/libagent2api_server.a \
             desktop-tauri/mobile/ios/App/App/LocalGateway/libagent2api_server.a
```

**约定的路径与命名（Run Script 就是按这个找的）**：

| 项 | 值 |
|---|---|
| 文件名 | `libagent2api_server.a`（`lib` 前缀 + `agent2api_server`，`-l` 就是按这个找） |
| 放的位置 | `desktop-tauri/mobile/ios/App/App/LocalGateway/libagent2api_server.a` |
| 架构 | `arm64`（`aarch64-apple-ios` 产物，非 fat） |
| 产物来源 | `platform/native/ios/target/aarch64-apple-ios/release/libagent2api_server.a` |

注意 `npx cap sync ios` 会重写 `ios/App/App.xcodeproj` 之外的生成文件，但
`App/LocalGateway/` 是我们自己加的目录，不受影响；`libagent2api_server.a` 属于构建产物，
**不入库**（`desktop-tauri/mobile/ios/.gitignore` 可以考虑加一行，非必需）。

`.a` 已经作为 artifact 单独上传（`ios-native.yml` 传 `libagent2api_server.a` / `libagent2api_server.a-macos-26`，
`ios-ipa-any.yml` 的 `resolve-lib` 按名字取），所以排查「IPA 里到底链了真库还是占位桩」时
不用重跑整条 ipa job：真库的 IPA 里 `strings App | grep` 不到
`agent2api_is_placeholder_stub`。
