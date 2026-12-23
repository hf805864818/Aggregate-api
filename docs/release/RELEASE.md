# OEM 发布操作手册

> 面向本仓库的 OEM 渠道（`3.6.7-oem.N`）。上游正式发版（`v*` tag → 构建仓库）走另一条链路，不在这里。
> 版本号怎么定、六处落点、tag 命名规则见 [`docs/VERSIONING-NOTES.md`](../VERSIONING-NOTES.md)；本文只讲**怎么发、怎么验、怎么退**。

---

## 1 全流程一眼看完

```
release.mjs --version 3.6.7-oem.2     改 9 个文件 / 12 处版本 + 重建前端产物 → 提交 → 打 tag oem-v3.6.7-oem.2
        ↓ git push（分支 + tag）
release.yml（tag 触发）                 校验 tag ↔ 版本 → 等 APK/IPA → sha256 → 建 Release（draft）
        ↓
验收清单（§4） → 手动 publish Release
```

三条硬约定：

1. **版本号只由 `scripts/bump-version.mjs` 改**，六处 + 两个 lock + `Info.plist`，手改必漏。
2. **tag 必须逐字等于 `oem-v<package.json version>`**。`release.yml` 第一步就比这个，不一致直接 fail，不往下走。
3. **Release 默认是 draft**。tag 推送没有输入参数，一律先建 draft，人工验收后再 publish。

---

## 2 发版

### 2.1 标准路径（推荐）

```bash
# 0. 在 main（或约定的发版分支）最新 head 上，工作区必须干净
git status --porcelain          # 应为空

# 1. 先自查：版本是否一致、tag 是否已被占用
node scripts/release.mjs --check
#    退出码 0 = 可以发；1 = 有 ✗ 项（不一致 / tag 已存在 / 无 git）

# 2. 预演：只打印 9 个文件 / 12 处 before → after，不写文件
node scripts/release.mjs --version 3.6.7-oem.2 --dry-run

# 3. 真发版：改版本 + 提交 + 打 tag（默认不推）
node scripts/release.mjs --version 3.6.7-oem.2

# 4. 看它打印的后续命令，确认无误后推送
git push origin <当前分支>
git push origin oem-v3.6.7-oem.2
```

`release.mjs` 会做的四件事，以及**不做**的事：

| 做 | 不做 |
|---|---|
| 校验 semver、必须高于当前版本、默认必须带 `-oem.N` | 不跑 `cargo check` |
| 前置体检：工作区干净、tag 本地/远端都查重、HEAD 必须在 `origin/main` 历史上 | 默认不 push（要推加 `--push`） |
| 调 `bump-version.mjs`，随后显式重建前端产物（失败即中止） | 不做任何 force 操作；tag 已存在就失败 |
| 提交 9 个文件 / 12 处版本落点 + 重建的 `ui/m`、`ui/sw.js`（提交前断言变脏文件全部在允许集合内） | 不把无关改动卷进发版提交 |

> **前端产物由脚本重建并提交**：`bump-version.mjs` 只改版本来源；`release.mjs` 会在提交前跑
> `npm --prefix desktop-tauri/mobile run build`，把 `desktop-tauri/ui/m`、`desktop-tauri/ui/sw.js`
> 与 9 个版本文件一起提交。构建失败会直接中止，不会留下旧 `mobile.js` 的 tag。
>
> 该断言也意味着：`--allow-dirty` 只能放行版本落点/前端产物上的既有改动，其它脏文件仍会中止。

### 2.2 手动路径（脚本不可用时）

```bash
node scripts/bump-version.mjs --version 3.6.7-oem.2
npm --prefix desktop-tauri/mobile run build
git add -- package.json desktop-tauri/package.json desktop-tauri/src-tauri/tauri.conf.json \
            desktop-tauri/src-tauri/Cargo.toml desktop-tauri/src-tauri/server/Cargo.toml \
            desktop-tauri/mobile/package.json desktop-tauri/mobile/package-lock.json \
            desktop-tauri/src-tauri/Cargo.lock desktop-tauri/mobile/ios/App/App/Info.plist \
            desktop-tauri/ui
git commit -m "chore(release): oem-v3.6.7-oem.2"
git tag -a oem-v3.6.7-oem.2 -m "OEM 发布 3.6.7-oem.2"
git push origin HEAD && git push origin oem-v3.6.7-oem.2
```

手动路径同样要满足 §1 的第 2 条硬约定，否则 `release.yml` 会拦下来。

---

## 3 等构建

推 tag 会**同时**触发四条 workflow：

| workflow | 干什么 | 阻塞发布吗 |
|---|---|---|
| `release.yml` | 校验 → 等产物 → sha256 → 建 Release | 本体 |
| `ios-ipa.yml` | 未签名 IPA，产物名 **`App-ipa-stub`**（`push.tags: oem-v*` 自带触发）。**不保证**链接真库：它直接 `xcodebuild`，取不到真库就回退占位桩 | 不阻塞：缺 IPA 也照发 |
| `ios-build.yml` | iOS `cargo check` | 不阻塞 |
| `ios-native.yml` | iOS 静态库 `libagent2api_server.a`（`push.tags: oem-v*` 同样命中） | 不阻塞 |

`release.yml` 内部还会**派发**两条（它们没有 tag 触发）：

- `android-build.yml` —— 出 `app-debug-apk`（必需；`assemble` 依赖 `native-lib` 的 `.so`，两个 job 要一起绿）
- `ios-ipa-any.yml` —— 只在「这个提交上没有可复用的 iOS 运行」时才派发（matrix 并行 `macos-26`/`macos-15`/`macos-latest`，见 §5.3）

**iOS 队列能复用就复用**（REL-02）：tag 一推 `ios-ipa.yml` 已经在排队，`release.yml` 会先找这个提交上已有的运行，分两轮：

1. 先找 `completed && success` 的 —— 直接取件；
2. 找不到再看同 `head_sha` 上 `queued` / `in_progress` 的 —— **`gh run watch` 等它跑完**，不重复派发；
3. 等到超时（`WAIT_TIMEOUT_MIN`，默认 40 分钟）或该运行结论非成功，才派发 `ios-ipa-any.yml`。

> 为什么必须这样：只吃 `completed` 会漏掉「tag 刚推、iOS 还在排队」这个**正常**时序 ——
> 那一刻必然没有 completed 的运行，于是每次发布都会多派发一条 `ios-ipa-any`，
> 与 tag 自带的 3 条 macOS workflow 抢同一个池子，本来就排不上的队列更排不上。

**IPA 取件顺序固定**（REL-01 / REL-03）：`App-ipa` → `App-ipa-macos-15` → `App-ipa-macos-26` → `App-ipa-stub`。
前三个是 `ios-ipa-any.yml` 的腿（真库），**`App-ipa-stub` 只作最后兜底**。
`ios-ipa.yml` 曾经和 `ios-ipa-any` 的 `macos-latest` 腿同名 `App-ipa`，而 `release.yml` 又优先复用
`ios-ipa.yml` 的运行 —— 重投时会把 36MB 真库包静默换成 4MB 桩包。改名后这条通路没了，
且 `publish` 会解包断言、命中就告警（见 §4）。

看进度：

```bash
gh run list --workflow=release.yml --limit 3
gh run watch <run-id>                    # 跟着看
gh run view <run-id> --log-failed        # 只看失败步骤
```

正常耗时：Android 约 15–40 分钟（`native-lib` 首次编译最久），iOS 排队不可预期（见 §5）。`build-android` job 超时 120 分钟，`publish` 20 分钟。

---

## 4 验收清单

Release 建好后（默认 draft），逐条过一遍：

```bash
TAG=oem-v3.6.7-oem.2
gh release view "$TAG" --json isDraft,tagName,assets \
  --jq '{draft:.isDraft, tag:.tagName, assets:[.assets[].name]}'
```

- [ ] `tag == oem-v<package.json version>`，且 `tagName` 与预期逐字一致
- [ ] 资产有 **APK**（`Agent2API-<版本>.apk`）+ **SHA256SUMS**；有 IPA 时还有 `Agent2API-<版本>.ipa`
- [ ] `release.yml` 的 `preflight` 日志里出现 `✓ tag ... 与 package.json ... 一致`
- [ ] `build-android` job 绿；`build-ios` 若为红/警告，确认 Release 正文里「IPA 本次缺失」那句是否属实
- [ ] 下载后校验哈希一致：

```bash
gh release download "$TAG" -p 'SHA256SUMS' -p '*.apk'
sha256sum -c --ignore-missing SHA256SUMS
```

- [ ] APK 能装：`adb install -r Agent2API-<版本>.apk`，装完在「关于」里看到的版本号与 tag 一致
- [ ] 若发了 IPA：它是**未签名**的，需自签（Sideloadly / AltStore / TrollStore）才能装；解包后的 `Info.plist`
      `CFBundleShortVersionString` 应为目标版本（如 `3.7.4-oem.N`）、`CFBundleVersion` 为由版本脚本自动递增的正整数（通常为 `N`，且不得低于旧 Build + 1）
- [ ] Release 正文的「IPA 腿」一节写明**本次用的是哪条腿**（`App-ipa` / `App-ipa-macos-15` /
      `App-ipa-macos-26` / `App-ipa-stub`）与 **IPA 的 sha256**（REL-03）
- [ ] 若用的是 `App-ipa-stub`：正文里有「⚠️ 本次发布用的是占位桩包」的引用块，且 `publish` 日志里有
      `::warning::本次发布用的是占位桩包`（REL-01；**不 fail，但必须可见**）
- [ ] Release 正文的变更摘要是本区间的内容（不是上次的），`feat/fix/docs/ci/build/refactor/perf/test` 分组正确，`merge(sN):` 条目在「里程碑」组

**真库 / 占位桩自检**（不看日志，直接验包，REL-01）：

```bash
TAG=oem-v3.6.7-oem.2
gh release download "$TAG" -p '*.ipa' -D ipa-check
IPA="$(find ipa-check -name '*.ipa' -print -quit)"
unzip -p "$IPA" 'Payload/App.app/App' > /tmp/ipa-app 2>/dev/null || true
if [ -s /tmp/ipa-app ] && grep -qa agent2api_is_placeholder_stub /tmp/ipa-app; then
  echo "⚠️ 这份 IPA 链接的是占位桩：能装，但 iOS 本机网关不可用"
else
  echo "✓ 这份 IPA 链接的是真库（未发现 agent2api_is_placeholder_stub）"
fi
```

> **注意**：`release.yml` 产出的 IPA 是「真库包」还是「占位桩包」，**取决于哪条腿出的包**，
> 不是固定值 —— 最省事的判法是看大小（2026-12-11 实测）：
>
> | 来源 | 链接的库 | IPA 大小 |
> |---|---|---|
> | `ios-ipa.yml`（artifact **`App-ipa-stub`**） | 现编占位桩（`libagent2api_server.a` 里只有 `agent2api_is_placeholder_stub` 一套符号） | ≈ **4.1 MB** |
> | `ios-ipa-any.yml` 的三条腿（`App-ipa` / `App-ipa-macos-15` / `App-ipa-macos-26`） | `resolve-lib` 取到的真库 `libagent2api_server.a`（57.8 MB） | ≈ **36.3 MB** |
>
> `ios-ipa.yml` 直接 `xcodebuild`，**取不到真库就回退占位桩**，所以它不等于「真库包」；
> 真库包来自 `ios-ipa-any.yml` 的三条腿（只取**同提交**的 `ios-native` 真库再 `force_load`；跨提交默认失败，见 §5.4）。
> **装得上 ≠ iOS 本机网关可用**。
>
> 历史上 `release.yml` **优先复用 `ios-ipa.yml`** 的运行，所以**默认发布路径拿到的就是桩包**；
> REL-01 之后（artifact 改名 `App-ipa-stub` + 取件顺序固定 + publish 前解包断言）桩包只作
> 最后兜底 —— 但**只要前三条腿都没出包，最终仍会落到桩包**，所以这条风险是从「默认是桩包」
> 降级成「兜底是桩包」，不是消失了。命中桩符号时 `publish` 会打
> `::warning::本次发布用的是占位桩包` 并在正文「IPA 腿」一节注明，只告警不 fail，
> 这样桩包不会像以前那样**静默**替换掉真库包。

全部通过后发布：

```bash
gh release edit "$TAG" --draft=false
```

---

## 5 macOS runner 不稳定的已知问题与重投

### 5.1 已知现象

| 现象 | 原因 | 影响 |
|---|---|---|
| iOS job 在 15 分钟内被取消 | 本仓库实测 macOS 标签分配率低（`ios-build.yml` 注释记录 12.5%），`macos-14` 甚至 1 秒内被取消 | IPA 缺失 |
| `ios-ipa-any` 整体结论 `failure`，但其实已出包 | matrix 三条腿只要有一条失败/被取消，整体就算失败 | 别只看结论，要看有没有 artifact |
| `release.mjs` 里 iOS 步骤 `::warning::` | 就是上面的情况 | Release 照常发布，仅缺 IPA |
| Release 里是 4MB 的桩包，不是 36MB 的真库包 | 取件兜底到了 `App-ipa-stub`（`ios-ipa.yml` 的占位桩包） | 能装，但 iOS 本机网关不可用；日志里有 `::warning::本次发布用的是占位桩包` |

`release.yml` 对 iOS 的处理是**尽力而为**：先复用已有运行（含**等**同 head 上排队/执行中的运行，REL-02），
再派发 `ios-ipa-any.yml`（并行三条标签提高命中率）。取件顺序固定为
`App-ipa` → `App-ipa-macos-15` → `App-ipa-macos-26` → `App-ipa-stub`，**matrix 单腿成功也能取到包**；
`App-ipa-stub` 只作最后兜底，选中的腿名与 sha256 会写进 Release 正文（REL-01 / REL-03）。
取不到就带警告继续，Release 正文里写明缺 IPA —— 不会因为 macOS 排队问题堵死整个发布。

### 5.2 重投方法

> **前置条件**：重投要求该 tag 的提交里已含 `release.yml`。更早的历史 tag（提交里没有本 workflow）
> 只能发下一个 `oem.N+1`，不能靠重投补 Release。

**只补 IPA（推荐）**：直接重跑 tag 上的 iOS 构建，再重投发布把它挂上去。

```bash
TAG=oem-v3.6.7-oem.2
gh workflow run ios-ipa-any.yml --ref "$TAG"        # 排队三条标签，谁先跑完谁出包
gh run list --workflow=ios-ipa-any.yml --limit 3    # 等它绿

# 有包了，重投发布：复现同样的产物 + 覆盖上传资产
gh workflow run release.yml --ref "$TAG" \
  -f version=3.6.7-oem.2 -f draft=true
```

重投时 `release.yml` 会**复用**已有的 iOS 运行：先找 `conclusion == success` 的（直接取件），
找不到再**等**同提交上 `queued` / `in_progress` 的那次（`WAIT_TIMEOUT_MIN`，默认 40 分钟），
等不到才派发新运行 —— 重投不会再白占一次 macOS 队列（REL-02）。

> **⚠️ 已经发布的 Release 会被降回 draft**（REL-07）：重投默认 `publish=false`，
> 只要 `gh release view "$TAG"` 能查到，`release.yml` 就会先执行
> `gh release edit "$TAG" --draft=true` 把它撤回草稿 —— **线上用户立刻看不到这个 Release**。
> 这是「一次重投不要直接替换线上资产」的默认行为，但很容易踩到：
>
> - **只是补 IPA / 修资产**：保持默认（不带 `publish`），验收完再 `gh release edit "$TAG" --draft=false`；
> - **要直接更新已发布版**（不再走 draft）：**必须显式加 `-f publish=true`**，
>   否则你会在发布后几分钟内发现 Release 变回了 draft：
>
> ```bash
> gh workflow run release.yml --ref "$TAG" \
>   -f version=3.6.7-oem.2 -f draft=false -f publish=true
> ```
>
> `publish` 是 `boolean` 输入，只接受 `true` / `false`（`preflight` 会校验，其它值直接 fail），
> 且必须与 `--ref <tag>` 一起用（见下面「重投的三条纪律」第 2 条）。

**只重发 Release（构建都在、只是 Release 建歪了）**：

```bash
gh release delete "$TAG" --yes        # 只删 Release，不动 tag
gh workflow run release.yml --ref "$TAG" -f version=3.6.7-oem.2 -f draft=true
```

**重投会替换资产**：Release 已存在时，`release.yml` 不是重建，而是：

1. 默认先 `gh release edit "$TAG" --draft=true`，把线上 Release 改回 draft（除非显式传 `publish=true`）；
2. 对比 `gh release view --json assets` 与本次 `out/*`，用 `gh release delete-asset` 删掉本轮不再产出的旧资产
   （典型：上一轮的 IPA）；
3. `gh release upload --clobber` 覆盖同名资产；
4. 始终用本轮 `body.md` 刷新 Release 正文。

所以只补 IPA 时可以直接重投 `release.yml`，旧 IPA 会被清掉、新 IPA 会补上。若确实要直接更新一个已发布的
Release（不再改回 draft），必须显式加 `-f publish=true`：

```bash
gh workflow run release.yml --ref "$TAG" \
  -f version=3.6.7-oem.2 -f draft=false -f publish=true
```

**重投的三条纪律**：

1. **不要重新打 tag**。tag 已指向某个提交，重打会让「已发布的包」和「源码」对不上。
2. **重投必须带 `--ref <tag>`**。忘了带会检出 `main`，`preflight` 的 HEAD↔tag 校验会直接拦掉（这是故意的护栏）。
3. **不要删 tag 重推**。真要换代码就发 `oem.N+1`，用新 tag 走一遍。

### 5.3 排队被取消（steps=0）怎么办

**先分清两件事**：`cancelled` 有两种，处置完全不同。

| 判据 | 含义 | 处置 |
|---|---|---|
| job 显示 `cancelled`、**steps=0**、无 runner 名、日志为空，且从排队到被取消约 15 分钟 | **从没分配到 runner**，GitHub 侧排队超时 | 重投（§5.3.2 / §5.3.3），不是代码问题 |
| job 跑起来了（steps>0）但某步 `::error::` 退出 | 真的构建失败 | 按报错修，与 runner 无关 |

`ios-ipa-any.yml` 现在的第一条 run 会打印 `runner=<名字> os=... arch=...`。**日志里有这一行 = 真的拿到了机器**；
没有这一行（日志整个为空、steps=0）= 排队被取消。看结论之前先看这一行，别把排队问题当成构建问题去查。

#### 5.3.1 现状数据（2026-12-10 实测）

当时矩阵只有两条腿（`macos-26` / `macos-15`）：

| 运行 | 时间（UTC） | `ipa (macos-26)` | `ipa (macos-15)` |
|---|---|---|---|
| #25 | 15:33 | cancelled / steps=0 | cancelled / steps=0 |
| #24 | 14:35 | cancelled / steps=0 | cancelled / steps=0 |
| #23 | 14:35 | cancelled / steps=0 | cancelled / steps=0 |
| #22 | 14:17 | cancelled / steps=0 | cancelled / steps=0 |
| #21 | 05:52 | **success**（15 steps，出了 IPA） | **success**（15 steps，出了 IPA） |

- 连续 4 次运行（#22–#25）、8 条腿，全部在排队 **15 分钟 09 秒**后被取消，一条都没分配。
- 这 4 次的 workflow 整体结论是 `failure`，但**没有任何一条腿真的跑过** —— 看到 `failure` 先去 `gh run view --json jobs` 确认 steps 数。
- 只有 #21 成功过，产出 `App-ipa-macos-15` / `App-ipa-macos-26` 两个 artifact。历史上这是极少数命中。
- 结论：这是**仓库级的 macOS runner 供给问题**（同一时段 `rust-tests` 的 macOS 腿同样被取消，已从矩阵移除），不是本 workflow 写错了。

#### 5.3.2 自动重投：`retry-ipa.yml`

`retry-ipa.yml` 每 6 小时（`0 */6 * * *`，UTC）自动判定一次，**不需要人盯**。
判定按下面的**顺序**走（顺序本身就是修过的：见本节末尾「为什么 head 检查必须在结论分流之前」）：

```
main 上还没有 ios-ipa-any 的运行记录        → 不派发（交给人工首跑）
最近一次还在排队/执行（status != completed） → 什么都不做（避免叠第二份）
7 天内已有可用的 App-ipa* artifact？          → 有 → 什么都不做，包已经有了
（App-ipa-stub 不算可用 —— 那是占位桩包）
以上都不满足 → 派发 ios-ipa-any（--ref main）
    ├─ 结论 success 但没有同 head 的可用包 → 派发（包过期 / 被清理 / 只有旧 head 的包）
    └─ 结论 failure / cancelled / timed_out → 派发（本来就没出包）
```

设计要点：

- **只补缺，不覆盖**：只要 7 天内已经有可用的 `App-ipa*`，就不再占 macOS 队列。
- **桩包不算包**：`App-ipa-stub`（`ios-ipa.yml` 的占位桩）被显式排除。否则只要桩包没过期，
  真库包就永远不会被补，`release.yml` 的取件顺序会一路兜底到桩（REL-01）。
- **不叠罗汉**：上一次重投还在排队时，判定直接跳过。
- **按 head 严格匹配（硬约束）**：`MATCH_HEAD: 'true'` 要求 artifact 来自**当前 main head** 的运行。
  这样 main 一推进就会补包；写成 `'false'` 会被 `decide` 步骤直接 `::error` 拒绝 ——
  旧 head 的包会让 ipa 跨提交复用静态库（§5.4）。派发时固定 `-f allow_stale_lib=false`。
- **不触发其它 CI**：`ios-ipa-any.yml` 仍然**只有** `workflow_dispatch`（没有 `push`）。每次合并都排一次 macOS 队只会把队列占满，所以重投职责单独放在 `retry-ipa.yml` 里。

**三种触发方式**（REL-04）：

| 触发 | 用在哪 | 怎么用 |
|---|---|---|
| `schedule` | 默认分支（main）上的常态定时 | 每 6 小时一次；**只在默认分支上生效** |
| `workflow_dispatch` | 手动 | `gh workflow run retry-ipa.yml --ref main [-f dry_run=true] [-f force=true]` |
| `repository_dispatch`（type `retry-ipa`） | **fork**、外部 cron、其它仓库、CI 系统 | `gh api -X POST repos/{owner}/{repo}/dispatches -f event_type=retry-ipa`，可带 `-F 'client_payload[force]=true'` |

> **fork 上 `schedule` 不生效**（REL-04，实测跨两个 cron 槽 0 次运行）：GitHub 对 fork 的
> scheduled workflow **默认一律禁用**，不论 workflow 文件怎么写都不会跑。确认方法：
>
> ```bash
> gh run list --workflow=retry-ipa.yml --event=schedule --limit 5   # 0 条 = schedule 没生效
> gh workflow view retry-ipa.yml --json state                        # 期望 "active"
> ```
>
> 两条修法，任选一条：
>
> 1. **把 schedule 打开**（需要有仓库写权限）：
>
>    ```bash
>    gh workflow enable retry-ipa.yml          # 打开（disable 是关）
>    ```
>
>    注意：**fork 里改了 workflow 文件不会自动重新启用 schedule**，启用是仓库级状态；
>    上游推新版本后如果发现又不跑了，再执行一次。
> 2. **不依赖 schedule**，用外部 cron 打 `repository_dispatch`（上面表格第三行）：
>
>    ```bash
>    # 例：crontab -e 里每 6 小时一次
>    0 */6 * * * curl -sS -X POST \
>      -H "Authorization: Bearer $GH_TOKEN" \
>      -H "Accept: application/vnd.github+json" \
>      https://api.github.com/repos/OWNER/Aggregate-api/dispatches \
>      -d '{"event_type":"retry-ipa"}'
>    ```
>
>    这条通路不依赖仓库的 schedule 开关，fork / 镜像 / 自建 runner 环境都能用。

手动跑一次（建议先 `dry_run` 看判定）：

```bash
gh workflow run retry-ipa.yml --ref main -f dry_run=true   # 只打印判定，不派发
gh workflow run retry-ipa.yml --ref main                   # 真重投
gh run list --workflow=retry-ipa.yml --limit 3             # 看结果
```

`force=true` 跳过结论与 artifact 检查（只要没有正在跑的运行就派发），用于「明明有旧包但我就是要新包」：

```bash
gh workflow run retry-ipa.yml --ref main -f force=true
```

> **为什么 head 检查必须在结论分流之前**（REL-06）：原实现先判结论，`success` 直接
> `emit false "无需重投"` 就 return 了 —— 下面那段「7 天内同 head 的 `App-ipa*` 是否存在」
> 在 success 时**完全不可达**。于是 artifact 过期、被 `retention-days` 清掉、或只有旧 head
> 的包时，`retry-ipa` 每次都说「无需重投」，跨两个 cron 槽都不会补。现在 artifact 检查
> 提到结论分流之前，`success` 也会走到「没有可用包 → 补包」。

#### 5.3.3 手动重投

不依赖 `retry-ipa.yml`，直接重跑构建即可（与 §5.2 一致；补 IPA 之后照样要重投 `release.yml` 才会挂到 Release 上）：

```bash
gh workflow run ios-ipa-any.yml --ref main
gh run list --workflow=ios-ipa-any.yml --limit 3
```

矩阵现在三条腿同时排（`max-parallel: 3`、`fail-fast: false`）：

| 标签 | 说明 |
|---|---|
| `macos-26` | 显式版本标签 |
| `macos-15` | 显式版本标签 |
| `macos-latest` | **通配标签**：上游当前指向 macOS 26 Arm64（与 `macos-26` 同镜像），所以不保证多一个容量池；真实架构以日志里 `arch=` 那行为准 |

**三条腿里任意一条成功就有包**，其余腿被取消不影响 artifact。所以重投后不要因为整体结论是 `failure` 就重投第二遍 —— 先 `gh run view <run-id>` 看有没有 `App-ipa*`。

#### 5.3.4 不要做的事

1. **不要删 tag 重新推**。tag 一推就会再触发 `release.yml` + `ios-ipa.yml`（`push.tags: oem-v*`），在 macOS 队列如此紧张的情况下等于又占一次名额；而且 tag 重指会让「已发布的包」和「源码」对不上（与 §5.2 纪律第 3 条同一条）。
   要新代码就发 `oem.N+1`，要重投就 `gh workflow run`（本节的命令）。
2. **不要给 `ios-ipa-any.yml` 加 `push: branches: [main]`**。每次合并都会变成一次排队，队列本来就拿不到机器，只会让真正需要的那次排得更后面。
3. **不要靠「再推一次代码」来重投**。重投是派发 workflow，不是造一个空提交。

#### 5.3.5 intel 池逃生方案（2026-12-15）

arm 池（`macos-26` / `macos-15`）连续 18+ 小时「排队 15 分钟 → cancelled、steps=0、无 runner 名、无日志」，
重投（§5.3.2 / §5.3.3）不再有效。处置：把 `ios-native.yml` 与 `ios-ipa-any.yml` 的**权威腿** runner 标签
换成 x64 镜像池 `macos-15-intel`（与 arm 池是不同镜像、不同容量池）。

- **只是 runner 标签替换**：交叉编译目标是 `aarch64-apple-ios`（cargo target）与 iOS 设备包，与构建机自身
  架构无关 —— Xcode 在 intel 机上照样能编 arm64 iOS 目标，产物内容不变。
- **artifact 名不变**：`libagent2api_server.a-macos-26` / `App-ipa-macos-26` 等取件名保持原样，
  `release.yml` 与 resolve-lib 的取件名不用动。
- experimental 腿（`macos-15` / `macos-latest`）原样保留。
- **何时可改回**：arm 池恢复稳定（重投能连续拿到 runner、日志有 `runner=` 行）后，把标签换回 `macos-26`
  即可；只需还原两个 workflow 文件里的 matrix，artifact 名与断言逻辑均不受影响。
- 若 intel 池同样拿不到机器，剩余选项：自建 runner（需实体 Mac）、第三方 CI（如 Codemacos / MacStadium）、
  继续等 arm 池恢复。

### 5.4 禁止跨 head 复用静态库（同提交断言）

**现象**：iPhone 上插件商店报 `Not found: GET /api/plugin-store/catalog`，但包里前端是新的。
拆包对比：`Payload/App.app/public/` 是本次提交构建的，内嵌的 `libagent2api_server.a` 却是旧的
—— 新前端调的新接口，旧 Rust 库里根本没有。

**根因**：`ios-ipa-any.yml` 的 `resolve-lib` 在找不到**同提交**的库时，会回退到
「7 天内、main 分支、最近一次 `ios-native`」的 artifact。于是「新前端 + 12-08 编的旧库」
能静默出包，功能缺口直到上机才暴露。

**现在的规则（三处一起生效）**：

1. **`resolve-lib` 只认 `head_sha == $GITHUB_SHA`**。找不到同提交库时直接 `::error` + `exit 1`；
   确需旧库必须显式传 `allow_stale_lib=true`（`workflow_dispatch` 输入，或工作流环境变量
   `ALLOW_STALE_LIB=1`）。放行只影响取库，不影响下面的断言。
2. **`ipa` job 出包后断言同版本**（硬失败，不是 warning）：
   - 从 `Payload/App.app/App` 里 `strings` 出标记列表 `MARKERS`（当前为
     `api/plugin-store/catalog` 与 `/health`），缺一个即失败；以后扩展接口就往这个列表加；
   - `/health` 的版本字符串（Rust 侧 `CARGO_PKG_VERSION`）必须与
     `desktop-tauri/mobile/package.json` 的 `version` 完全一致；
   - `Info.plist` 的 `CFBundleShortVersionString` 必须与同一个 `package.json` 一致。
3. **`retry-ipa.yml` 同步收紧**：`MATCH_HEAD` 硬性要求 `true`（写成别的值直接 `::error` 退出）；
   派发时固定 `-f allow_stale_lib=false`；并校验新运行的 `head_sha` 等于 main head。
   跨 head 复用 lib 在重投路径上也没有入口。

**为什么不能「先出包再说」**：前端与 Rust 是同一份契约的两端。跨提交组合的失败模式通常不是崩溃，
而是**功能静默缺失**（路由 404、字段缺失、DB schema 不匹配），要到真机交互才暴露；
回滚与重新发版的成本远高于一次红构建。

**红了怎么修**（在同一个 head 上把库编出来，再重投）：

```bash
# 1. 同一个 head 编静态库（ios-native 只在 oem-v* tag / platform/native/ios/** 变更时自动跑，
#    普通 main head 上通常没有同提交库，需要手动补）
gh workflow run ios-native.yml --ref main
gh run list --workflow=ios-native.yml --limit 3     # 等它绿

# 2. 再重投 IPA —— 此时 resolve-lib 能找到 head_sha == 当前 main 的 .a
gh workflow run ios-ipa-any.yml --ref main
gh run list --workflow=ios-ipa-any.yml --limit 3
```

> macOS 队列拿不到机器时，`ios-native` 本身也可能排不上。此时 `ios-ipa-any` 会红在
> `resolve-lib` 或「同版本断言」—— 这是**预期行为**：宁可不发，也不发一个功能残缺的包。
> 仅供临时验证时才用 `-f allow_stale_lib=true`；它仍过不了同版本断言（除非旧库恰好同版本且带新标记）。

**手动核验**（不看日志，直接验包）：

```bash
unzip -p App.ipa Payload/App.app/App > /tmp/App.bin
strings -a /tmp/App.bin | grep -F 'api/plugin-store/catalog'
strings -a /tmp/App.bin | grep -F '<VERSION>'      # 换成当前 package.json 的 version
unzip -p App.ipa Payload/App.app/Info.plist > /tmp/Info.plist
plutil -extract CFBundleShortVersionString raw -o - /tmp/Info.plist
```

---

## 6 回滚

按「退到哪一层」分三种，从轻到重：

### 6.1 只撤 Release（最常见）

包有问题、想把人挡住，别动 tag：

```bash
gh release edit "$TAG" --draft=true      # 退回 draft，对外不可见
gh release delete "$TAG" --yes           # 或直接删掉（tag 保留）
```

### 6.2 撤版本号（发了 tag 但还没人装）

```bash
git tag -d oem-v3.6.7-oem.2                    # 本地删
git push origin :refs/tags/oem-v3.6.7-oem.2     # 远端删（会连带触发一次 release.yml 失败，忽略即可）
git revert <chore(release) 那个提交>            # 把 9 个文件 / 12 处版本号与前端产物一起退回去
git push origin HEAD
```

> 远端删 tag 后，`release.yml` 可能留下一个 draft Release，去 Releases 页面删掉。

### 6.3 用户已装坏包

**不要**重发同版本号。`Android versionCode` 现在是
`(major*10000 + minor*100 + patch) * 100 + oem序号`（见 `VERSIONING-NOTES.md` §8 第 1 条）：
`3.6.7-oem.1` → `(3*10000 + 7*100 + 7) * 100 + 1` = `30707 * 100 + 1` = `3070701`，
`3.6.7-oem.2` → `30707 * 100 + 2` = `3070702`。也就是说 **`oem.N` 已经进 code 的低两位**，
`oem.2 → oem.1` 是**降级**，覆盖安装会被系统拦下（`INSTALL_FAILED_VERSION_DOWNGRADE`），
同 `versionCode` 也不再出现。iOS 侧 `CFBundleVersion` 同样必须递增。所以正确做法是**发 `oem.N+1`**，
在 Release 正文里写明修了什么、让用户覆盖安装。

### 6.4 回滚到上游版本（退回没有统一库的旧二进制）

**这一节只适用于「本仓构建 → 上游原版」的跨代回滚**，不是 §6.1–6.3 那种同代撤包。
两者的关键差别：上游版本**没有 SQLite 统一库**（`{config_dir}/agent2api.db`），
它只读 `{config_dir}` 里的旧文件，其中配置文件只有 `config.json` 这一个名字。

#### 为什么必须手工还原 `config.json`

配置迁入统一库时，本仓会为每个旧文件留一份快照。对 `config.json` 而言：

- **本修复之后**：迁移写的是**快照复制**，`config.json` 原文件**留在原处**，
  直接回滚即可，什么都不用做（见下面「推荐步骤」第 1 条的自检）；
- **本修复之前装过的版本**：迁移走的是 `fs::rename`，`config.json` 已经被改名成
  `config.json.migrated`，原路径上是空的。

上游二进制只认 `config.json`。**原路径上没有这个文件时，它不会报错**——它按
「全新安装」启动，用空配置跑起来，界面一切正常，但账号 / 提供商 / 模型路由 /
白名单 / API Key 全部为空。用户看到的是「升级了一下，配置全没了」，而且没有任何
错误日志可查。所以在任何一次跨代回滚之前，必须确认 `config.json` 在原位：

```bash
CONFIG_DIR="${AGENT2API_PROXY_HOME:-$HOME/.agent2api}"   # 默认目录，Docker 常见为 /data

# 原文件在不在？（有输出 = 在，可以直接回滚）
ls -l "$CONFIG_DIR/config.json"

# 不在 = 从快照还原（先留一手：拷贝而不是移动，快照本身不要弄丢）
test -f "$CONFIG_DIR/config.json.migrated" \
  && cp -p "$CONFIG_DIR/config.json.migrated" "$CONFIG_DIR/config.json"
```

Windows（PowerShell）：

```powershell
$cfg = if ($env:AGENT2API_PROXY_HOME) { $env:AGENT2API_PROXY_HOME } else { "$env:USERPROFILE\.agent2api" }
if (-not (Test-Path "$cfg\config.json") -and (Test-Path "$cfg\config.json.migrated")) {
    Copy-Item "$cfg\config.json.migrated" "$cfg\config.json"
}
Test-Path "$cfg\config.json"      # 必须是 True 才能回滚
```

注意两点：

1. **`config.json.migrated` 还原后不要删**。它是迁移那一刻的留存凭证；删掉之后
   再遇到同类问题就没有第二份可比对了。
2. **还原出来的内容可能落后于库里的最新配置**。快照是「迁移发生的那一刻」的
   副本，此后在界面上做的修改只进了统一库。所以跨代回滚 = **退回迁移时的配置**，
   迁移之后改过的东西要重新填。这正是必须提前告知用户的原因（见下面第 3 条）。

#### 推荐步骤

1. **先装回本仓版本自检**（或直接看配置目录）：确认 `config.json` 在原位。
   本修复之后的版本可以跳过这步的还原动作 —— 它本来就不动原文件。可以按
   §6.1 把包退回 draft，但**不要**急着把二进制换回上游。
2. **备份整个配置目录**（含 `agent2api.db` 与全部 `.migrated` 快照）：

   ```bash
   tar -czf "agent2api-config-$(date +%Y%m%d-%H%M%S).tar.gz" -C "$(dirname "$CONFIG_DIR")" "$(basename "$CONFIG_DIR")"
   ```

3. **告知用户会回到迁移时的配置**：跨代回滚不保留迁移之后在界面上改的内容
   （那些只存在于统一库）。这不是本仓的取舍，是「旧版不认识 SQLite」的必然结果。
4. 装回上游二进制，启动后确认：`config.json` 里的 `apiKey` / `apiKeys` 生效、
   账号与提供商列表非空。**如果界面是空的**，立刻停服并回看第 1 条：
   十有八九是 `config.json` 没回到原位（不是丢了，是在 `.migrated` 里）。
5. **统一库不要删**。`agent2api.db` 上游不读，但也别删：再次升级回本仓时
   它就是完整的配置与历史数据来源，删了等于把迁移后的那一段改动一起丢掉。

> 其余旧文件（`accounts.json` / `logs.jsonl` / `requests.jsonl` /
> `request-daily.jsonl` / `debug-traffic.jsonl` / `desktop-settings.json`）同样
> 被改名成 `.migrated`，上游读不到它们，所以**账号与历史也会回到迁移前的状态**。
> 只有 `config.json` 在本修复之后是「复制而非改名」；其余六项的备份语义没变
> （改名仍是它们的正确做法：上游不依赖这些文件启动，而改名能保证不被二次导入）。
> 需要连它们一起回退时，按同样的办法逐个 `cp -p` 回原名即可 —— 但请务必先做完
> 上面第 2 步的整目录备份。

#### 回滚期间改过配置，再升回本仓怎么办

上游版本改的是 `config.json`，而库里 `kv.configMigrated` 标记**还在** ——
新版本看到标记就直接跳过导入。所以**回滚期间在上游里改的配置不会自动带回**。
要把它带回来，在升级前删掉那一行标记，下次启动就会重新导入（导入是逐键 UPSERT，
不会删掉库里已有的键）：

```bash
sqlite3 "$CONFIG_DIR/agent2api.db" "DELETE FROM kv WHERE key = 'configMigrated';"
```

反过来，如果**库文件丢了**（删了 `agent2api.db`）而 `config.json` 还在，
导入会自动重跑，不需要这个手工步骤。

---

## 7 排错表

| 症状 | 判定 | 处置 |
|---|---|---|
| `preflight` 报「tag 与 package.json 版本不一致」 | 版本落点没同步干净 | 本地跑 `node scripts/release.mjs --check` 看是哪一处，补齐后发新 tag |
| `preflight` 报「HEAD 不在 tag 上」 | dispatch 忘了 `--ref` | 加 `--ref oem-v<版本>` 重投 |
| `release.yml` 没被 tag 触发 | tag 名不以 `oem-v` 开头 | 只能手动派发，或重打正确前缀的 tag |
| `gh release create` 401/403 | 仓库 Settings → Actions → Workflow permissions 不是 "Read and write" | 改成读写，或改用 PAT；本 workflow 已声明 `contents: write`，但仓库级只读设置会覆盖它 |
| `build-android` 报 `libagent2api_server.so` 缺失 | `native-lib` job 失败 | 看 `native-lib` 日志（libclang / NDK 定位），本 workflow 无需改 |
| 取件报 artifact 不存在 | 构建运行成功但产物已过 7 天保留期 | 重投 `release.yml`，它会重新派发 |
| `publish` 报「没取到 APK」 | `release-apk` 转存失败 | 看 `build-android` 的「转存给 publish」步骤 |
| Release 里 IPA 缺失 | macOS runner 没排上 | §5.3 重投（先看 steps 数分排队/真失败），不影响其它资产 |
| Release 里的 IPA 是 4MB 的桩包，不是 36MB 真库包 | 取件兜底到了 `App-ipa-stub`（`ios-ipa.yml`） | 看 `publish` 日志的 `::warning::本次发布用的是占位桩包`；补真库包见 §5.2（先跑 `ios-ipa-any.yml`，再重投 `release.yml`） |
| `resolve-lib` 报「只找到跨提交的库」 | 同提交没有 `libagent2api_server.a`，旧实现会静默回退 | §5.4：先 `gh workflow run ios-native.yml --ref main`，再重投 `ios-ipa-any.yml`；不要改成 `allow_stale_lib=true` 混过去 |
| `ipa` 报缺 `api/plugin-store/catalog` / 版本字符串不一致 | 链进去的 `.a` 是旧提交编的（或占位桩） | 同 §5.4：补齐同提交库后重投；这份 IPA 不能交付 |
| 重投后 Release 变回 draft | 未显式传 `publish=true`，这是防止误替换线上资产的默认行为（REL-07） | 验收后 `gh release edit "$TAG" --draft=false`，或重投时加 `-f publish=true` |
| 重投后旧 IPA 不见了 | 本轮没有产出 IPA，`release.yml` 按 `out/*` 清理了多余资产 | 先补跑 `ios-ipa-any.yml`，再重投 release |
| `retry-ipa` 的 `schedule` 在 fork 上从来没跑过 | fork 的 scheduled workflow 默认禁用（REL-04） | `gh workflow enable retry-ipa.yml`，或改用 `repository_dispatch`（event_type=`retry-ipa`），见 §5.3.2 |

---

## 8 本手册覆盖的文件

| 文件 | 作用 |
|---|---|
| `scripts/release.mjs` | 发版一条龙：校验 → bump → 重建前端产物 → 提交 → tag（`--check` 只校验） |
| `scripts/lib/release-utils.mjs` | `release.mjs` 的公共工具（semver、tag 查重、git 调用） |
| `scripts/bump-version.mjs` | 9 个文件 / 12 处版本落点（**本轮新增**，本文不改它） |
| `.github/workflows/release.yml` | tag 校验 → 等 APK/IPA → sha256 → 建 Release（**非 required check**）；取件顺序 `App-ipa` → `App-ipa-macos-15` → `App-ipa-macos-26` → `App-ipa-stub` |
| `.github/workflows/ios-native.yml` | iOS 静态库 `.a`（`oem-v*` tag / `platform/native/ios/**` 变更时跑，非阻塞） |
| `.github/workflows/ios-ipa.yml` | 直接 `xcodebuild` 的未签名 IPA，artifact 名 **`App-ipa-stub`**（不保证真库，只作兜底） |
| `.github/workflows/ios-ipa-any.yml` | 未签名 IPA（只取**同提交**真库再 `force_load`；跨提交默认失败，需 `allow_stale_lib=true`），三标签矩阵（`macos-26`/`macos-15`/`macos-latest`）；出包后断言新功能标记与版本一致（§5.4）；只有 `workflow_dispatch`（§5.3） |
| `.github/workflows/retry-ipa.yml` | 每 6 小时判定一次，缺包时自动重投 `ios-ipa-any`；只认当前 main head 的包，派发固定 `allow_stale_lib=false` 并校验新运行 head_sha（§5.3.2 / §5.4） |
| `.github/workflows/rebuild-artifacts.yml` | 在 Linux runner（ubuntu）上重建入库的前端 / i18n 产物并上传 artifact；**只构建不提交、不推送**。用途：`frontend-artifacts` 门禁要求「与 Linux 重建结果逐字节一致」，而 Windows 本机构建产物与其有差异（Lightning CSS / esbuild 平台二进制），所以用这个入口把 Linux 产物下载回来再提交 |
| `.github/workflows/frontend-artifacts.yml` | 校验入库前端产物与源码同源；**建议加进 required checks**（§9） |
| `docs/VERSIONING-NOTES.md` | 版本号规则、tag 命名、iOS/Android 字段差异（既有文档） |

> **真库可能是旧的**（2026-12-11 实测）：`ios-native` 最近 **3 次全失败**
> （#6 `88f29a35` / #7 `ddf7c7e9` / #8 `f1e1831a`，2026-12-10 15:03 / 18:28 / 23:52 UTC），
> 最后一次成功是 #5（2026-12-10 03:01 UTC）。旧实现下 `ios-ipa-any.yml` 的 `resolve-lib`
> 会回退「7 天内、main 分支、最近一次 ios-native」，所以 36MB「真库包」链的可能是
> **2026-12-10 05:15 UTC** 的旧产物 —— 能跑通本机网关，但不含那之后 `server/**` 的修改。
>
> **2026-12-12 起不再回退**（§5.4）：找不到同提交库时 `resolve-lib` 直接失败，
> ipa 的「同版本断言」也会拦住缺 `api/plugin-store/catalog` 的旧库。要发新代码，
> 先 `gh workflow run ios-native.yml --ref main`，确认同 head 的库编出来再发版。

---

## 9 建议：把 `frontend-artifacts` 加进 required checks（REL-08）

> **这一节只给建议，不动分支保护。** 分支保护是仓库管理员权限，任何 workflow 文件都改不了它；
> 需要管理员在 GitHub 界面上操作。当前状态：`frontend-artifacts` 会跑，但**不是**必需的
> —— 它红了也照样能合进 `main` / `beta`。

**为什么值得加**：本仓库把构建产物**入库**（`ui/islands/ui.js`、`ui/islands/ui.css`、
`ui/islands/login.js`、`ui/i18n/**`、`ui/m/**`），而 Tauri 打包的正是 `ui/` 这个静态目录。
产物不同源时，常规 review 看不出 1.1 MB 压缩文件里少了什么 —— 2026-10 合并 #228 / #235
时就是这个面：两个 PR 各自重建过产物，`ui.js` 必然撞车，取任何一边都会静默回退另一边的
UI 改动。`frontend-artifacts.yml` 的判据是「重建后逐字节相同」，交给机器判，比人眼可靠。

**需要的配置**（管理员在仓库 Settings → Branches → 分支保护规则里改）：

| 项 | 值 |
|---|---|
| 分支 | `main`（`beta` 建议同样加） |
| 要勾选的 check | **`artifacts`** ← 这是 `frontend-artifacts.yml` 里 job 的**名字**，也就是 check run 的 context |
| 建议同时勾选 | `Require branches to be up to date before merging`（产物冲突最容易在「分支落后」时发生） |

> context 名取的是 **job 名**（`frontend-artifacts.yml` 的 `jobs.artifacts.name` 未覆盖时就用
> job id `artifacts`），不是 workflow 名 `frontend-artifacts`。填错名字的后果是这条 check
> 永远「Expected — Waiting for status to be reported」，PR 会一直卡住。

**命令行配置**（需要有 `admin` 权限；`gh` 的 `--required-status-checks` 在部分版本上不可用，
读-改-写更稳）：

```bash
# 1. 先看现在的 required checks 是什么，别覆盖掉
gh api repos/:owner/:repo/branches/main/protection \
  --jq '.required_status_checks.contexts'

# 2. 加进去（保留原有 context，示例里假设原来有 build / test）
gh api -X PATCH repos/:owner/:repo/branches/main/protection/required_status_checks \
  -H 'Accept: application/vnd.github+json' \
  -f strict=true \
  -f 'contexts[]=build' -f 'contexts[]=test' -f 'contexts[]=artifacts'

# 3. 确认
gh api repos/:owner/:repo/branches/main/protection \
  --jq '.required_status_checks.contexts'
```

> 若 `frontend-artifacts.yml` 的 job 名以后改了（比如加了 matrix 变成 `artifacts (ubuntu-latest)`），
> **required check 的 context 也要跟着改**，否则 PR 会永久 pending。改 job 名时记得同步这一节。

**验证生效**：随便开一个只改 `ui/islands/ui.js`（不重建）的 PR，`artifacts` 应该变红并且
`Merge` 按钮被禁用；把产物重建后再推一版，它应该变绿。

