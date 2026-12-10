<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 交叉编译 `libagent2api_server.so`（`aarch64-linux-android`）

> 状态（2026-12-10）：**要点 + 已落地**。crate 在 [`platform/native/android`](../native/android/README.md)，
> `.so` 由 `android-build.yml` 的 `native-lib` job 真编译（NDK r27 / Rust stable / 16 KB 页对齐），
> `assemble` 再放进 `app/src/main/jniLibs/arm64-v8a/` 打包并断言 APK 内含该 `.so`。
> **未做**：本机（Windows）没有照第 8 节逐条跑过，真机 `NOT RUN`。
> 配套：`platform/android/README.md`（设计）、`platform/android/GatewayRuntime.kt`（JNI 符号）。

## 1. 目标与落点

| 项 | 值 |
|---|---|
| target triple | `aarch64-linux-android`（只出 `arm64-v8a`） |
| 最低 API | `24`，与 `desktop-tauri/mobile/android/variables.gradle` 的 `minSdkVersion` 一致 |
| 产物名 | `libagent2api_server.so`（`System.loadLibrary("agent2api_server")` 认这个名字） |
| 拷贝到 | `desktop-tauri/mobile/android/app/src/main/jniLibs/arm64-v8a/libagent2api_server.so` |
| NDK | **r27**（LTS，`27.2.12479018`）。r26 及以下没有 16 KB 页的链接开关；r28 起 16 KB 是默认值，就不必再显式传 |

`jniLibs/` 是 AGP 的约定目录：放进去的 `.so` 会被原样打进 APK 的 `lib/arm64-v8a/`，
`build.gradle` 里不需要额外配置（除非要 `abiFilters`，见第 6 节）。

## 2. 前置

```bash
rustup target add aarch64-linux-android

# 确认 NDK r27：
#   Linux / macOS   $ANDROID_HOME/ndk/27.2.12479018
#   Windows         %LOCALAPPDATA%\Android\Sdk\ndk\27.2.12479018
```

## 3. 链接器配置：用环境变量，**不改仓库的 `.cargo/config.toml`**

仓库根的 `.cargo/config.toml` 只管 `target-dir`，`desktop-tauri/src-tauri/.cargo/config.toml`
那段是 Linux x86-64 的 rustflags。**不要在任一份里加 android 段**：Cargo 合并多层配置时
rustflags 会重复拼接，而且改共享文件会波及桌面端与 Docker 构建。环境变量隔离最干净。

```bash
export NDK="${ANDROID_HOME}/ndk/27.2.12479018"
export TOOLCHAIN="${NDK}/toolchains/llvm/prebuilt/linux-x86_64"

# 链接器用 24 号 clang 包裹脚本 —— 那个 24 是「最低 API 24」，不是 NDK 版本号
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="${TOOLCHAIN}/bin/aarch64-linux-android24-clang"
export CC_aarch64_linux_android="${TOOLCHAIN}/bin/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="${TOOLCHAIN}/bin/llvm-ar"
export CARGO_TARGET_DIR="${PWD}/target-android"
```

Windows 本机把路径换掉，注意链接器在 Windows 上是 `.cmd`：

```powershell
$NDK = "$env:LOCALAPPDATA\Android\Sdk\ndk\27.2.12479018"
$Toolchain = "$NDK\toolchains\llvm\prebuilt\windows-x86_64"
$env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = "$Toolchain\bin\aarch64-linux-android24-clang.cmd"
$env:CC_aarch64_linux_android = "$Toolchain\bin\aarch64-linux-android24-clang.cmd"
$env:AR_aarch64_linux_android = "$Toolchain\bin\llvm-ar.exe"
$env:CARGO_TARGET_DIR = "$PWD\target-android"
```

`CARGO_TARGET_DIR` 单开一个目录，免得和桌面端共用 `target/` 时把 x86-64 产物混进来。

## 4. 16 KB page 对齐（r27 必须显式开）

**为什么要**：Android 15（API 35）起，部分 arm64 设备把内存页从 4 KB 换成 16 KB。
只按 4 KB 对齐链出来的 `.so` 在这类设备上**加载即失败**（`dlopen` 报
`has bad ELF alignment`）。Google Play 对面向 API 35 的新提交自 2025-11 起也强制要求。
本项目走自签/官网分发，商店门槛不直接卡，但设备侧的加载失败一样会发生。

**怎么开**：NDK r27 支持但**不默认**，要手动传链接参数：

```bash
export RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"
```

- Rust 没有 `APP_SUPPORT_FLEXIBLE_PAGE_SIZES` 这类开关（那是 ndk-build / CMake 的），
  走 clang 链接器时只能直接传 `-z max-page-size`。
- 别用 `-Wl,-z,common-page-size=16384` 顶替：那会让代码段按 16 KB 补齐、
  文件明显变大，而且并不解决 LOAD 段对齐。
- 一旦 NDK 升到 r28，这条可以删（r28 默认 16 KB）。

**怎么验**：

```bash
"${TOOLCHAIN}/bin/llvm-readelf" -lW libagent2api_server.so | grep -A1 LOAD
# 每个 LOAD 行末要看到 Align  0x4000
# 看到 0x1000 就说明 RUSTFLAGS 没生效（或被 .cargo/config.toml 的 rustflags 串了前缀）
```

**APK 侧还有两道**：

1. `packaging { jniLibs { useLegacyPackaging = false } }`（AGP 默认值，**别改成 true**）。
   压缩存储的 `.so` 在运行时会被解压到缓存目录，对齐信息随之失效。
2. 打包后校验：`zipalign -c -P 16 -v 4 app-release.apk`。`-P 16` 是「按 16 KB 页对齐
   无压缩的 `.so`」，不带它就只按 4 KB 检查，查不出问题。

## 5. 完整命令

```bash
# 1) 环境（第 3 节）
# 2) 编（crate 已落地：platform/native/android/Cargo.toml，包名 agent2api-android）
cargo build --release --target aarch64-linux-android \
  --manifest-path platform/native/android/Cargo.toml -p agent2api-android

# 3) 拷到 jniLibs（路径按第 1 节；CI 里由 download-artifact 直接落到这里，不入库）
install -D -m 0644 \
  target-android/aarch64-linux-android/release/libagent2api_server.so \
  ../desktop-tauri/mobile/android/app/src/main/jniLibs/arm64-v8a/libagent2api_server.so
```

`-p` 的包名：现有 `agent2api-server` crate 只产出 bin（`Cargo.toml` 里 `autobins = false`
+ 显式 `[[bin]]`），**不能直接当 `.so`**。Android 侧用的是独立 crate `agent2api-android`
（`crate-type = ["cdylib"]`，自成 workspace，见第 7 节）。

## 6. ABI 过滤

只带 `arm64-v8a`。`variables.gradle` 目前没有 `abiFilters`，加的时候别写成「全 ABI」：

```groovy
android {
    defaultConfig {
        ndk { abiFilters 'arm64-v8a' }   // 真要模拟器调试再单开 x86_64，别默认带上
    }
}
```

x86_64 只能给模拟器用；把 32 位 ARM 也编进去等于给每个用户多发一份几百 KB 的库，
而 minSdk 24 的真机基本都是 64 位。

## 7. native 侧（已落地，2026-12-10）

| 项 | 说明 |
|---|---|
| wrapper crate | `platform/native/android`：`crate-type = ["cdylib"]`、`lib.name = "agent2api_server"`、自成 workspace。不塞进 `desktop-tauri/src-tauri/server/` |
| 启动映射 | `GatewayRuntime.start(home, ui, port)` → 拉起 `agent2api-server` 的启动入口（把 `home` 当 `AGENT2API_PROXY_HOME`、`port` 当 `AGENT2API_PROXY_PORT`、**强制绑 `127.0.0.1`**） |
| JNI 符号 | `Java_com_agent2api_platform_JniBridge_start/stop/isRunning`，与 `GatewayRuntime.kt` 里的 `JniBridge` 严格对齐；CI 用 `llvm-nm -D --defined-only` 逐个断言 |
| panic 策略 | `[profile.release] panic = "abort"` + 入口 `catch_unwind`；panic 穿过 JNI 边界 = 整进程崩 |
| 日志 | `android_logger`，tag 用 `A2A/GatewayRuntime`，`adb logcat -s A2A/GatewayRuntime A2A/GatewayService` 一起看 |
| 体积 | release 开 `strip = "symbols"`（导出符号保留，只去调试信息），并确认 `llvm-nm -D` 三个 JNI 符号还在 |

⚠️ 表里「启动映射 / panic / 日志」是 crate 的实现方式，细节见
`platform/native/android/README.md`；**真机侧仍未验证**（`NOT RUN`）。

## 8. 校验清单（编完逐条过）

- [ ] `llvm-readelf -lW libagent2api_server.so | grep LOAD` 每行 `Align 0x4000`
- [ ] `llvm-readelf -d libagent2api_server.so | grep -i textrel` **无输出**（有 TEXTREL 的设备拒载）
- [ ] `llvm-nm -D --defined-only libagent2api_server.so | grep Java_com_agent2api_platform_JniBridge_` 三个符号都在
- [ ] `file libagent2api_server.so` → `ELF 64-bit LSB shared object, ARM aarch64`
- [ ] 打进 APK 后 `unzip -l app-release.apk | grep libagent2api_server` 路径是 `lib/arm64-v8a/`
- [ ] `zipalign -c -P 16 -v 4 app-release.apk` → `Verification successful`
- [ ] 真机 `adb logcat -s A2A/GatewayRuntime` 出现「libagent2api_server.so 已加载」，
      而不是 `java.lang.UnsatisfiedLinkError`
- [ ] 前台服务起来后 `adb shell dumpsys power | grep agent2api` 能查到 WakeLock 持有者

## 9. 踩坑

- **`UnsatisfiedLinkError` 九成是打包问题，不是编译问题**：`.so` 没进 `jniLibs/arm64-v8a/`、
  或进了但被 `abiFilters` 排掉、或 `useLegacyPackaging = true` 让对齐失效。
  先 `unzip -l` 确认包里有没有，再查加载。
- **`aarch64-linux-android24-clang` 里的 `24` 是 API 门槛**。写成 `...34-clang` 编出来的
  `.so` 在 API 24–33 的设备上加载失败（符号版本对不上）。
- **别把 `.so` 提交进仓库**。`.gitignore` 目前没有 `jniLibs/` 规则；真要入库前先想清楚——
  二进制进 git 会让仓库无限膨胀，应由构建流程产出、随 APK 分发。
- **NDK 路径带空格**（Windows 的 `Program Files`）会让 clang 的响应文件解析出错：
  把 NDK 装在不带空格的路径下。
- **构建机与 CI 是两套环境**：CI 的 `android` job 在 Linux runner 上走
  `prebuilt/linux-x86_64`，本机 Windows 走 `prebuilt/windows-x86_64`。命令别互相抄。
- **16 KB 与 `.so` 压缩是两件事**：对齐只在「无压缩存储」时才起作用，
  `useLegacyPackaging = true` 会把前一步的努力全部作废。
