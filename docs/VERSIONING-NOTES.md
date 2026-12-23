# 版本号记录：3.6.7-oem.1

> 这份文档解释 OEM 渠道的版本号怎么定、改哪几处、tag 怎么起，以及 iOS / Android 两端版本字段的差别。
> 上游正式发版流程（`v*` tag → 构建仓库派发 → 安装包发布）仍以 `.agents/skills/release-flow/SKILL.md` 为准，本文只补它没覆盖的 OEM 部分。

## 1. 为什么用 `3.6.7-oem.N`

- **基线是上游 3.6.7**：版本号前半段 `3.6.7` 逐字沿用上游，`-oem.N` 是本渠道在它上面的第 N 个 OEM 包。
- **semver 合法且可判先后**：`3.6.7-oem.2 > 3.6.7-oem.1`，同时 `3.6.7-oem.1 < 3.6.7`（预发布版低于正式版）。客户端「检查更新」按 semver 比较，序号能分出先后。
- **与上游发版彻底隔离**：上游正式版用 `v<版本>` tag，推到源码仓库后由 `build.yml` 派发到构建仓库 `Agent2Builder/agent2api-releases`，产出公开安装包与镜像。OEM 包改用 `oem-v<版本>`，本仓库 CI 里 `ios-ipa.yml` / `ios-build.yml` / `ios-native.yml` 的 `push.tags` 已经是 `['oem-v*']`，正好命中，而上游那条派发链路不会被误触发。
- **三个生态都认**：Cargo、npm、`tauri.conf.json` 都接受带后缀的版本号（release-flow Skill 的 beta 说明已确认这一点）。

## 2. 六处版本号清单（发版"6+2"里的那 6 处）

缺任何一处，都会出现「安装包版本」与「界面显示版本」对不上的问题。

| # | 文件 | 字段 | 本次值 | 谁读它 |
|---|---|---|---|---|
| 1 | `package.json` | 顶层 `version` | `3.6.7-oem.1` | 仓库根元信息、npm 脚本 |
| 2 | `desktop-tauri/package.json` | 顶层 `version` | `3.6.7-oem.1` | 桌面端前端工程的包元信息 |
| 3 | `desktop-tauri/src-tauri/Cargo.toml` | `[package] version` | `3.6.7-oem.1` | 编译进 `env!("CARGO_PKG_VERSION")`：桌面端「关于」与更新检查 |
| 4 | `desktop-tauri/src-tauri/tauri.conf.json` | 顶层 `version` | `3.6.7-oem.1` | Tauri 打包的安装包版本与产物名 |
| 5 | `desktop-tauri/src-tauri/server/Cargo.toml` | `[package] version` | `3.6.7-oem.1` | 网关本体（含 headless `agent2api-server`）的 `CARGO_PKG_VERSION` |
| 6 | `desktop-tauri/mobile/package.json` | 顶层 `version` | `3.6.7-oem.1` | 手机端一切：Android `versionName`、iOS `CFBundleShortVersionString` 的来源、网页端 `APP_VERSION`、产物名 `Agent2API-<版本>.apk` / `.ipa` |

**只改 `[package]` 段**：两个 `Cargo.toml` 里的 `tauri` / `serde` / `tokio` 等依赖版本与本仓库版本无关，动了就是事故。

## 3. 跟着源头走的派生位（不要手改字面量）

| 位置 | 现状 | 谁维护 |
|---|---|---|
| `desktop-tauri/mobile/package-lock.json` | 顶层 `version` 与 `packages[""].version` 都是 `3.6.7-oem.1` | 必须跟 `mobile/package.json` 同步（`npm ci` 对不一致静默容忍，但会留下脏 diff，下次谁跑 `npm install` 又改回去） |
| `desktop-tauri/src-tauri/Cargo.lock` | 只有两个**本地** crate（`workbuddy-proxy-desktop`、`agent2api-server`）的 `version` 改成 `3.6.7-oem.1`，第三方依赖原样 | 正常由 `cargo check` 自动刷新；本次环境没有 cargo，按 crate 名精确定位只改这两行 |
| Android `versionName` | `3.6.7-oem.1`（含后缀） | `android/variables.gradle` 读 `mobile/package.json`，`app/build.gradle` 只引用 `ext.apkVersionName` |
| Android `versionCode` | `3070701` | 由 `variables.gradle` 按 `(major*10000 + minor*100 + patch) * 100 + oem序号` 折算（`3.6.7-oem.1` → `30707*100+1 = 3070701`） |
| iOS `CFBundleShortVersionString` / `CFBundleVersion` | `3.6.7-oem.1` / `1`（字面量，见 §5） | 这次直接写进 `Info.plist` |
| `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js` | 已随版本号重编（`__APP_VERSION__` 与 SW 缓存内容哈希） | `npm --prefix desktop-tauri/mobile run build`；CI 的 `frontend-artifacts` 会逐字节核对，漏编必红 |

> **`versionCode` 公式（唯一口径）**：
> `versionCode = (major*10000 + minor*100 + patch) * 100 + oem序号`
> —— `3.6.7-oem.1` → `(3*10000 + 7*100 + 7) * 100 + 1`
>   = `(30000 + 700 + 7) * 100 + 1` = `30707 * 100 + 1` = **`3070701`**；
> `3.6.7-oem.2` → `30707 * 100 + 2` = **`3070702`**。`oem.N` 全部落在低两位，所以「同一核心版本内只增不减」
> 由公式本身保证（`oem.2 > oem.1`），`oem.2 → oem.1` 的降级安装会被系统按
> `INSTALL_FAILED_VERSION_DOWNGRADE` 拦下。取真实值一律以 `variables.gradle` 的折算为准。

## 4. tag 规则

```
oem-v3.6.7-oem.1
└─┬──┘ └────┬────┘
 前缀      版本号（与六处版本号逐字一致，后缀不许省）
```

- **前缀 `oem-v`**：命中 `.github/workflows/ios-ipa.yml`、`ios-build.yml`、`ios-native.yml` 的 `push.tags: ['oem-v*']`。
- **为什么不用 `v*`**：`v*` 是上游正式发版链路（`build.yml` → 构建仓库 → 公开发布安装包与镜像）。OEM 包不该踩进去。
- **版本号必须与 tag 逐字一致**：比较是按 semver 做的，`3.6.7` 对 `3.6.7-oem.1` 会被判成「当前比线上新」，装 OEM 版的人反而收不到后续 OEM 更新。
- **谁打 tag**：本分支不打 tag。按 `AGENTS.md` 两条红线，tag 由持有发版职责的主代理合并、确认后统一推。

## 5. iOS 与 Android 的版本字段差异

| 维度 | iOS | Android |
|---|---|---|
| 面向用户的版本 | `CFBundleShortVersionString` = `3.6.7-oem.1` | `versionName` = `3.6.7-oem.1` |
| 构建序号 | `CFBundleVersion` = `1`（纯整数） | `versionCode` = `3070701`（32 位整数） |
| 定义在哪 | `desktop-tauri/mobile/ios/App/App/Info.plist`（本次写成**字面量**） | `desktop-tauri/mobile/android/variables.gradle`（从 `mobile/package.json` **派生**） |
| 允许后缀吗 | 允许，但 App Store 提交要求 short version 是纯数字点分三段；带 `-oem.N` 的包只能侧载自签 | `versionName` 允许；`versionCode` 必须是整数，后缀被忽略 |
| 单调性要求 | `CFBundleVersion` 必须递增（同一 App 记录内） | `versionCode` 必须单调不降，否则无法覆盖安装 |
| 本次的取值规则 | `-oem.N` 的序号即构建号：oem.1 → `1`、oem.2 → `2` | `(major*10000 + minor*100 + patch) * 100 + oem序号`；`3.6.7-oem.1` → `3070701`、`3.6.7-oem.2` → `3070702`，序号落在低两位 |
| 谁在 CI 里读它 | `ios-ipa.yml` 直接 `xcodebuild`，**没有**传 `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` | `android-build.yml` 走 `./gradlew`，读 `variables.gradle` 派生的 ext 值 |

> **为什么把 iOS 写成字面量**：`Info.plist` 原本是 `$(MARKETING_VERSION)` / `$(CURRENT_PROJECT_VERSION)` 引用，而本仓库的 `xcodebuild` 不传这两个构建设置，它们的实际值来自 `App.xcodeproj/project.pbxproj` 里的 `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` —— 写成字面量后，IPA 里的键值才是真正的版本号。
> **自动递增（A2A-IOS-BUILD-AUTO-FIX）**：`scripts/prepare-release.mjs`、`scripts/bump-version.mjs`、`scripts/release.mjs` 现在共用 `scripts/lib/release-utils.mjs` 的 `updateIosVersionFiles()`：每次改版本号时同时更新 `Info.plist` 的 `CFBundleShortVersionString` / `CFBundleVersion`，并把 `project.pbxproj` 的 Debug/Release 两份 `MARKETING_VERSION` 与 `CURRENT_PROJECT_VERSION` 一并同步。`CFBundleVersion` 取 `max(-oem.N 的 N, 旧 Build 号 + 1)`；同一版本重复执行保持幂等，因此不会把 Build 号往回写或重复消耗。CI 的 `ios-ipa-any.yml` 会断言 `CFBundleVersion` 为正整数且与 `project.pbxproj` 的 `CURRENT_PROJECT_VERSION` 一致。

## 6. 复用脚本 `scripts/bump-version.mjs`

```bash
# 预演（不写文件）
node scripts/bump-version.mjs --version 3.6.7-oem.2 --dry-run

# 真正落盘
node scripts/bump-version.mjs --version 3.6.7-oem.2
```

- 覆盖 **9 个文件 / 12 处**：§2 的六处 + 两个 lock 文件的 4 处 + `Info.plist` 的 2 处。
- 逐个打印 `before → after`，跑完顺带打印派生值（Android `versionName` / `versionCode`、iOS `CFBundleVersion`）。
- **它打印的 `versionCode` 是旧公式的值**：脚本里 `androidVersionCode()` 仍是
  `major*10000 + minor*100 + patch`（`3.6.7` → `30707`），而 `variables.gradle` 早已改成
  `(…)*100 + oem序号`（`3.6.7-oem.1` → `3070701`）。两者对不上是**已知差异**，本次只改文档、不动脚本；
  判断 APK 的真实 `versionCode` 一律以 `variables.gradle` 的折算为准。
- 先在内存里算完再落盘：任一落点失败（文件缺失、字段数量对不上、JSON 复核失败）→ **一个文件都不写**，退出码 `1`。
- 幂等：对已经是目标值的版本再跑一次，仍然退出码 `0`。
- 无第三方依赖（只用 `node:` 内置模块），Node ≥ 18.17 即可。
- **它刻意不做的三件事**：重编前端产物（`npm --prefix desktop-tauri/mobile run build`）、跑 `cargo check`、打 tag / 提交 / 推送。
- 与 `scripts/prepare-release.mjs` 的关系：上游正式发版继续用 `prepare-release.mjs`（它把 6+2 处一起改，并自动跑 `cargo check` 与 `npm run mobile:build`）。本脚本是 OEM 渠道的最小闭环，负责同样的版本落点 + iOS plist，但把「构建产物重编」留给调用者显式执行。

## 7. 校验

```bash
# JSON 五处
python - <<'PY'
import json
for f in ['package.json','desktop-tauri/package.json','desktop-tauri/mobile/package.json',
          'desktop-tauri/src-tauri/tauri.conf.json']:
    print(f, json.load(open(f, encoding='utf-8'))['version'])
lock = json.load(open('desktop-tauri/mobile/package-lock.json', encoding='utf-8'))
print('mobile/package-lock.json', lock['version'], lock['packages']['']['version'])
PY

# iOS plist
python - <<'PY'
import plistlib
p = plistlib.load(open('desktop-tauri/mobile/ios/App/App/Info.plist','rb'))
print(p['CFBundleShortVersionString'], p['CFBundleVersion'])
PY

# Cargo：只有 [package] 段应命中
grep -n 'version = "' desktop-tauri/src-tauri/Cargo.toml | head -3

# Android：确认 build.gradle 里只有一处 versionName，且仍是变量引用
grep -c 'versionName' desktop-tauri/mobile/android/app/build.gradle
```

一致性快照（`--dry-run` 对当前版本号跑一遍，全部 `before == after` 即一致）。

## 8. 本次已知取舍

1. **Android `versionCode` 已折进 `oem.N`（2026-12-10 改）**：`variables.gradle` 现在是
   `(major*10000 + minor*100 + patch) * 100 + oem序号` —— `3.6.7-oem.1` → `3070701`、`3.6.7-oem.2` → `3070702`。
   旧折算 `30707` 在同核心版本内不区分 oem 序号：既保证不了「只增不减」，也放行了 `oem.2 → oem.1` 的降级安装
   （`INSTALL_FAILED_VERSION_DOWNGRADE`）。现在序号落在低两位，这条口子已经关上。
   **脚本没跟上**：`scripts/bump-version.mjs` 打印的仍是旧公式的 `30707`（见 §6），APK 里的实际值以
   `variables.gradle` 为准。
2. **`project.pbxproj` 的版本构建设置仍是 `1.0` / `1`**：理由与影响见 §5。
3. **`Cargo.lock` 是精确手改**（本机无 cargo）：只动两个本地 crate 的 `version` 行。合并前若有 cargo 环境，跑一次 `cargo check` 复核应无 diff。
4. **前端产物按构建规则精确复现**：`ui/m/mobile.js` 只改 `__APP_VERSION__` 字面量；`ui/sw.js` 的缓存名按 `vite.config.ts` 的算法（`sha256(LF 归一化的 public/sw.js + mobile.js + mobile.css + aliyun-captcha.js)` 取前 12 位）重算，改前值 `8f684ebe95c7` 与入库文件逐字一致，改后 `f14a72ead86b`。合并前仍建议 `npm --prefix desktop-tauri/mobile run build` 再确认一次 `git diff --exit-code -- desktop-tauri/ui` 为空。
