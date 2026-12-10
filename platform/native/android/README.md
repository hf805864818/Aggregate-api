<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Android 本机模式 · 内嵌网关的 JNI cdylib

> 状态（2026-12-10）：**crate 已落地，`.so` 由 CI 真编译**。产物 `libagent2api_server.so`
> 还没有打进 APK，Gradle 工程也还没配置 `abiFilters`（见第 7 节）。
> 上位设计：`platform/android/README.md`（前台服务 / 错误码 / 常量）、
> `platform/android/build-notes.md`（交叉编译要点）、`docs/ADR-001-gateway-ownership.md` 第 3 条。

## 1. 这是哪一层

```
GatewayForegroundService.kt   前台服务：通知渠道 + START_STICKY + WakeLock
        │  GatewayRuntime.start(home, ui, port)
        ▼
GatewayRuntime.kt             JNI 薄壳：加载 .so、把异常归一成错误码、不抛给调用方
        │  Java_com_agent2api_platform_JniBridge_{start,stop,isRunning}
        ▼
libagent2api_server.so        ← 本 crate：只做生命周期，不含业务代码
        │
        ▼
agent2api-server (server crate)   ServerState::bootstrap + start_managed
```

网关本体（配置、SQLite、路由、插件、上游转发）一行都没有复制到本 crate：桌面端、headless
二进制、这个 `.so` 链接的是**同一个 lib**。业务改动落在 `desktop-tauri/src-tauri/server/`。

| 文件 | 作用 |
|---|---|
| `Cargo.toml` | `crate-type = ["cdylib"]`、`lib.name = "agent2api_server"`、自成 workspace、`panic = "unwind"` |
| `src/lib.rs` | 三个 JNI 符号 + 手写 `JNIEnv` 函数表访问 + 网关线程生命周期 |

## 2. 上游真正的启动入口（读代码确认，不是照文档头猜的）

`server/src/lib.rs` 的文档头提到 `server::start`，但**它的签名不是 `start(home, ui, port)`**。
实际可用的公开入口是这三个：

```rust
// desktop-tauri/src-tauri/server/src/server/mod.rs

/// 装配全部服务（开库、迁移、装日志、建 store/service）。同步、阻塞。
pub fn bootstrap(port: u16, host: IpAddr) -> Result<Self, String>;   // impl ServerState

/// 同步绑定端口 + 起监听。返回的句柄可以等停机完成。
pub fn start_managed(state: &ServerState) -> Result<ServerHandle, PortConflict>;

/// 兼容旧调用方：只给一个 oneshot::Sender<()>（发出去 = 请求停机），
/// 无法等待停机完成，因此本 crate 没有用它。
pub fn start(state: &ServerState) -> Result<oneshot::Sender<()>, PortConflict>;
```

三处关键事实：

1. **没有 `home` / `ui` 参数**。数据目录由 `paths::config_dir()` 从环境变量
   `AGENT2API_PROXY_HOME`（旧名 `WORKBUDDY_PROXY_HOME`）读；UI 目录由
   `ServerState::set_ui_dir(&mut self, PathBuf)` 设置，不设 = 只跑 API。
   所以封装里 `home` → 环境变量、`ui` → `set_ui_dir`、端口与监听地址 → `bootstrap(port, host)`。
2. **不依赖 Tauri 类型**。`ServerState` / `ServerHandle` / `PortConflict` 全是纯 Rust 类型；
   `start_managed` 只要求「处在 Tokio 运行时上下文里」（内部 `spawn_task` 走
   `Handle::try_current()`，否则回落到 server crate 的全局兜底运行时）。纯 lib 形态可以启动。
3. `shutdown::start` 是 `pub(super)`，所以外部只有上面那两个入口 —— 走 `start_managed` 不是绕路。

### 封装方式

```text
start(home, ui, port)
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

stop()
  ├─ 取出句柄（没在跑 → 直接 0，Kotlin 侧明确要求这条）
  ├─ 发停机信号 → 线程调 handle.request_desktop_shutdown(1.5s, 5s)
  ├─ 等 handle.wait_shutdown() 完成、运行时 drop
  └─ join 线程 → RUNNING = false → 0

isRunning() → RUNNING.load() && 网关线程未结束（join.is_finished() 兜异常退出）
```

**为什么 `start()` 是同步等待而不是「受理即返回」**：Kotlin 侧要靠返回码决定「前台服务继续
常驻」还是「撤通知 + stopSelf」，返回「已受理」等于把失败吞掉。所以主线程用 `sync_channel`
等网关线程回报；网关实体仍然跑在自己的线程 + 自己的 Tokio 运行时上。

**为什么停机用 `request_desktop_shutdown(grace, total)` 而不是 `request_shutdown()`**：
后者预算固定 55 秒，前台服务 `onDestroy` 里等 55 秒就是 ANR。前者是同一个停机协调器上的
两阶段入口（1.5 s 宽限 → 收口流式连接 → 总计 5 s），参数是 `Duration`，也不需要
`tokio::time::Instant`（省掉一条 tokio 依赖）。

## 3. 错误码

| 码 | 常量 | 何时返回 |
|---:|---|---|
| `0` | `OK` | 已监听 / 已停止 / 本来没跑 |
| `-100` | `ERR_NOT_INITIALIZED` | 建运行时失败、`bootstrap` 失败、启动阶段 panic |
| `-101` | `ERR_BAD_ARGS` | `home` 为空、端口越界、取不到 Java 字符串、建不出数据目录 |
| `-102` | `ERR_START_FAILED` | 端口冲突 / 监听器装不起来 / 等启动超时 |

Kotlin 侧只认自己的错误码表（`0 / -100 / -101 / -102 / -103`），native 返回的非 0 码会被包成
`ERR_NATIVE_CODE(-102)` 并把原始码写进 `lastError` —— 所以上表主要用于**日志定位**。
`isRunning()` 不返回错误码：取不到结论一律 `false`（Kotlin 侧先看 `available`）。

## 4. 为什么 `panic = "unwind"`（这是本 crate 自成 workspace 的唯一原因）

`crate-type = ["cdylib"]` 的产物会被 ART 当作原生库加载。**panic 穿过 FFI 边界**在 Android 上
的表现不是「调用失败」，而是进程级未捕获异常 —— 前台服务直接崩，用户看到的是「一启动就闪退」，
日志里只有一行 `Aborted`。

防护分两层，缺一不可：

1. 每个 JNI 入口都包在 `catch_unwind` 里（`guard()`；`isRunning` 单独包），panic → 错误码；
2. **`panic` 必须是 `unwind`**。`panic = "abort"` 下 `catch_unwind` 压根不会返回 —— 它抓到的
   不是 panic，是进程被 `abort()` 带走。第 1 层在 abort 档位下等于没写。

而 `desktop-tauri/src-tauri/Cargo.toml` 的 workspace 根写的是 `[profile.release] panic = "abort"`。
Cargo 的 profile **只认 workspace 根**，成员 crate 里写 `[profile.*]` 会被忽略。也就是说：
把它挂进 `desktop-tauri/src-tauri` 的 workspace，`panic = "unwind"` 就永远不可能生效。

所以本 crate **单开一个 workspace**（`Cargo.toml` 里的空 `[workspace]`），自带 profile 与
Cargo.lock，用 `--manifest-path` 构建。多一份 lockfile 是代价（不入库，CI 每次现生成）；
换来的是**不动任何既有构建配置**。

> 已存在的 `platform/android/build-notes.md` 第 7 节写的是「`panic = "abort"` + 入口
> `catch_unwind`」—— 那两条互相抵消，等于第 2 层不存在。以本文件为准。

## 5. 为什么 16 KB 页对齐

- Android 15（API 35）起，部分 arm64 设备把内存页从 4 KB 换成 **16 KB**。只按 4 KB 对齐链出来
  的 `.so` 在这类设备上 `dlopen` 直接失败：`has bad ELF alignment`。
- NDK **r27 支持但不默认**，必须显式传 `-C link-arg=-Wl,-z,max-page-size=16384`。
  （r28 起是默认值，那时这条可以删；r26 及以下没有这个开关。）
- 别拿 `-Wl,-z,common-page-size=16384` 顶替：那只会让代码段按 16 KB 补齐、文件变大，
  并不改 `PT_LOAD` 的 `Align`。
- **`.so` 压缩存储会让对齐失效**：APK 里必须是 `useLegacyPackaging = false`（AGP 默认值，
  别改），打包后用 `zipalign -c -P 16 -v 4 app.apk` 复核。

CI 的验收线是 `llvm-readelf -lW` 里**每一个** `LOAD` 段的 `Align` 都是 `0x4000`（第 6 节）。

## 6. 怎么构建

本 crate **不在** `desktop-tauri/src-tauri` 的 workspace 里，所以要用 `--manifest-path`
（或先 `cd platform/native/android`）：

```bash
rustup target add aarch64-linux-android

# 三个环境变量的完整写法（含 Windows / PowerShell 版本）见 platform/android/build-notes.md 第 3 节。
# 三个变量：链接器、CC、以及 16 KB 的 rustflags。
#   链接器 / CC → $NDK/toolchains/llvm/prebuilt/<host>/bin/aarch64-linux-android24-clang
#   CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384

cargo build --release --target aarch64-linux-android \
  --manifest-path platform/native/android/Cargo.toml -p agent2api-android
```

产物：`$CARGO_TARGET_DIR/aarch64-linux-android/release/libagent2api_server.so`
（不设 `CARGO_TARGET_DIR` 时按 Cargo 默认落在 `target/` 下）。

自检（与 CI 断言同口径）：

```bash
llvm-nm -D --defined-only libagent2api_server.so | grep Java_com_agent2api_platform_JniBridge_
llvm-readelf -lW libagent2api_server.so | grep LOAD      # 每行末列 Align 0x4000
file libagent2api_server.so                              # ELF 64-bit LSB shared object, ARM aarch64
```

不装 NDK 也能做一次**语法层**自检（只编本 crate 与依赖的 host 版本，产物无用）：

```bash
cargo check --manifest-path platform/native/android/Cargo.toml
```

CI 侧的 `native-lib` job（`.github/workflows/android-build.yml`）做的正是上面这一串：

1. `rustup target add aarch64-linux-android`；
2. `ls $ANDROID_HOME/ndk` 取最新 NDK，没有就用 `sdkmanager --install "ndk;27.2.12479018"`；
3. 设 `CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER` / `CC_aarch64_linux_android` /
   `CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"`；
4. `cargo build --release --target aarch64-linux-android --manifest-path … -p agent2api-android`；
5. `llvm-nm -D --defined-only` 断言三个符号都在；
6. `llvm-readelf -lW` 断言每个 `LOAD` 段 `Align 0x4000`；
7. 上传 artifact `libagent2api_server.so`。

跑绿 = 「能编出符号与对齐都对的 arm64 产物」，**不等于**「本机模式已验证」（见第 7 节）。

## 7. 现状与未完成

- **`.so` 还没被打进 APK**。`desktop-tauri/mobile/android/app/src/main/jniLibs/arm64-v8a/`
  目录不存在，`app/build.gradle` 也没有 `abiFilters 'arm64-v8a'`。`android-build.yml` 的
  `assemble` job 里那句「当前 APK 不含 libagent2api_server.so（属预期）」仍然成立。
- **没有真机验证**：`NOT RUN`。没有安装、没有 `logcat` 观测。首次接线要看的是
  `adb logcat -s A2A/GatewayRuntime` 是否出现「libagent2api_server.so 已加载」+
  「本机网关已监听 127.0.0.1:3065」。
- **同一进程内 `stop()` 之后再次 `start()` 未验证**。gateway 侧有若干进程级一次性初始化
  （日志库、配置快照、SQLite 连接的 `OnceLock` 语义），重复 bootstrap 可能失败 —— 那种情况
  会返回 `-100`/`-102` 并被 `catch_unwind` 兜住，不会崩进程，但「切一次再切回来」这条路径
  没跑过，别当成已支持。
- **`local_panel` 用的是 headless 默认值 `false`**。它的语义是「是否有本地面板窗口（Tauri）」
  并影响 OAuth 本地回调，Android 该不该置 `true` 没有定论；先不猜，接线时按登录流程实测再定。
- **第一次真编译可能卡在依赖上**：`agent2api-server` 的依赖树里有 wasmtime / cranelift、
  `rusqlite`(bundled)、`rquickjs` 这些对目标平台敏感的项。CI 是这条链唯一的验证手段；
  红了就是依赖层的 Android 支持问题，不是本 crate 的封装问题（本 crate 只用了
  `build_runtime` / `WORKER_STACK_BYTES` / `bootstrap` / `start_managed` / `ServerHandle`）。
- **包名**：本 crate 是 `agent2api-android`。`platform/android/build-notes.md` 第 5 节写的
  「暂定 `agent2api-server-android`」以本文件为准 —— 那个名字没有被创建。
