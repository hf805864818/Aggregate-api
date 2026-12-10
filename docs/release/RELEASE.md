# OEM 发布操作手册

> 面向本仓库的 OEM 渠道（`3.6.4-oem.N`）。上游正式发版（`v*` tag → 构建仓库）走另一条链路，不在这里。
> 版本号怎么定、六处落点、tag 命名规则见 [`docs/VERSIONING-NOTES.md`](../VERSIONING-NOTES.md)；本文只讲**怎么发、怎么验、怎么退**。

---

## 1 全流程一眼看完

```
release.mjs --version 3.6.4-oem.2     改 9 个文件 / 12 处版本 + 重建前端产物 → 提交 → 打 tag oem-v3.6.4-oem.2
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
node scripts/release.mjs --version 3.6.4-oem.2 --dry-run

# 3. 真发版：改版本 + 提交 + 打 tag（默认不推）
node scripts/release.mjs --version 3.6.4-oem.2

# 4. 看它打印的后续命令，确认无误后推送
git push origin <当前分支>
git push origin oem-v3.6.4-oem.2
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
node scripts/bump-version.mjs --version 3.6.4-oem.2
npm --prefix desktop-tauri/mobile run build
git add -- package.json desktop-tauri/package.json desktop-tauri/src-tauri/tauri.conf.json \
            desktop-tauri/src-tauri/Cargo.toml desktop-tauri/src-tauri/server/Cargo.toml \
            desktop-tauri/mobile/package.json desktop-tauri/mobile/package-lock.json \
            desktop-tauri/src-tauri/Cargo.lock desktop-tauri/mobile/ios/App/App/Info.plist \
            desktop-tauri/ui
git commit -m "chore(release): oem-v3.6.4-oem.2"
git tag -a oem-v3.6.4-oem.2 -m "OEM 发布 3.6.4-oem.2"
git push origin HEAD && git push origin oem-v3.6.4-oem.2
```

手动路径同样要满足 §1 的第 2 条硬约定，否则 `release.yml` 会拦下来。

---

## 3 等构建

推 tag 会**同时**触发四条 workflow：

| workflow | 干什么 | 阻塞发布吗 |
|---|---|---|
| `release.yml` | 校验 → 等产物 → sha256 → 建 Release | 本体 |
| `ios-ipa.yml` | 未签名 IPA（`push.tags: oem-v*` 自带触发） | 不阻塞：缺 IPA 也照发 |
| `ios-build.yml` | iOS `cargo check` | 不阻塞 |
| `ios-native.yml` | iOS 静态库 `libagent2api_server.a`（`push.tags: oem-v*` 同样命中） | 不阻塞 |

`release.yml` 内部还会**派发**两条（它们没有 tag 触发）：

- `android-build.yml` —— 出 `app-debug-apk`（必需；`assemble` 依赖 `native-lib` 的 `.so`，两个 job 要一起绿）
- `ios-ipa-any.yml` —— 只在「这个提交上没有可复用的 iOS 运行」时才派发（matrix 并行 `macos-26`/`macos-15`/`macos-latest`，见 §5.3）

**iOS 队列能复用就复用**：tag 一推 `ios-ipa.yml` 已经在排队，`release.yml` 会先找这个提交上已有的运行直接用，不重复占 macOS 名额。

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
TAG=oem-v3.6.4-oem.2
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
      `CFBundleShortVersionString` 应为 `3.6.4-oem.N`、`CFBundleVersion` 为 `N`
- [ ] Release 正文的变更摘要是本区间的内容（不是上次的），`feat/fix/docs/ci/build/refactor/perf/test` 分组正确，`merge(sN):` 条目在「里程碑」组

全部通过后发布：

```bash
gh release edit "$TAG" --draft=false
```

> **注意**：`ios-ipa` 产出的 IPA 是未签名占位桩链接的包（`libagent2api_server.a` 为 stub），
> 装得上 ≠ iOS 本机网关可用。这一点是仓库既有状态，不是本次发布引入的。

---

## 5 macOS runner 不稳定的已知问题与重投

### 5.1 已知现象

| 现象 | 原因 | 影响 |
|---|---|---|
| iOS job 在 15 分钟内被取消 | 本仓库实测 macOS 标签分配率低（`ios-build.yml` 注释记录 12.5%），`macos-14` 甚至 1 秒内被取消 | IPA 缺失 |
| `ios-ipa-any` 整体结论 `failure`，但其实已出包 | matrix 三条腿只要有一条失败/被取消，整体就算失败 | 别只看结论，要看有没有 artifact |
| `release.mjs` 里 iOS 步骤 `::warning::` | 就是上面的情况 | Release 照常发布，仅缺 IPA |

`release.yml` 对 iOS 的处理是**尽力而为**：先复用已有运行，再派发 `ios-ipa-any.yml`（并行三条标签提高命中率），
取件时逐个尝试 `App-ipa` / `App-ipa-macos-15` / `App-ipa-macos-26`，**matrix 单腿成功也能取到包**。
取不到就带警告继续，Release 正文里写明缺 IPA —— 不会因为 macOS 排队问题堵死整个发布。

### 5.2 重投方法

> **前置条件**：重投要求该 tag 的提交里已含 `release.yml`。更早的历史 tag（提交里没有本 workflow）
> 只能发下一个 `oem.N+1`，不能靠重投补 Release。

**只补 IPA（推荐）**：直接重跑 tag 上的 iOS 构建，再重投发布把它挂上去。

```bash
TAG=oem-v3.6.4-oem.2
gh workflow run ios-ipa-any.yml --ref "$TAG"        # 排队三条标签，谁先跑完谁出包
gh run list --workflow=ios-ipa-any.yml --limit 3    # 等它绿

# 有包了，重投发布：复现同样的产物 + 覆盖上传资产
gh workflow run release.yml --ref "$TAG" \
  -f version=3.6.4-oem.2 -f draft=true
```

重投时 `release.yml` 会**复用**已成功完成的那次 iOS 运行（同提交 + `conclusion == success`），
不会重复排队；仍在跑或失败的运行不会被复用。

**只重发 Release（构建都在、只是 Release 建歪了）**：

```bash
gh release delete "$TAG" --yes        # 只删 Release，不动 tag
gh workflow run release.yml --ref "$TAG" -f version=3.6.4-oem.2 -f draft=true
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
  -f version=3.6.4-oem.2 -f draft=false -f publish=true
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

`retry-ipa.yml` 每 6 小时（`0 */6 * * *`，UTC）自动判定一次，**不需要人盯**：

```
最近一次 ios-ipa-any 运行
  ├─ 还在排队/执行（status != completed） → 什么都不做（避免叠第二份）
  ├─ 结论是 success                      → 什么都不做
  └─ 结论是 failure / cancelled / timed_out
        └─ 7 天内有没有可用的 App-ipa* artifact？
              ├─ 有（默认要求来自当前 main head） → 什么都不做，包已经有了
              └─ 没有                            → 重新派发 ios-ipa-any（--ref main）
```

设计要点：

- **只补缺，不覆盖**：只要 7 天内已经有可用的 `App-ipa*`，就不再占 macOS 队列。
- **不叠罗汉**：上一次重投还在排队时，判定直接跳过（第 1 条就不满足）。
- **默认按 head 严格匹配**：`MATCH_HEAD: 'true'` 要求 artifact 来自**当前 main head** 的运行。这样 main 一推进就会补包；如果你要的是「7 天内有过包就不再管」，把 `retry-ipa.yml` 的 `MATCH_HEAD` 改成 `'false'`。
- **不触发其它 CI**：`ios-ipa-any.yml` 仍然**只有** `workflow_dispatch`（没有 `push`）。每次合并都排一次 macOS 队只会把队列占满，所以重投职责单独放在 `retry-ipa.yml` 的定时任务里。
- `schedule` 只在**默认分支（main）**上生效；分支上的 `retry-ipa.yml` 不会自己跑。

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
git tag -d oem-v3.6.4-oem.2                    # 本地删
git push origin :refs/tags/oem-v3.6.4-oem.2     # 远端删（会连带触发一次 release.yml 失败，忽略即可）
git revert <chore(release) 那个提交>            # 把 9 个文件 / 12 处版本号与前端产物一起退回去
git push origin HEAD
```

> 远端删 tag 后，`release.yml` 可能留下一个 draft Release，去 Releases 页面删掉。

### 6.3 用户已装坏包

**不要**重发同版本号。`Android versionCode` 现在是
`(major*10000 + minor*100 + patch) * 100 + oem序号`（见 `VERSIONING-NOTES.md` §8 第 1 条）：
`3.6.4-oem.1` → `3060401`，`3.6.4-oem.2` → `3060402`。也就是说 **`oem.N` 已经进 code 的低两位**，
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
| 重投后 Release 变回 draft | 未显式传 `publish=true`，这是防止误替换线上资产的默认行为 | 验收后 `gh release edit "$TAG" --draft=false`，或重投时加 `-f publish=true` |
| 重投后旧 IPA 不见了 | 本轮没有产出 IPA，`release.yml` 按 `out/*` 清理了多余资产 | 先补跑 `ios-ipa-any.yml`，再重投 release |

---

## 8 本手册覆盖的文件

| 文件 | 作用 |
|---|---|
| `scripts/release.mjs` | 发版一条龙：校验 → bump → 重建前端产物 → 提交 → tag（`--check` 只校验） |
| `scripts/lib/release-utils.mjs` | `release.mjs` 的公共工具（semver、tag 查重、git 调用） |
| `scripts/bump-version.mjs` | 9 个文件 / 12 处版本落点（**本轮新增**，本文不改它） |
| `.github/workflows/release.yml` | tag 校验 → 等 APK/IPA → sha256 → 建 Release（**非 required check**） |
| `.github/workflows/ios-native.yml` | iOS 静态库 `.a`（`oem-v*` tag / `platform/native/ios/**` 变更时跑，非阻塞） |
| `.github/workflows/ios-ipa-any.yml` | 未签名 IPA，三标签矩阵（`macos-26`/`macos-15`/`macos-latest`）；只有 `workflow_dispatch`（§5.3） |
| `.github/workflows/retry-ipa.yml` | 每 6 小时判定一次，缺包时自动重投 `ios-ipa-any`（§5.3.2） |
| `docs/VERSIONING-NOTES.md` | 版本号规则、tag 命名、iOS/Android 字段差异（既有文档） |
