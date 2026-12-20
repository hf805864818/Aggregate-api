# W6 上游 v3.7.4 同步：配置 / 文档 / CI（sync-374-docs）

- 依据：`upstream-sync-plan-3.7.4-oem.3.md` §0 保护红线、§3 W6；差异证据 `_cmp_out_rest.json`
- 上游参考：`_cmp_upstream/`（aimod-cc/Agent2API v3.7.4，提交 `ba2afa31`）
- 工作树：`_rel372c/Aggregate-api-main`（仅改下列文件；未动 mobile/ server/ ui-islands/ bridge.rs、未改发版流程、未动版本号）
- 备份根：`_rel372c/_w6_backup/`（所有改动前原样副本，保持相对路径）

## 1. MODIFIED 清单

| # | 文件 | 改动摘要 | 是否改上游无关内容 |
|---|---|---|---|
| 1 | `desktop-tauri/src-tauri/tauri.conf.json` | 在 `app` 与 `bundle` 之间补 `plugins.deep-link.desktop.schemes: ["agent2api"]`（照上游 v3.7.4 同文件 :17-25 结构与键名）；保留我方 `"version": "3.7.4-oem.3"` 与其余节点 | 否 |
| 2 | `docs/provider-plugins.md` | ① 2.2 节 `wasm.json` 关键约束补 `sanitize_rules` 一行（上游 :107）；② §六「协议变更记录」在 `3.6.8` 记录前按「新→旧」时间序插入三段：`3.6.11-beta.1` 脚本插件图片通道（上游 :308-326）、`3.7.3` `presence_file`/`keyring`（上游 :328-338）、`3.6.11` `sanitize_rules`（上游 :339-349），并把上游放在 3.6.11-beta.1 节尾的「每次调整插件协议…」提示句移到该节末（上游 :326 的原始位置） | 否（仅插入缺失段，我方内容全保留） |
| 3 | `docs/plugin-development.md` | §五「协议与分发变更记录」在 `3.6.8` 段前插入上游 `:152-162`（3.7.3 `presence_file`/`keyring`）与 `:163-172`（3.6.11 `sanitize_rules`）两段，原 `:152` 起的 3.6.8 段整体后移 | 否 |
| 4 | `docs/install.md` | ① 无人值守环境变量表 `:161` 补 `AGENT2API_TLS_CERT` / `AGENT2API_TLS_KEY` 行；② `:173-177` 补 **HTTPS** 专节（3 条）；③ Docker 环境变量表 `:222` 补 TLS 行；④ `:389`（原 `:381`，任务口径的 `:388`）措辞改为「可用原生 HTTPS、反代或隧道」；⑤ **保留** `:169` 的 `AGENT2API_PLUGIN_MIRROR` 行（OEM） | 否 |
| 5 | `docs/install.en.md` | 同上对应：`:153`、`:165-169`、`:210`、`:377`（native HTTPS, a reverse proxy or a tunnel）；保留 `:161` PLUGIN_MIRROR | 否 |
| 6 | `docs/install.ja.md` | `:153`、`:165-169`、`:210`、`:377`；保留 `:161` PLUGIN_MIRROR | 否 |
| 7 | `docs/install.ko.md` | `:153`、`:165-169`、`:210`、`:377`；保留 `:161` PLUGIN_MIRROR | 否 |
| 8 | `docs/install.pt-BR.md` | `:153`、`:165-169`、`:210`、`:377`；保留 `:161` PLUGIN_MIRROR | 否 |
| 9 | `docs/install.zh-Hant.md` | `:163`、`:175-179`、`:224`、`:391`；保留 `:171` PLUGIN_MIRROR | 否 |
| 10 | `packaging/linux/agent2api.env.example` | **无需改动**：我方文件与上游同路径文件逐字节一致（4305 B），TLS 注释示例（:`AGENT2API_TLS_CERT=/etc/agent2api/tls/fullchain.pem`、`#AGENT2API_TLS_KEY=/etc/agent2api/tls/privkey.pem`、SIGHUP 说明）已存在（我方 `:24-27`） | — |
| 11 | `.github/workflows/frontend-artifacts.yml` | 在 `run: node scripts/i18n-check.mjs --max-missing 0`（`:73`）之后追加 `- name: 多语言词典一致性校验` / `run: node desktop-tauri/i18n/check.mjs`（`:75-78`），前置 2 行注释；现有步骤一律未删 | 仅追加（不删现有步骤） |
| 12 | `package-lock.json` | 两处 `"version": "3.6.6-oem.1"` → `"3.7.4-oem.3"`（`:3` 顶层、`:9` `packages[""]`），与根 `package.json:3` 对齐；JSON 可解析 | 否 |
| 13 | `.github/workflows/i18n-check.yml` | **未改（可选未加）**，说明见 §5 | — |

## 2. DIFF 摘要（含上游行号）

### 2.1 tauri.conf.json（upstream `desktop-tauri/src-tauri/tauri.conf.json:17-25`）

```diff
@@ after app.security.csp (ours :16) @@
+  "plugins": {
+    "deep-link": {
+      "desktop": {
+        "schemes": [
+          "agent2api"
+        ]
+      }
+    }
+  },
   "bundle": {
```
结构核对：键名逐字取上游（`plugins` → `deep-link` → `desktop` → `schemes`），仅新增该节；`version` 仍 `3.7.4-oem.3`；Python `json.load` 通过，`plugins = {"deep-link": {"desktop": {"schemes": ["agent2api"]}}}`。

### 2.2 docs/provider-plugins.md（整文件现与上游 v3.7.4 逐字节相同：30597 → 36549 B，449 行）

- 2.2 节插入行：上游 `:107`（`- \`sanitize_rules\`（可选，3.6.11 之后支持）：…`）→ 我方 `:107`（位于 `- **单条调用资源池**…` 与 `- \`verified\`…` 之间）。
- §六插入：上游 `:308-326`（3.6.11-beta.1 图片通道 19 行）→ 我方 `:308-326`；上游 `:328-349`（3.7.3 presence_file/keyring :328-338 + 3.6.11 sanitize_rules :339-349）→ 我方 `:328-349`。
- 时间序：我方 `:308` 3.6.11-beta.1 → `:328` 3.7.3 → `:339` 3.6.11 → `:350` 3.6.8 → `:365` 3.6.6 …（与上游 v3.7.4 同序；上游把 3.7.3 放在 3.6.11-beta.1 之后，这是上游文件的原始顺序，照搬未重排）。
- 说明：差异证据建议写「3.7.3 最前」，与上游真实顺序（3.6.11-beta.1 在最前）不一致；本批以**上游文件原文 + 逐字节相等**为准，避免内容漂移。
- 附注（不在 W6 改动面）：逐字节相等后，我方该文件同时补齐了 v3.7.2 合并时漏收的 `3.6.6`/`3.6.2-beta.3`/`3.6.2-beta.2` 历史记录（上游 `:365-420`），属「以上游为参考」的副产物，未新增任何我方/OEM 内容。

### 2.3 docs/plugin-development.md（整文件现与上游 v3.7.4 逐字节相同：18766 → 21309 B，233 行）

- 上游 `:152-162`（3.7.3）→ 我方 `:152-162`；上游 `:163-172`（3.6.11 `sanitize_rules`）→ 我方 `:163-172`；原 3.6.8 段 `:152-…` 平移为 `:173-…`。
- 每段均含「变更内容 / 生效版本 / 兼容性与迁移」三小节（上游原文）。

### 2.4 六份 install*.md（共同模式）

每份做 4 件事（语言各自对应，内容取上游同语言文件逐行原文）：

| 项 | 上游 `install.md` | 上游 `install.en/ja/ko/pt-BR.md` | 上游 `install.zh-Hant.md` |
|---|---|---|---|
| 无人值守表 TLS 行 | `:161` → 我方 `:161` | `:153` → 我方 `:153` | `:163` → 我方 `:163` |
| **HTTPS** 专节（4 行：标题 + 3 条） | `:172-176` → 我方 `:173-177` | `:164-168` → 我方 `:165-169` | `:174-178` → 我方 `:175-179` |
| Docker 表 TLS 行 | `:221` → 我方 `:222` | `:209` → 我方 `:210` | `:223` → 我方 `:224` |
| APK 限制措辞「原生 HTTPS」 | `:388` → 我方 `:389` | `:376` → 我方 `:377` | `:390` → 我方 `:391` |

HTTPS 专节要覆盖的 4 个技术点均在（六语一致）：原端口仅 HTTPS / HTTP 直接断开不跳转；每 30 秒轮询 + Unix `SIGHUP` 立即检查 + 失败保留旧证书重试；Docker 只读挂载整个证书目录（`./certs:/tls:ro`）；Linux `install.sh` 以当前登录账号跑 systemd 与 Certbot 续签目录权限提示（含 HTTP 模式下 `SIGHUP` 会终止进程的提醒）。

OEM 保留项：每份 `PLUGIN_MIRROR` 行原样未动（install.md `:169`；en/ja/ko/pt-BR `:161`；zh-Hant `:171`）。

校验（Python 逐行比对，见 §3.2）：六份 = 「上游同语言文件 + 仅多出 1 行 `AGENT2API_PLUGIN_MIRROR`」，其余 0 行差异。

### 2.5 packaging/linux/agent2api.env.example

`_cmp_upstream/packaging/linux/agent2api.env.example` 与我方同文件 **SHA-256 相同、逐字节一致**（4305 B，LF，无 BOM）；我方已含：

```
# 原生 HTTPS（可选）：证书链和未加密的私钥必须成对配置，服务账号需有读取权限。
# 仅在已启用 HTTPS 时才能用 SIGHUP 触发立即重载。
#AGENT2API_TLS_CERT=/etc/agent2api/tls/fullchain.pem
#AGENT2API_TLS_KEY=/etc/agent2api/tls/privkey.pem
```
→ 任务号第 5 项「上游有则照抄」：上游有、我方已有且一致，**不改**（避免无意义 diff）。

### 2.6 .github/workflows/frontend-artifacts.yml（上游 `:70`）

```diff
@@ :73 之后 @@
         run: node scripts/i18n-check.mjs --max-missing 0
+
+      # 上游 v3.7.4：补跑上游同款词典一致性校验（对应上游 `npm --prefix desktop-tauri/i18n run check`）。
+      # 与上一步的「缺词归零」门禁互补：check.mjs 覆盖冗余键/域文件齐平/空译文/占位符不一致等维度。
+      - name: 多语言词典一致性校验
+        run: node desktop-tauri/i18n/check.mjs
 
       - name: 前端核心链路单元测试
```
- 与上游的差别仅剩：我方第 69-73 行是 `scripts/i18n-check.mjs --max-missing 0`（OEM 既有步骤，含原注释），我方另外多了上述 1 步 `check.mjs`；上游只有 `npm --prefix desktop-tauri/i18n run check` 1 步。两者等价性：上游 `i18n/package.json` 的 `"check": "node check.mjs"`（注意：**我方** `desktop-tauri/i18n/package.json` 的 `"check"` 仍是旧值 `node scan.mjs --check`，故这里按任务指定直接跑 `node desktop-tauri/i18n/check.mjs`，不经 npm script；未改 i18n/package.json）。
- PyYAML 解析通过；步骤序列：checkout → 安装 Node → 安装依赖 → `scripts/i18n-check.mjs` → `desktop-tauri/i18n/check.mjs` → ui-islands test → 重建产物 → 同源校验。

### 2.7 package-lock.json（上游该文件无变化，版本为 `2.4.3` 不适用）

```diff
-  "version": "3.6.6-oem.1",              →  "version": "3.7.4-oem.3",
-      "version": "3.6.6-oem.1",          →      "version": "3.7.4-oem.3",
```
grep 确认原 `3.6.6-oem.1` 仅 2 处（`:3`、`:9`）；改后 `3.7.4-oem.3` 2 处、`3.6.6-oem.1` 0 处；`json.load` ok，`top=3.7.4-oem.3 root=3.7.4-oem.3`，与 `package.json:3` 一致。

## 3. VERIFICATION

### 3.1 命令（可复跑）

> 本机 `git` 不在 PATH，用 PortableGit；node 为 `.workbuddy\binaries\node\versions\22.22.2-6\node.exe`；本工作树**没有 `.git`**（非 git checkout，`git -C <工作树> status` 报 not a git repository），故用 `git diff --no-index` 对比备份/上游。

```powershell
$node = 'C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2-6\node.exe'
$o = 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\_rel372c\Aggregate-api-main'
Set-Location $o
node desktop-tauri/i18n/check.mjs          # 本轮新增的 CI 步骤
node scripts/i18n-check.mjs --max-missing 0 # 现有步骤
python C:\Users\Administrator\Documents\deepseek-harness\default-workspace\_rel372c\_w6_verify.py
```

### 3.2 结果（实测）

| 检查 | 结果 | 备注 |
|---|---|---|
| `node desktop-tauri/i18n/check.mjs` | **EXIT=1（FAIL）** — 与 W6 改动无关；上游同脚本 EXIT=0 | 输出 `[check] 多余废键（不在 en 基准中）（共 17 条）` → `[check] 校验失败：共发现 17 项问题。` 明细：`pt-BR/accounts.json` 7 条 `#one` 复数键；`zh-Hant/assistant.json`「保存思考等級失敗：{message}」「确认清理」；`ja|ko|pt-BR/settings.json` 保留天数整段文案（3×2）；`ko|pt-BR/tasks.json`「定时查询积分」。根因：`i18n-src` 为 main+mobile+qjs 并集（我方 en/ja/ko/pt-BR key 数 15223/15225/15226/15233，上游 14634），存在我方独有键 → 在 en 基准里「不在」即为废键。**未修**（W6 不改 i18n-src 数据，属 UI/多语言域）。 |
| 上游对照 `cd _cmp_upstream && node desktop-tauri/i18n/check.mjs` | EXIT=0 | 证明脚本本身可用，失败源是我方 i18n-src 的多余键 |
| `node scripts/i18n-check.mjs --max-missing 0` | EXIT=0（缺译总数 0 ≤ 阈值 0） | 既有门禁仍绿 |
| `_w6_verify.py` 备份/上游比对 | 12 个文件 CHANGED；`provider-plugins.md`、`plugin-development.md` 与上游逐字节相同；env.example 未改；全部 `crlf=False bom=False` | 见下表 |
| 六份 install* 逐行比对 | 0 行差异（除 PLUGIN_MIRROR 行）；install.md 441 vs 上游 440 行，en/ja/ko/pt-BR 429 vs 428，zh-Hant 443 vs 442 | Python line-diff（排除 PLUGIN_MIRROR 行后 0 差异） |
| tauri.conf.json / package-lock.json JSON 解析 | OK（Python `json.load`） | |
| frontend-artifacts.yml YAML 解析 | OK（PyYAML `safe_load`，8 个 step） | |

`_w6_verify.py` 输出（节选）：

```
CHANGED  !=upstream desktop-tauri/src-tauri/tauri.conf.json                 bytes 1372->1497 crlf=False bom=False
CHANGED  ==upstream docs/provider-plugins.md                                bytes 30597->36549 crlf=False bom=False
CHANGED  ==upstream docs/plugin-development.md                             bytes 18766->21309 crlf=False bom=False
CHANGED  !=upstream docs/install.md                                         bytes 33472->34952 crlf=False bom=False
CHANGED  !=upstream docs/install.en.md                                      bytes 36923->38581 crlf=False bom=False
CHANGED  !=upstream docs/install.ja.md                                      bytes 48611->50825 crlf=False bom=False
CHANGED  !=upstream docs/install.ko.md                                      bytes 43192->45366 crlf=False bom=False
CHANGED  !=upstream docs/install.pt-BR.md                                   bytes 40168->41983 crlf=False bom=False
CHANGED  !=upstream docs/install.zh-Hant.md                                 bytes 34085->35620 crlf=False bom=False
unchanged ==upstream packaging/linux/agent2api.env.example                   bytes 4305->4305 crlf=False bom=False
CHANGED  !=upstream .github/workflows/frontend-artifacts.yml               bytes 5874->6235 crlf=False bom=False
unchanged n/a        .github/workflows/i18n-check.yml                        bytes 4287->4287 crlf=False bom=False
CHANGED  !=upstream package-lock.json                                       bytes 292->292 crlf=False bom=False
```

### 3.3 `git diff` 无可疑

- 工作树无 `.git`，用 `git diff --no-index _w6_backup/<f> 工作树/<f>`（及 `_cmp_upstream` ↔ 工作树）核对：diff 只落在 §1/§2 所述行，无空白噪声、无 CRLF、无 BOM、无全文件重排。
- 相对备份的 `--numstat`（增/删行）与 §1 表完全吻合：install*.md ×6 各 `9/1`；provider-plugins.md `41/0`；plugin-development.md `21/0`；tauri.conf.json `9/0`（新增 9 行 plugins 节）；frontend-artifacts.yml `5/0`（2 行注释 + 1 空行 + 2 行 step）；package-lock.json `2/2`；env.example `0/0`。
- 六份 install* 对上游的 diff 只有 1 行 `+PLUGIN_MIRROR`（其余 0 差异）。
- 改动文件清单与 §1 表 12 项一一对应（+ 未改 1 项 env.example + 可选未改 i18n-check.yml）。
- 唯一需要 lead 留意的非「可疑 diff」类风险：frontend-artifacts.yml 新增的 `check.mjs` 步骤在当前 i18n-src 上会 FAIL（17 条多余废键，详见 §3.2/§5.2），属内容失败而非 diff 噪声。

### 3.4 语言一致性说明

- 六份 install 文档的 HTTPS 段全部取上游同语言原文（en / ja / ko / pt-BR / zh-Hant 各自语言），未混入中文占位或英文残留；`install.md` 中文段与上游逐字一致。

## 4. ROLLBACK

- 备份根：`_rel372c/_w6_backup/`（相对路径与原文件一致，共 13 个文件；`install.en.dbg.bak` 不存在，未误建）。回滚命令（PowerShell）：

```powershell
$b = 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\_rel372c\_w6_backup'
$o = 'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\_rel372c\Aggregate-api-main'
$files = @(
  'desktop-tauri\src-tauri\tauri.conf.json','docs\provider-plugins.md','docs\plugin-development.md',
  'docs\install.md','docs\install.en.md','docs\install.ja.md','docs\install.ko.md','docs\install.pt-BR.md','docs\install.zh-Hant.md',
  'packaging\linux\agent2api.env.example','.github\workflows\frontend-artifacts.yml','.github\workflows\i18n-check.yml','package-lock.json'
)
foreach ($f in $files) { Copy-Item -Force (Join-Path $b $f) (Join-Path $o $f) }
```

- 单文件回滚示例：`Copy-Item -Force _rel372c\_w6_backup\docs\install.md _rel372c\Aggregate-api-main\docs\install.md`。
- 备份 SHA-256 前 16 位（校验原文件未被后续步骤改动过）：tauri.conf.json `E209E09B63B1B197`、provider-plugins.md `24922057C8E9C7DB`、plugin-development.md `F3C767070D030A28`、install.md `29EDD026EA927AF6`、install.en.md `026B99E3837BD617`、install.ja.md `6A6323CA43527894`、install.ko.md `E090A3EA9376A371`、install.pt-BR.md `D7A47CE0A66AA610`、install.zh-Hant.md `6ADBBA372BA1C802`、agent2api.env.example `AC35A4AAF5AC9BFD`、frontend-artifacts.yml `54C5C421E4D844AE`、i18n-check.yml `D687A687FD5B1B94`、package-lock.json `6FABB14EF46096C3`。
- 附：`_rel372c/_w6_verify.py`、`_rel372c/_w6_i18n_diff.py`、`_rel372c/_w6_upstream_tls/` 为本次验证脚本与提取的临时片段，不属于交付物，可随 `_rel372c` 临时目录一并清理。

## 5. 可选未办项与协调建议

1. **`.github/workflows/i18n-check.yml` 是否也加 `check.mjs`（未加）**：该工作流是我方 OEM 独有、且刻意保持「只装 Node、不跑 npm ci」（注释 `:63-64`），而 `check.mjs` 仅用 `node:fs/path/url` 内置模块可零依赖运行。鉴于 `desktop-tauri/i18n/check.mjs` 当前对我方 i18n-src **会失败（17 条多余废键）**，若同时加进 `i18n-check.yml` 与 `frontend-artifacts.yml`，会让本批提交直接变红；建议由一个独立 UI/i18n 小改动先清掉 17 条多余键（或调整 check.mjs 基准），再把 `node desktop-tauri/i18n/check.mjs` 同步加入 `i18n-check.yml` 的 `missing` job 作为独立 step（不需要 npm ci）。本轮按要求只改了 `frontend-artifacts.yml`。
2. **frontend-artifacts.yml 变红风险（重要）**：本批按任务在 `frontend-artifacts.yml` 追加了 `node desktop-tauri/i18n/check.mjs`，而该脚本在当前树上 EXIT=1（见 §3.2 的 17 条），一旦这批改动提交推送，`frontend-artifacts` 会因这一步失败。两条处置路径（需 lead 决策）：(a) 同批修掉 `desktop-tauri/i18n/i18n-src/{pt-BR/accounts.json, zh-Hant/assistant.json, zh-Hant/models.json, ja/ko/pt-BR/settings.json, ko/pt-BR/tasks.json}` 的多余键（属 i18n-src 数据，W6 红线外，建议 lead 派 UI/i18n 代理）；(b) 暂缓该 step 的上线（例如在 PR 描述注明）。
3. **i18n/package.json 的 `"check"` 旧值**：我方仍是 `node scan.mjs --check`（与上游 `node check.mjs` 不同），本次未改；CI 绕开 npm script 直接调 `check.mjs`。若未来统一 `npm --prefix desktop-tauri/i18n run check`，需同步改这个 script 并确认 `scan.mjs --check` 是否还有别处调用。
4. **`docs/oem-sync-protected.md` §2026-12同步笔记**：其中 `docs/install*.md / docs/plugin-development.md / docs/provider-plugins.md 保留 ours` 为 v3.7.2 时的记录；本轮 W6 已按上游合入（仅 install* 多保留 PLUGIN_MIRROR 一行），按红线不自行改写登记表，建议 lead 在汇总 PR 时更新该段描述，或追加「v3.7.4 W6 起 install* 改为 ours=上游+PLUGIN_MIRROR 行」。
5. **未触碰**：`server/`、`mobile/`、`ui-islands/`、`bridge.rs`、版本号（除 `package-lock.json` 对齐）、`desktop-tauri/i18n/i18n-src/**`、`i18n/package.json`。

## 6. W6 完成度对账（任务 1–7）

| # | 任务 | 状态 |
|---|---|---|
| 1 | tauri.conf.json 补 deep-link schemes | ✅ 已改（保留 version 3.7.4-oem.3） |
| 2 | provider-plugins.md 3 段 | ✅ 已改（2.2 行 + §六 3 段；整文件 == 上游） |
| 3 | plugin-development.md 2 段 | ✅ 已改（整文件 == 上游） |
| 4 | 六份 install* TLS 行 + HTTPS 节 + 措辞；保留 PLUGIN_MIRROR | ✅ 六份全改；PLUGIN_MIRROR 六份保留 |
| 5 | agent2api.env.example TLS 示例 | ✅ 已存在且与上游一致，无需改（报告已说明） |
| 6 | frontend-artifacts.yml 追加 check.mjs；i18n-check.yml 评估 | ✅ 已追加；i18n-check.yml 评估为暂不加（见 §5.1） |
| 7 | package-lock.json 两处版本对齐 | ✅ 已改（:3、:9） |
| 附 | reports/sync-374-docs.md | ✅ 本文件 |
