# 插件商店 · 目录源（远端 + 本地 + 内置）

> 仓库里原本没有任何示例目录，所以装完包、打开「插件 → 商店」永远只有一句
> 「插件目录是空的」，安装链路也就没法演示、没法验收。这个目录补上这些东西：
>
> - `index.json` —— **远端源**：默认配置就指向本仓库的这份文件，手机端打开商店
>   即可列出插件（[§11](#11-远端源)）；
> - `packs/` —— 远端条目引用的归档（`https://` 绝对地址，sha256 可校验）；
> - `example/` —— 一份「本地目录源」形态的等价示例 + 两个最小插件包；
> - `validate.mjs` —— 按网关真实判据做静态校验；
> - `install-example.sh` —— 把示例装进本机商店目录（幂等）。

网关的目录有**三层**，优先级从高到低：**远端 `index.json` → 本地
`{config_dir}/plugin-store/index.json` → 内置目录**（编译进二进制）。同 `id`
以远端为准，每条条目带 `source`（`remote` / `local` / `builtin`）。

- **远端源**：`https://` 上的 `index.json`，默认已配好；手机端（内嵌网关）没有
  「手工放文件」这条路，它是唯一能让商店真正列出可安装插件的通道。
- **本地源**：本机文件，不联网。安全模型与限制见 [§5](#5-签名怎么来) 与
  [§6](#6-警告本地目录源不是供应链安全边界)。

远端源的地址、协议、缓存与降级、自建 registry 步骤见 [§11](#11-远端源)。

---

## 1. 落点

| 项 | 值 |
| --- | --- |
| 商店目录 | `$AGENT2API_PLUGIN_STORE_DIR`，否则 `{config_dir}/plugin-store` |
| 配置目录 `{config_dir}` | `$AGENT2API_PROXY_HOME` → `$WORKBUDDY_PROXY_HOME`（旧名）→ `~/.agent2api` |
| 远端目录 | 默认是一张**候选链**（jsDelivr：版本 tag → `main` 兜底，见 [§11.8](#118-jsdelivr-的两种引用语义发版才有新目录)）；`$AGENT2API_PLUGIN_STORE_REMOTE` 或 `<商店目录>/remote.json` 覆盖成**单个**地址 |
| 本地索引文件 | `<商店目录>/index.json` |
| 本地归档 | `index.json` 里 `archive` 指向的 zip，**必须落在商店目录内** |
| 远端归档 | `archive` 写成绝对 `https://` 地址（只允许 https、禁止私网） |
| 安装缓存 | 网关自己写 `<商店目录>/archives/<id>/<version>.zip`（回滚用，无需手建） |

判据来源：`desktop-tauri/src-tauri/server/src/server/core/plugin_host/store.rs`
（`store_dir` / `archive_ref` / `remote_registry_candidates`）与 `src/paths.rs`（`config_dir`）。

```
{config_dir}/plugin-store/
├── index.json                     # 本地目录索引（可选：不放就走远端 / 内置）
├── remote.json                    # 远端源配置（可选，见 §11）
├── packs/                         # 本地示例归档（archive 指向这里）
│   ├── example-echo-live-0.1.0.zip   # 真模块，装完能激活（见 §7.1）
│   ├── example-hello-0.1.0.zip       # 链路验证包（空模块）：**不在目录里**，见下
│   └── example-echo-0.2.1.zip        # 链路验证包（空模块）：**不在目录里**，见下
└── archives/                      # 网关安装时写入的回滚缓存
    └── <id>/<version>.zip
```

`example-hello` / `example-echo` 的 zip **仍然留在仓库里**（`packs/` 下，§7 有说明），
但**不再随任何一份目录分发**：它们的 `plugin.wasm` 是 8 字节空模块，点安装必然在
激活阶段失败并回滚。商店只列「点了能装上、装完能跑」的条目 —— 把注定失败的包摆在
默认目录里，用户看到的就是两个坑。要复验安装链路，用 `example-echo-live`。

同一份 `index.json` 在本仓库里有两处形态，别混：

| 路径 | 形态 | 谁读它 |
| --- | --- | --- |
| `platform/plugin-store/index.json` | **远端**：`archive` 是 `raw.githubusercontent.com` 的绝对 URL | 网关的远端源（默认候选链的 tag / `main` 两条都读它） |
| `platform/plugin-store/example/index.json` | **本地**：`archive` 是商店目录内的相对路径 | 手工拷进 `{config_dir}/plugin-store/` 的本地源 |

接口（`catalog` / `detail` 每次请求都重读索引，所以改完刷新页面就能看到；
重启网关是保守做法，不是必须的 —— 安装脚本按惯例提示「重启网关后可见」）：

```
GET  /api/plugin-store/catalog        # → { items, remoteUrl?, remoteError? }
GET  /api/plugin-store/{id}
POST /api/plugin-store/{id}/install
POST /api/plugin-store/{id}/update
POST /api/plugin-store/{id}/rollback
```

---

## 2. `index.json` 字段（逐字段）

顶层必须是对象，且含 `plugins` 数组；缺 `plugins` 一律按**空目录**处理
（`store.rs::catalog`，日志 tag `PluginStore`）。

```json
{
  "plugins": [
    {
      "id": "example-hello",
      "name": "示例 · Hello",
      "version": "0.1.0",
      "summary": "最小可解析示例：包内只有 pack.json + wasm.json + plugin.wasm。",
      "readme": "# 示例 · Hello\n\n…",
      "archive": "packs/example-hello-0.1.0.zip",
      "sha256": "6e06d24bb624dde7709d2a2e5439c62747a2cad7829bd82700cdf6f37ed4191d",
      "permissions": []
    }
  ]
}
```

| 字段 | 必填 | 类型 | 缺省 | 网关校验（判据在 `store.rs::entry_from_value` 等） |
| --- | --- | --- | --- | --- |
| `id` | ✅ | string | — | 非空、≤128 字符、只允许 `a-z0-9-`；**重复 id 只保留第一条**，后面的被跳过 |
| `version` | ✅ | string | — | 非空；安装时还要求是语义化版本（`packages.rs::prepare` 用 `compare_versions` 判） |
| `archive` | ✅ | string | — | 相对商店目录解析；不能含 `..`；绝对路径也必须在商店目录内，否则拒（`archive_path`）。归档 ≤ 24 MiB |
| `sha256` | ✅ | string | — | 必须是 **64 位十六进制**（大写会先转小写）；与归档实际摘要不一致 → 拒绝安装，磁盘零写入 |
| `name` | ➖ | string | 同 `id` | 列表标题 |
| `summary` | ➖ | string | `""` | 列表副标题 |
| `readme` | ➖ | string | `""` | 详情页 Markdown 原文 |
| `permissions` | ➖ | string[] | `[]` | 能力名（与包内 `wasm.json` 的 `requires` 同一套取值）。**必须覆盖包内实际能力**：只允许目录多报，不允许少报，少报即拒装（`ensure_catalog_covers_pack`） |
| `signature` | ➖ | string | 无 | **只要出现就开启强制验签**（`require_signed = entry.signature.is_some()`）。见 §5 |

未列出的字段会被忽略（`serde` 不拒绝未知键），但别塞 —— 网关不读它，只会误导下一个维护者。

---

## 3. 包内格式（zip）

一个 wasm 包的最小文件集是**三个文件**，`example/packs/*.zip` 就是这个形态：

```
plugin.wasm     入口模块（路径必须与 pack.json 的 entry 一致，且以 .wasm 结尾）
pack.json       包清单，≤ 64 KiB
wasm.json       权限清单，≤ 32 KiB
```

### `pack.json`

```json
{
  "id": "example-hello",
  "name": "示例 · Hello",
  "version": "0.1.0",
  "protocol": 1,
  "providers": [{ "id": "example-hello", "label": "示例 Hello", "order": 0, "default_enabled": true }],
  "entry": { "wasm32-unknown-unknown": "plugin.wasm" }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` / `version` | ✅ | 必须与目录条目的 `id` / `version` **逐字一致**（`prepare` 会比对），否则拒装 |
| `protocol` | ✅ | 必须等于网关的协议版本，当前 `1`（`proto::PROTOCOL_VERSION`）；不等会报「请更新插件包（或更新网关）」 |
| `providers` | ✅ | 非空；wasm 包要求**恰好一个** provider；`id` 不能是内置通道/订阅身份（`workbuddy` / `claude-subscription` / `custom-*` 等，见 `providers::availability`），声明了会被标成不可用 |
| `entry` | ✅ | wasm 包必须**只有** `wasm32-unknown-unknown` 一项，值以 `.wasm` 结尾、相对路径、不含 `..` |
| `icons` / `homepage` | ➖ | 可选 |
| `ui` | ➖ | wasm 包必须为空，且包里不能有 `ui/` 目录（`read_bytes` 直接拒） |
| `signature` | ➖ | 发布者签名，见 §5 |

### `wasm.json`

```json
{ "abi": 1, "requires": [], "origins": [] }
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `abi` | ✅ | 必须等于宿主 ABI，当前 `1` |
| `requires` | ✅ | 宿主能力名单，取值必须在网关的 `CAPABILITIES` 白名单里（`plugin_host/wasm/manifest.rs`）；写未知能力会报「插件与当前软件版本不兼容」 |
| `origins` | ✅ | 网络白名单。每项必须是**规范化 https 来源**：`https://api.example.com`（无路径、无查询、无片段、无 userinfo），否则拒 |
| `memory_mib` / `concurrency` / `helpers` | ➖ | 资源声明，默认 128 MiB / 8 并发 |
| 解析要点 | — | `wasm.json` **不允许出现重复键**（serde 解析器判无效）；顶层也不接受未声明的键（`deny_unknown_fields`） |

### 其他硬限制（`provenance/`）

单包 ≤ 24 MiB；≤ 4096 个文件；解压总量 ≤ 128 MiB；zip 不允许重名条目、大小写别名、
`..` 越界、符号链接；`pack.json` / `wasm.json` 的大小写也必须完全一致。

---

## 4. 怎么自建

```bash
# 1) 抄一份示例当骨架
cp -r platform/plugin-store/example ~/my-store

# 2) 换包：用 SDK 编出真的 plugin.wasm，改 pack.json / wasm.json 的 id 与 capabilities
#    （SDK 与打包方式见 docs/plugin-development.md）

# 3) 写 index.json 条目：archive 指向 packs/ 下的 zip，sha256 先留空
shasum -a 256 ~/my-store/packs/my-plugin-0.1.0.zip    # 把输出填进 sha256

# 4) 校验（字段 / 摘要 / 路径 / zip 结构 / 清单 / 权限对账）
node platform/plugin-store/validate.mjs ~/my-store

# 5) 装进本机商店并重启网关
bash platform/plugin-store/install-example.sh          # 或手工把 index.json 与 packs/ 拷进商店目录
```

改完 `example/` 里的包之后，用构建脚本同步摘要（它是确定性的，同样的输入永远同样的字节）：

```bash
node platform/plugin-store/build-example-packs.mjs           # 重建 zip + index.json
node platform/plugin-store/build-example-packs.mjs --check   # 只比对，不写盘（CI 可用）
```

### sha256 怎么算

`sha256` 是**归档 zip 字节**的摘要，不是包内文件的摘要。改任何一个字节都要重算：

```bash
shasum -a 256 packs/example-hello-0.1.0.zip        # macOS / Linux（perl 版）
sha256sum packs/example-hello-0.1.0.zip            # Linux coreutils
```

```powershell
Get-FileHash .\packs\example-hello-0.1.0.zip -Algorithm SHA256   # PowerShell
certutil -hashfile packs\example-hello-0.1.0.zip SHA256          # cmd
```

拿到的是 64 位十六进制，**照原样填进去**（大写网关也会转小写，但统一小写省事）。
不一致时的报错是：「归档 sha256 与目录登记不一致：目录登记 …，实际 …」。

---

## 5. 签名怎么来

签名不是本地目录源能自己产生的，它属于**发布侧的信任链**：

| 环节 | 在哪 |
| --- | --- |
| 算法 | ed25519 |
| 签名位置 | 包内 `pack.json.signature`（`{ algorithm, keyId, value, target }`），**不是** `index.json` |
| 验签公钥 | 网关内置表 `install.rs::OFFICIAL_PUBKEYS`，当前只有一把 `official-2026` |
| 私钥 | 只在发布方与构建仓库的 GitHub Actions secret（`AGENT2API_PLUGIN_KEY`）里，仓库代码里没有 |
| 签名载荷 | `proto::signing_payload(manifest, "wasm32-unknown-unknown", sha256(plugin.wasm), ui 文件清单)`，wasm 包再追加 `wasm=<sha256(wasm.json)>\n`（见 `install.rs::verify_signature` 与 `provenance::signature_from_facts`） |

三档结果（`SignatureState`）：

- **Verified** —— 包里带了本平台签名且验过 → 安装后 `verified: true`，source 记 `official`；
- **Unsigned** —— 包里没带签名（或只签了别的平台）→ **允许安装**，界面标黄，source 记 `local`；
- **Invalid** —— 带了但验不过（算法/keyId 不在表里/内容不匹配）→ 直接拒装。

`index.json` 的 `signature` 字段是**另一件事**：它只表示「这条目录声明这个包应该有签名」，
一旦非空，安装就走「只接受已签名包」的分支（`require_signed = true`），包里验不过就拒。

> 所以自建的本地包**把 `signature` 留空**，走 Unsigned 分支 —— 示例就是这么做的。
> 想给自己的包签名，得先让网关信任你的公钥（改 `OFFICIAL_PUBKEYS` 是发版级改动，
> 不是本目录能解决的），否则签了也会被判 Invalid。

---

## 6. 警告：本地目录源不是供应链安全边界

- `index.json` 与 zip 都是本机文件。**能改这两样的人，同样能改 `plugins/`、`agent2api.db`
  和网关二进制** —— 在这台机器上它证明不了任何来源。
- `sha256` 只拦「归档被换但索引没换」这一种不一致；索引与归档一起被换，它拦不住。
- `permissions` 是**声明**。安装时会强制「目录 ⊇ 包内」，但目录**可以多报**（显示得更谨慎，
  但界面角标在装完之后以包内 `wasm.json` 为准 —— `store.rs` S3-04 的取舍）。反过来，
  目录少报会被拒装，那只是防呆，不是安全属性。
- 因此：目录源适合**自己写的包、内网分发、演示与验收**；不适合当作对外分发渠道。
  对外分发走签名 + 官方构建链路（见 §5 与 `docs/plugin-development.md`）。
- 不要把商店目录放进共享同步盘后再用它当信任根：任何人都能在你机器上换掉条目。

---

## 7. 已知限制：示例包能做什么、不能做什么

`example/packs/*.zip` 里的 `plugin.wasm` 是 **8 字节的空模块**
（`\0asm` + version，与仓库自带单测 `store.rs::pack_zip` 用的字节完全一致）。

> **它们已经不在目录里（2026-12）。** `example-hello` / `example-echo` 两条已从
> `platform/plugin-store/index.json` 与内置目录（`server/assets/plugin-store/index.json`）
> 撤下；zip 与本节说明保留，供链路复验与文档引用。原因很直白：点它们必然失败并回滚，
> 摆在默认目录里等于给用户两个坑。要演示「装完能激活」，用 §7.1 的 `example-echo-live`。

- ✅ **能**：目录解析（`catalog` / `detail`）、`sha256` 校验、zip 解包、清单校验、协议/ABI 校验、
  权限对账 —— 这些都在安装前的 `packages::prepare` 里跑，示例包全部通过。
- ❌ **不能**：真正点「安装」时，网关会在激活阶段起宿主并做一次 INIT 握手
  （`lifecycle.rs`：`call_coded(methods::gateway::INIT, …)`）。宿主要求模块导出
  `memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`（`wasm/runtime.rs`），
  空模块一个都没有，握手必失败 → `start_install` 报错 → `transaction.rollback()`
  把这一版撤掉。所以它是**解析与安装前链路的样例**，不是功能插件。
  失败文案会点名缺的符号（`plugin_missing_export`），不再折成
  「超过资源限制或返回了无效消息」。
- 想要装完能跑的包：用 `agent2api-wasm-sdk` 编出真模块替换 `plugin.wasm`，其余字段照抄。

这也是为什么两个示例都**不签名**：它演示的是目录格式，不是发布流程。

### 7.1 `example-echo-live`：装上就能**激活**的那一个

上面那个缺口（装得上、激活必失败）现在有一条反例：根级目录里的
`example-echo-live`，包里的 `plugin.wasm` 是**真模块**，不是空模块。

**它是谁**：一个 provider，id `echo-live`，label `Echo Live`，
`capabilities.chat = false` —— 也就是「不声称自己能对话」。

**它做什么**（全部行为就这三条，没有隐藏分支）：

| 宿主调用 | 回什么 |
| --- | --- |
| `init`（握手） | `{"result":[{"id":"echo-live","label":"Echo Live","capabilities":{"chat":false}}]}` |
| `ping`（存活探测） | `{"result":null}` |
| 其他任何方法 | `{"error":{"message":"echo-live 是链路验证插件：…","code":"unsupported"}}` |

> 除 `init` 之外，宿主会先核对 `params["provider"]` 是否等于插件自己的 provider id
> （`wasm/runtime.rs`「调用不属于当前插件提供商」那道门），所以普通调用都要带
> `"provider": "echo-live"`；不带会被宿主挡在进实例之前。

也就是说：**它能被装上、能被实例化、能完成 INIT 握手、能被宿主调用并回一条合法回包**；
它**不**转发对话、不联网、不读账号。`requires: []`、`origins: []`、零 import ——
它连宿主的 `agent2api.call` / `agent2api.read` 都没导入，所以不可能越权做别的。

**为什么这么小**：宿主对模块的全部要求就是四条导出 ——
`memory`、`a2a_abi_version() -> i32`（必须等于 ABI `1`）、`a2a_alloc(i32) -> i32`、
`a2a_call(i32,i32) -> i64`（返回 `(len<<32)|ptr`，指向一段 JSON）。逐字对应
`plugin_host/wasm/runtime.rs` 里 `execute()` 的 `get_typed_func` / `get_memory`。
四条导出凑齐时，一个 type/function/memory/export/code/data 六段模块五百来字节就够：

- 没有工具链也要能出字节 → 手写比引一套 `wasm32-unknown-unknown` 构建链更可控；
- 模块越小，**失败面越少**：不 import、不分配堆、不解析 JSON（只读信封前缀
  `{"method":"` 之后的 4 字节），因此不会因为「SDK 版本 / 分配器 / serde 行为」漂移；
- 它要证明的是**链路**（下载 → 校验 → 解包 → 权限对账 → 实例化 → INIT 握手 → 激活），
  不是「插件生态」。

字节由 `build-wasm-plugin.py` 生成（确定性的：同样输入永远同样的 sha256，
`--check` 只比对不写盘）；`verify-wasm-plugin.mjs` 用 Node 原生 `WebAssembly`
按宿主同样的顺序跑一遍 `abi_version → alloc → 写入信封 → call → 解指针`，
本机没有 Rust 工具链时也能验证「模块真的能跑」。

> 这条的**服务端硬证据**是 `store.rs::real_wasm_pack_installs_and_passes_host_init_handshake`：
> 它把仓库里这一份 zip 走真实 `install()`，再按 bootstrap 的装配方式起宿主，
> 断言 `Host::ensure()` 成功、`ping` 回 `null`、`chat` 回可读错误。

### 7.2 归档内置兜底：为什么 iPhone 上不联网到 GitHub 也能装

**现象**（在目标网络里实测）：

| 地址 | 结果 |
| --- | --- |
| `https://cdn.jsdelivr.net/gh/…/plugin-store/index.json` | 200，可读 |
| `https://cdn.jsdelivr.net/gh/…/plugin-store/packs/*.zip` | **301 跳回 `raw.githubusercontent.com`** |
| `https://raw.githubusercontent.com/…` | **被 RST**（`curl: (56) Recv failure`） |

也就是：**目录（列表）可能读得到，归档（zip）一定下不下来**。这条链断在最后一步，
表现就是「商店能刷出条目，点安装失败」。

**办法**：把归档字节编进二进制。

- 位置：`desktop-tauri/src-tauri/server/assets/plugin-store/packs/*.zip`；
- 表：`plugin_host/bundled.rs` 的 `(文件名 → include_bytes!(…))`；
- 取用顺序（`store.rs::read_archive`）：**远端 https 下载 → 失败则内置副本 → 再失败才报错**。
  「商店目录里没有这个文件」（手机沙箱、全新安装）也走内置副本 —— 因为对用户来说
  那同样是「拿不到」。
- 命中内置副本时日志里会有一行（tag `PluginStore`）：
  `归档改用内置副本（<id> <version> / <文件名>）：远端或商店目录不可用，仍按目录 sha256 校验`
  —— 只写名字与版本，不输出字节内容。

**内置的是字节，不是信任**：取到内置副本之后照样按目录条目登记的 `sha256` 校验，
不一致一律拒绝安装（一个字节都不落盘），并记一行摘要不一致的日志。两处**故意不兜底**：

| 情形 | 处置 | 为什么 |
| --- | --- | --- |
| 远端**下载成功**但摘要不符 | 拒绝 | 字节被换过；悄悄换成内置的会把「远端被改」这件事掩盖掉 |
| 内置副本摘要不符 | 拒绝 | 目录与二进制不同步，装上去等于装了个身份不明的包 |

**协议没变**：`index.json` 的 `archive` 字段仍然写远端 `https://…` 或商店目录内的
相对路径，内置只是兜底。将来 raw 恢复可达，就自动走远端（内置那份不再被用到）。

**内置目录也跟着能装了**：`server/assets/plugin-store/index.json`（商店页回落到的那一份）
条目用的是相对写法 `packs/*.zip`，以前必须在 `{store_dir}/packs/` 里放文件才能装；
现在有内置副本，**内嵌网关 / 手机端零文件零网络也能装上**。

**换包**：

1. 新 zip 放进 `platform/plugin-store/packs/`；
2. 跑 `python platform/plugin-store/build-wasm-plugin.py`（会把 `packs/` 全部同步进
   `server/assets/plugin-store/packs/`；`--check` 只比对）；
3. 在 `plugin_host/bundled.rs` 的表里加一行文件名；
4. `python platform/plugin-store/build-builtin-catalog.py` 重建内置目录摘要。

**单测**（`store.rs`）：`bundled_archive_is_used_when_download_fails`（必定失败的
`.invalid` 域名 → 拿内置字节且 sha256 一致）、
`bundled_archive_is_used_when_the_store_copy_is_missing`（商店目录缺文件 → 同一份字节）、
`bundled_archive_with_wrong_digest_is_rejected`（摘要不符 → 拒绝）。

> 内置副本不是「只镜像本仓库的包」：`bundled.rs` 是白名单，表里没有的文件名一律
> 走原有报错路径，所以它不会把任意远端条目都变成「离线可装」。

---

## 8. 工具

| 文件 | 作用 |
| --- | --- |
| `validate.mjs` | 静态校验：字段齐全 / 类型 / id 与版本形态 / `sha256` 与归档一致 / `archive` 不越界 / zip 结构 / `pack.json`、`wasm.json` 字段 / 目录权限覆盖包内能力。**按包体形状分流**（§12）：wasm 包走上面这套，`target: task-script` 包改查单文件头部与 `domains` / `notify`，不做能力对账。`node validate.mjs [目录]`，退出码 0/1 |
| `build-example-packs.mjs` | 确定性重建示例 zip 与 `index.json` 摘要；`--check` 只比对不写盘 |
| `build-wasm-plugin.py` | **手写 wasm32 字节**并装配 `example-echo-live` 的 zip、目录摘要，以及 `server/assets/plugin-store/packs/` 下的**内置副本**；`--check` 只比对不写盘（不需要 cargo/rustc/wasm 工具链） |
| `build-builtin-catalog.py` | 重建内置目录 `server/assets/plugin-store/index.json`（条目 + 摘要）；`--check` 只比对 |
| `verify-wasm-plugin.mjs` | 用 Node 原生 `WebAssembly` 按宿主的调用顺序跑一遍握手（需要 `node`，不需要 Rust） |
| `install-example.sh` | 装进本机商店目录；`--dry-run` / `--force` / `--uninstall`；重复执行幂等；检测到 `node` 时自动跑 `validate.mjs` |

`validate.mjs` 的判据是照着 Rust 侧一条条抄的（文件头注释里列了对应模块），但它只是
**静态镜像**：最终裁决仍然是网关。装完重启、看日志与商店页，才算真的验收过。

---

## 9. 排错

| 现象 | 多半是 |
| --- | --- |
| 商店页「插件目录是空的」 | `index.json` 不存在 / 不是合法 JSON / 缺 `plugins` 数组。日志 tag `PluginStore` 会写原因 |
| 某条目在列表里消失 | 缺 `id`/`version`/`archive`/`sha256`、`sha256` 不是 64 位十六进制、`id` 含大写或下划线、`id` 重复 —— 都是**静默跳过**，日志里各有一行 |
| 点安装报 400「sha256 与目录登记不一致」 | 压过包/改过文件但没更新 `sha256`（§4） |
| 报「签名校验未通过」 | `index.json` 写了 `signature` 但包里没签或签的不是这把钥匙（§5）；本地自建包留空即可 |
| 报「目录里的权限声明少于包内实际能力」 | `wasm.json` 的 `requires` 有某项没写进目录 `permissions` |
| 报「插件包要求协议版本 N，而当前网关是 M」 | `pack.json.protocol` 与网关版本不匹配 |
| 安装到一半失败并回滚 | 激活阶段（启动宿主 / 实例化 wasm）失败。看失败文案的 code：`plugin_missing_export`＝包的 `plugin.wasm` 没导出 `memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`（空模块的链路验证包就是这样，见 §7）；`plugin_abi_mismatch`＝插件 ABI 版本与宿主不符；`plugin_invalid_reply`＝回包不是合法 JSON / 不是 provider 列表；`plugin_instantiate_failed`＝模块起不来。`example-echo-live` 是真模块，若它也在这一步失败，先跑 `verify-wasm-plugin.mjs` 排除模块，再看网关日志的 `Wasm …` 文案 |

---

## 10 手机端 / 内嵌网关怎么用

手机端的「插件商店」读的是**本机网关**里的同一份 `{config_dir}/plugin-store/index.json`，
但手机上没有「终端里跑 `install-example.sh`」这条路：`{config_dir}` 落在 App 沙箱里，
要先知道它在哪里，再把文件放进去。

### 10.1 没放索引时看到的是什么：内置目录

为了让手机第一次打开商店不是空白/报错，网关内置了一份目录
（`desktop-tauri/src-tauri/server/assets/plugin-store/index.json`）：

- `{store_dir}/index.json` **不存在** → 返回内置目录，列表里能看到 `example-echo-live`
  （真 wasm）与 `key-expiry-watch`（定时任务插件）两条**能装上、能跑**的条目；
  空 wasm 的 `example-hello` / `example-echo` 已从目录撤下（见 §7），zip 仍留在
  `platform/plugin-store/packs/` 供链路复验；
- 内置条目的 `archive` 指向 `packs/…zip`，归档**字节编进程序**（`plugin_host/bundled.rs`），
  所以不联网也能装上，取到的字节仍要过目录 `sha256`；
- `index.json` **存在但 `plugins: []`** → 如实返回空列表，**不会**被内置目录替换
  （那是用户明确写了「没有插件」）；
- 想真的装示例：把 `platform/plugin-store/packs/*.zip` 放进
  `{store_dir}/packs/`，刷新商店，`sha256` 与内置条目一致，点「安装」就能走完校验链路。

内置条目在界面上与真实条目同形（`source: local`），区别只在 `readme` 与「归档不存在」。

### 10.2 商店目录在哪（App 沙箱内）

本机网关的 `home` 由 App 壳传给 native 的 `agent2api_start(home, …)`，
`paths::config_dir()` 读 `AGENT2API_PROXY_HOME`，于是：

| 平台 | 网关 home（`AGENT2API_PROXY_HOME`） | 商店目录 |
| --- | --- | --- |
| iOS | `<App 数据容器>/Library/Application Support/agent2api_gateway` | `<…>/agent2api_gateway/plugin-store` |
| Android | `/data/data/com.agent2api.mobile/files` | `/data/data/com.agent2api.mobile/files/plugin-store` |

依据：`mobile/ios/App/App/LocalGateway/LocalGatewayPlugin.swift::resolveHome`（Application Support
+ `agent2api_gateway`）与 `mobile/android/.../LocalGatewayPlugin.kt`（缺省 `context.filesDir`）。
用 `devAppIdSuffix` 打过调试包时，Android 的包名会多一个后缀，路径里的 `com.agent2api.mobile`
要换成实际 `applicationId`。

> iOS 的 `Application Support` **不在**「文件」App 的可见范围（`UIFileSharingEnabled` 只开放
> `Documents`），所以不能在手机上直接往这里拖文件；用下面两条真机 / 模拟器路径。

### 10.3 iOS：改容器再放回去

**模拟器**（最省事）：

```bash
# 容器根目录（data 容器，不是 .app 包）
xcrun simctl get_app_container booted com.agent2api.mobile data
# 商店目录 = <上面输出>/Library/Application Support/agent2api_gateway/plugin-store
mkdir -p "$(xcrun simctl get_app_container booted com.agent2api.mobile data)/Library/Application Support/agent2api_gateway/plugin-store/packs"
cp platform/plugin-store/example/index.json "<容器>/Library/Application Support/agent2api_gateway/plugin-store/index.json"
cp platform/plugin-store/example/packs/*.zip "<容器>/Library/Application Support/agent2api_gateway/plugin-store/packs/"
```

**真机**：

1. Xcode → Window → Devices and Simulators → 选设备 → 选 Agent2API →
   「Download Container…」导出 `.xcappdata`；
2. 在导出目录里进 `AppData/Library/Application Support/agent2api_gateway/`，
   新建 `plugin-store/packs/`，把 `index.json` 与 zip 放进去；
3. 同一面板「Replace Container…」把改好的容器换回去；
4. 重开 App（或停/启本机网关），进「设置 → 插件商店 → 刷新」。

### 10.4 Android：adb + run-as（debug 包可直接用）

`/data/data/<包名>/files` 是应用私有目录，普通 `adb push` 进不去；用 `run-as`
以应用身份写。下面用管道避免中转文件权限问题：

```bash
PKG=com.agent2api.mobile

# 1) 建目录
adb shell run-as $PKG mkdir -p files/plugin-store/packs

# 2) 写索引（stdin 直通，文件属主就是应用自己）
adb shell "run-as $PKG sh -c 'cat > files/plugin-store/index.json'" < platform/plugin-store/example/index.json

# 3) 放包（每个 zip 一次）
for z in platform/plugin-store/example/packs/*.zip; do
  adb shell "run-as $PKG sh -c 'cat > files/plugin-store/packs/$(basename "$z")'" < "$z"
done

# 4) 让网关重读：重启 App，或在「本机网关」面板停一次再启
adb shell am force-stop $PKG
```

release 包不允许 `run-as`。要么用 `adb backup`/厂商文件管理器拿到应用数据（多数 ROM 不允许），
要么装 debug 包做这一次投放；生产分发应走官方签名包 + 网关自带的下载链路，而不是手工拷文件。

### 10.5 放完之后

- 商店页刷新即可（`catalog` / `detail` 每次请求都重读 `index.json`）；
- 列表里出现自己的条目 → 点进详情确认 `permissions` 与 `sha256` 对得上 → 安装；
- 装不上时先看服务端日志（tag `PluginStore`）：路径解析、`sha256`、权限对账各自有独立报错；
- 手机端目录与桌面端是**两份独立文件**，改完桌面端不会同步到手机，反之亦然。

> 手机端其实**不需要**手工放文件：默认配置就走远端源（[§11](#11-远端源)），
> 打开商店即可列出插件。上面这套 `run-as` 流程只在「离线 / 内网 / 想用私有目录」
> 时才需要。

---

## 11. 远端源

只有本地目录源时，手机端**永远看不到插件**：`{config_dir}` 落在 App 沙箱里，
用户不会预先放一份 `index.json`，商店页只能拿到空列表 —— 功能等于没做完。
远端源补的就是这一环，而且是**默认开启**的：装好 App、打开商店，就能列出、
下载、校验、安装。

### 11.1 地址怎么配

优先级从高到低（`store.rs::remote_registry_candidates`）：

| 顺序 | 来源 | 写法 |
| --- | --- | --- |
| 1 | 环境变量 `AGENT2API_PLUGIN_STORE_REMOTE` | 绝对 `https://` 地址；`off` / `none` / `disabled` / `false` / `0` / 空串 = **整体关闭** |
| 2 | `<商店目录>/remote.json` | `{"url": "https://…"}`，或整份文件就是一个 JSON 字符串；同样支持 `"off"` |
| 3 | 默认值（**并集**：tag 与 `main` 两份都拉，按 id 合并） | ① jsDelivr **tag** 引用：`https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v{crate_version}/platform/plugin-store/index.json`<br>② jsDelivr **分支**兜底：`https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@main/platform/plugin-store/index.json` |

- **设了环境变量就完全接管**：写成 `off` 时不会再去读 `remote.json`，方便临时
  关掉远端源而不必改文件；指到具体地址时**只试那一个**，不会再拿默认候选兜底
  （自建源的运维要能确定「拉的是哪一份」）。
- 默认候选链的第一条是**版本 tag**，`{crate_version}` 取编译期的
  `env!("CARGO_PKG_VERSION")`（例如 `3.6.7-oem.1` → tag `v3.6.7-oem.1`）。
  两条候选**都会拉**，按 id 合并成并集：tag 保证「发版时刻的内容一定可见」，
  `main` 让新条目不必发版就能出现（见
  [§11.8](#118-jsdelivr-的两种引用语义tag-钉内容main-出新条目)）。
  tag 还决定「同版本时采信谁」：版本相等的条目按 tag > `main` > 本地 > 内置取。
  候选链只用于默认值这一档：显式配置的地址不会被默认值顶掉。
- 这里刻意**没有用 `kv` 存配置**：`kv` 的固定键必须登记进
  `db::schema::RESERVED_KV_KEYS`，否则 `config::sql::write_conn` 的「删掉新配置里
  没有的键」会在用户保存一次 API Key 之后把 registry 地址静默删掉。登记那张
  清单是发版级改动，所以配置落在商店目录自己的小文件里。

离线 / 内网部署直接关掉远端源：

```bash
export AGENT2API_PLUGIN_STORE_REMOTE=off   # 商店只剩本地目录 + 内置目录
```

自建 registry：

```bash
export AGENT2API_PLUGIN_STORE_REMOTE=https://registry.example.com/plugin-store/index.json
```

### 11.2 协议

远端 `index.json` 与本地那份**字段完全一致**（见 [§2](#2-indexjson-字段逐字段)），
`plugins` 数组里每条仍然是 `id` / `version` / `archive` / `sha256` 必填。两处差别：

1. **`archive` 可以是绝对 `https://` 地址**，也可以写相对路径 —— 相对写法按
   `index.json` 自己的地址补全（`packs/x.zip` → `https://…/plugin-store/packs/x.zip`）。
   补不成 `https` 的条目**直接跳过**（`file://`、`http://` 一律不认），不会进列表。
2. 远端条目在响应里带来源：tag 目录来的是 `source: "tag"`，`main` 目录来的
   是 `source: "branch"`（覆盖成单个地址的自建源是 `remote`；本地 `local`、
   内置 `builtin`）。手机端据此画来源角标 —— 并集之后「这条是从哪份目录来的」
   是排障第一问，不能再混成一个 `remote`。

```json
{
  "plugins": [
    {
      "id": "example-hello",
      "name": "示例 · Hello",
      "version": "0.1.0",
      "summary": "一句话简介",
      "readme": "# Markdown 说明",
      "archive": "https://cdn.jsdelivr.net/gh/<owner>/<repo>@v<version>/platform/plugin-store/packs/example-hello-0.1.0.zip",
      "sha256": "6e06d24bb624dde7709d2a2e5439c62747a2cad7829bd82700cdf6f37ed4191d",
      "permissions": []
    }
  ]
}
```

### 11.3 归档下载的边界

远端归档与本机归档走**同一套校验**，只多一层下载：

| 约束 | 值 / 判据 |
| --- | --- |
| 协议 | 只允许 `https://`（明文 `http` 会让中间人换掉字节） |
| 地址 | 禁止 `localhost` / 私网 / 回环 / 保留 IP / 链路本地（`169.254.169.254` 这种云元数据）/ 带账号密码 / 带锚点 —— 判据是 `third_party/net.rs::validate_public_https_url` |
| 跳转 | 最多 5 跳，**每次跳转都重新校验**，不能借 302 落到私网 |
| 体积 | 24 MiB（`packages::MAX_PACK_BYTES`），`Content-Length` 与流式累计双重限长 |
| 超时 | 目录 **2.5s**（两条候选串行最坏 5s，且 60 秒内只试一轮，见 §11.10）；归档 60s（连接阶段最多 25s） |
| 摘要 | **下载后强制比对目录登记的 `sha256`**，不一致就拒绝，磁盘上一个字节都不写 |
| 落点 | 校验通过后写 `<商店目录>/archives/<id>/<version>.zip` —— 回滚因此不必再联网 |

下载走的是第三方插件那套出网层（`core::plugin_host::third_party::net`），
所以系统代理 / 网关自己的代理配置同样生效。

### 11.4 sha256 与签名

- `sha256` 是**必需的**，本地与远端两条路都要过；它是「远端改了字节」的唯一锚点。
- `signature`（可选）语义不变：非空就要求包内 `pack.json` 验签通过，详见
  [§5](#5-签名怎么来)。示例条目故意留空 —— 它们演示链路，不演示发布流程。
- 注意 `sha256` 只防「归档被换但索引没换」。远端索引与归档一起被换，它拦不住；
  对外分发仍然要走签名 + 官方构建链路。

### 11.5 缓存与降级

| 项 | 行为 |
| --- | --- |
| 缓存 | 成功拉到的目录在内存里缓存 **10 分钟**（`REMOTE_CACHE_TTL_MS`），刷新页面不会重复打远端 |
| 缓存粒度 | **按 URL 各存一份**：换 registry 地址立刻失效；tag 与 `main` 各自占一份，并集之后不会互相顶掉 |
| 候选链 | 默认两条（tag → `main`），**两份都拉**，按 id 合并成并集；同 id 取版本更高的那条，相等时 tag > `main` > 本地 > 内置 |
| 命中地址 | `remoteUrl` 回的是**最先拿到条目**的那条 —— tag 404 时能看到它变成了 `@main`；两条都拿到时是 tag |
| 全部失败 | 每个候选的原因按尝试顺序拼成一行（`地址 → 原因；地址 → 原因`）送进 `remoteError`；超时最坏 2×2.5s |
| 负缓存 | 全部候选失败后写 **60 秒**内存负缓存（`REMOTE_NEGATIVE_TTL_MS`）：窗口内一次远端都不打，直接重放上一轮结论（含旧缓存与错误）；任一候选成功立刻清掉；命中时日志打一行 `远端目录负缓存命中` |
| 发版 | 新条目**不必**发版：`main` 上新增的条目会以并集身份出现；tag 决定「发版时刻的内容」与同版本时的优先级，见 §11.8 |
| 拉取失败 | **不会让商店报错**：先退回上次成功的缓存（附一行「正在使用缓存」），没有缓存就只用本地 / 内置目录 |
| 失败提示 | 响应里多一个 `remoteError` 字段，手机端在列表上方显示一行；条目照常可浏览可安装 |
| 超时 | 2.5s（`REMOTE_TIMEOUT_MS`）；两条候选串行最坏 5s，之后一分钟不再试（负缓存） |
| 体积 / 条数 | 目录 ≤ 512 KiB、条目 ≤ 200 条，超出的部分忽略并记日志 |
| 内置目录 | 只在「本地没有 `index.json` **且** 远端一条都没拿到」时兜底 |

响应形态（`GET /api/plugin-store/catalog`）：

```json
{
  "items": [ { "id": "example-echo-live", "source": "tag", "…": "…" } ],
  "remoteUrl": "https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v3.6.7-oem.1/platform/plugin-store/index.json",
  "remoteError": "…@v3.6.7-oem.1/… → 远端返回 HTTP 404；…@main/… → 连接 cdn.jsdelivr.net 超时（正在使用上次成功拉取的目录缓存）"
}
```

`remoteUrl` 是**实际命中**的候选（上面这条就是「tag 还没有 → 落到 `main`」的形态），
`remoteError` 里按尝试顺序列出每个候选的失败原因。

`remoteUrl` / `remoteError` 都是**可选**字段，只在有意义时出现。

### 11.6 自建 registry 的最小步骤

1. **准备目录**：任意静态 HTTP(S) 服务即可（GitHub raw、对象存储、Nginx、CDN）。
   目录结构就是 §1 那张图，去掉 `archives/`（那是网关自己写的）：

   ```
   <registry>/
   ├── index.json
   └── packs/
       ├── my-plugin-1.0.0.zip
       └── …
   ```

2. **算摘要**：

   ```bash
   sha256sum packs/my-plugin-1.0.0.zip | awk '{print $1}'
   ```

3. **写条目**：`archive` 建议直接写绝对 `https://` 地址（相对写法也行，按
   `index.json` 的地址补全）。`permissions` 必须**覆盖**包内 `wasm.json` 的
   `requires`，少报会被拒装。

4. **指向它**：

   ```bash
   export AGENT2API_PLUGIN_STORE_REMOTE=https://registry.example.com/plugin-store/index.json
   ```

   或在 `<商店目录>/remote.json` 写 `{"url": "https://registry.example.com/plugin-store/index.json"}`。
   手机端改不了环境变量，用 `remote.json`（路径见 [§10.2](#102-商店目录在哪app-沙箱内)）。

5. **自检**（本目录的工具对远端形态同样适用）：

   ```bash
   node platform/plugin-store/validate.mjs platform/plugin-store   # 远端形态：archive 是绝对 URL
   ```

   然后把网关日志的 tag 调到 `PluginStore`，刷新商店页确认条目出现、`source` 是
   `remote`、点安装能走完下载 → 校验 → 解包 → 激活。

6. **发布新版本**：只改 `index.json` 里的 `version` / `archive` / `sha256` 三处。
   自己搭的静态源 / 对象存储（**不经过 jsDelivr**）改完即生效，等缓存过期
   （≤10 分钟）或重启网关即可看到；走 jsDelivr 的 tag 引用必须打新 tag，
   见 [§11.8](#118-jsdelivr-的两种引用语义发版才有新目录)。

### 11.7 本仓库的远端目录

`platform/plugin-store/index.json`（**根级**，与 `example/index.json` 不是一个东西）
就是默认远端源指向的文件。条目的 `archive` **钉在 tag 上**：

```
https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v3.6.7-oem.1/platform/plugin-store/packs/<file>.zip
```

为什么不是 `@main` / `raw/main`：目录在 tag、归档在分支是**时间炸弹** —— `main` 上的
zip 一旦被重打包（同一份 `packs/` 被重新生成），登记过的 `sha256` 就对不上，装包会
被拒（而且「摘要不符」是**故意**不回落内置的）。两边同引用、同生命周期才有的可复现，
见 [§11.9](#119-归档地址也要钉不可变引用)。

六条条目，都是「点得动、装得上、跑得起来」：

- `example-echo-live`：真模块，**装完能激活**（详见 [§7.1](#71-example-echo-live装上就能激活的那一个)）。
  它仍然不是功能插件（`chat: false`，只应 `init` 与 `ping`），但「装上 → 实例化 →
  INIT 握手 → 宿主调用拿回合法回包」这一段有端到端证据。
- `key-expiry-watch`：`target: task-script` 的定时任务插件，装完在「定时任务」页配 cron
  真跑（详见 §12）。
- `text-tools` / `usage-digest` / `channel-check` / `reminder-ping`：四个**纯本地**的
  定时任务插件（不联网、不需要账号、不依赖桌面端），装完在手机上直接点按钮或按 cron
  跑出结果（清单见 §12.5）。

`example-hello` / `example-echo` 已从这份目录撤下（见 §7）：空 wasm 的包点安装必然在
激活阶段失败并回滚，留在默认目录里就是两个坑。zip 与说明仍保留，供链路复验。

**撤下了却还出现在手机端**，是旧版默认地址的 jsDelivr **分支缓存**（`@main` 的那份
旧内容）。默认候选链现在先读版本 tag（不可变缓存），打 tag 之后这种「撤下了还
在列表里」会随一次发版彻底消失 —— 见 [§11.8](#118-jsdelivr-的两种引用语义发版才有新目录)。

要装完真能跑业务，得用插件 SDK 编出真模块替换 `plugin.wasm`。

### 11.8 jsDelivr 的两种引用语义：tag 钉内容，main 出新条目

默认源走 jsDelivr 的 GitHub 镜像（`cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>`），
因为目标网络对 `raw.githubusercontent.com` 有 RST 阻断（§7.2 有实测表）。
但 `<ref>` 写**分支**还是写 **tag**，缓存语义完全不同：

| 引用形式 | 例 | 缓存行为 | 后果 |
| --- | --- | --- | --- |
| 分支引用 | `@main` | CDN 缓存**很久不失效**（实测：目录改过、也合进 main 了，仍返回旧内容） | 手机端看到旧目录：列着已撤下 / 注定装不上的条目，点安装必然失败 |
| tag 引用 | `@v3.6.7-oem.1` | **不可变**：同一 tag 的内容永远不变 | 读到的一定是那次发版的目录，不会「改了不生效」，也不会读到一半被换掉 |

**为什么两份都要**：商店目录是「用户点安装」的唯一依据，两种引用各解决一半问题。

- 只读 tag：分支缓存带来的「撤下了还在列表里」彻底消失，但也**永远看不到新条目**
  —— tag 不可变，每加一条插件都得发一次版。这是「商店里就两条，用户判定为没有
  插件」的直接成因。
- 只读 `main`：新条目立刻能看见，但 CDN 分支缓存会让「撤下的条目」继续被列出。

所以 `store.rs` 把两份目录**都拉下来做并集**（`merge_layers`）：tag 那一层保证
「发版时刻的内容一定可见」，`main` 那一层负责「新条目不必发版就能出现」。同一个
id 两边都有时取**版本号更高**的一条；版本相等时按 tag > `main` > 本地 > 内置
（tag 不可变，优先采信）。条目上的 `source`（`tag` / `branch`）如实标出胜出的
那一层，界面据此画来源角标。

**没有代价了吗**：有，但是可控的。并集意味着 `main` 上一份写坏的目录也会立刻
显示出来 —— 因此改 `index.json` 之后发布前必须跑 §12.3 的校验，且**新条目的
`archive` 必须钉在不可变引用上**（§11.9），否则又会回到「点了装不上」。

发版流程（本仓库默认源）：

```bash
# 1. 改目录 / 加包，本地自检
node platform/plugin-store/validate.mjs platform/plugin-store
# 2. 合进 main
# 3. 打 tag：名字必须等于 v{crate_version}（crate 版本见
#    desktop-tauri/src-tauri/server/Cargo.toml），否则候选链第一条 404
git tag v3.6.7-oem.1 && git push origin v3.6.7-oem.1
# 4. 确认 CDN 已经有这份（刚打完 tag 可能 404 几秒到几分钟）
curl -sI https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v3.6.7-oem.1/platform/plugin-store/index.json
```

**自建源就把地址指到自己的 CDN**，不要再依赖 jsDelivr 的缓存语义：

```bash
export AGENT2API_PLUGIN_STORE_REMOTE=https://registry.example.com/plugin-store/index.json
# 手机端改不了环境变量，用 <商店目录>/remote.json 写 {"url": "…"}（见 §10.2）
```

自建源上是**你自己的缓存策略**：想「改完立刻生效」就把 `index.json` 的
`Cache-Control` 设成 `no-cache` 或短 TTL（如 `max-age=60`）；想「按版本钉住」就把
目录放到 `/v<version>/index.json` 这类不可变路径上。网关侧只缓存 10 分钟（§11.5），
不会替你的 CDN 决定。

**关于请求头**：网关**不发** `Cache-Control: no-cache`。出网层
（`third_party::net::fetch_public_bytes`）固定了自己的 UA / Accept /
Accept-Encoding，不接受自定义请求头；要发它就得在 `store.rs` 里重写
「DNS 绑定 + 每跳重新校验」那套边界，不值得（而且 jsDelivr 也不保证遵守）。
真正的 cache-busting 由 tag 引用承担：**不可变内容不需要请求头来破缓存**。

### 11.9 归档地址也要钉不可变引用

`archive` 与目录**同引用**是硬要求：

| 写法 | 能不能用 | 说明 |
| --- | --- | --- |
| `@v<version>/…/packs/x.zip` | ✅ 推荐 | 发版条目就用它：标签不可变，zip 与目录同生命周期 |
| `@<commit-sha>/…/packs/x.zip` | ✅ 未发版的新条目 | 提交 SHA 同样不可变 —— 新条目在打 tag 之前用这一档 |
| `@main/…` / `raw/…/main/…` | ❌ | `main` 上的 zip 一旦被重打包，登记的 `sha256` 就失效，装包必被拒 |
| 同目录相对路径 `packs/x.zip` | ✅ 仅内置目录 | 远端目录里的相对写法会按 `index.json` 的地址补全 —— 也就是又回到「目录在 tag、归档跟着目录」的同引用，可接受但不如显式钉 tag 清楚 |

`sha256` 是唯一的字节锚点，但**它只防「归档被换而索引没换」**：索引与归档一起
被换时拦不住（§11.4）。把两边都钉在不可变引用上，才是「同一份目录永远指向同一
份字节」。

发版流程里对应的一句话：**先合 `main`（新条目用 SHA 引用），再打 tag，再把条目
改成 `@v<version>`** —— 顺序反了会出现「tag 里没有这个 zip」的 404。

### 11.10 弱网：2.5 秒超时 + 60 秒负缓存

候选是两条，串行拉取最坏 `2 × REMOTE_TIMEOUT_MS`。旧值是 5s ⇒ **弱网下每次进
商店都要干等 10 秒**才出列表。现在两档一起收：

| 机制 | 值 | 行为 |
| --- | --- | --- |
| 单候选超时 | `REMOTE_TIMEOUT_MS = 2_500` | 一次目录请求最多等 2.5 秒 |
| 负缓存 | `REMOTE_NEGATIVE_TTL_MS = 60_000` | 全部候选失败后 60 秒内**一次远端都不打**，直接重放上一轮结论（空目录 + 原错误，或当时还能用的旧缓存） |
| 清除 | 任一候选成功 | 立刻清负缓存，下一次照常拉 |
| 日志 | 命中负缓存 | 打一行 `远端目录负缓存命中（… 毫秒前全部候选失败，… 毫秒内不再请求远端）` |

窗口内商店直接用本地 / 内置目录，列表照常可浏览；`remoteError` 里保留上一轮的
失败原因，所以界面那行提示不会凭空消失。用户改完网络最多等**一分钟**就能重新
探测（重启网关也会清掉这份内存状态）。

## 12. 定时任务插件（`target: task-script`）

商店目录里有**第二种包形态**。它装的不是 wasm 提供商，而是「定时任务」页里能配 cron
真跑的脚本插件：宿主用内嵌 QuickJS 执行它（`core/task_plugins/sandbox.rs`）。

### 12.1 什么时候用它

| 想做的事 | 用哪种包 |
|---|---|
| 新增一个上游提供商 / 改请求转发 | wasm 提供商包（`target: wasm32-unknown-unknown`） |
| 定时跑一件事：巡检、签到、报表、提醒 | **`target: task-script`** |

任务脚本不需要 Rust 工具链：写一个 `script.js`，宿主解包后存进 `task_plugins` 表，
用户配好 cron 就能跑。

### 12.2 包内格式

```
pack.json     # 清单：{"id","name","version","category":"scheduled_task","target":"task-script","entry":"script.js", …}
script.js     # 单文件插件：头部声明块 + onAction / onSchedule
README.md     # 可选；给读源码的人看（商店详情页的 readme 由 index.json 提供）
icon.svg      # 可选；icon.png / icon.webp 也行，导入时转成 data URL 存库
```

`script.js` 必须是**头部声明块 + 脚本**的单文件形式：

```js
/* @agent2api-task-plugin
{
  "id": "my-task-plugin",
  "name": "我的定时插件",
  "version": "1.0.0",
  "defaultCron": "0 9 * * *",
  "defaultTimezone": "Asia/Shanghai",
  "defaultTimeout": 20,
  "permissions": { "domains": [], "notify": false, "captcha": false },
  "fields": [ { "key": "token", "label": "令牌", "type": "password" } ],
  "actions": [ { "id": "refresh", "label": "刷新", "variant": "default", "placement": "footer" } ],
  "statusFields": [ { "key": "state", "label": "状态" } ]
}
*/

export async function onAction(action, ctx) { /* 用户点按钮 */ }
export async function onSchedule(ctx) { /* 定时 / 手动运行 */ }
```

`permissions.domains` 是**网络白名单**：留空数组就等于「这个插件不联网」，
沙箱里任何 `ctx.http` 调用都会被宿主拒绝。宿主还提供 `ctx.storage`（按任务隔离、
加密落库、256 KB / 256 键）、`ctx.notify.send`（受用户开关控制）、`ctx.crypto`、
`ctx.captcha`、`ctx.log`。返回值只认 `message` / `level` / `status` / `patchForm` /
`qrText` / `imageDataUrl`。

`pack.json` 的 `id` / `version` 必须与脚本头部一致 —— 宿主解包时会比，不一致直接拒装。
`pack.json` 里的 `signature` 可选：有值就要求 ed25519 签名（覆盖
`task-script-v1` / id / version / `sha256(script.js)` 四段），官方商店安装走这条；
本机导入的未签名包不要求签名。

### 12.3 打包与校验

```bash
python platform/plugin-store/build-task-plugin.py --id key-expiry-watch   # 写 packs/<id>-<version>.zip
python platform/plugin-store/build-task-plugin.py --all --check            # 校验已打好的包
python platform/plugin-store/verify-task-plugin.py                         # 结构 / 目录 / sha256 交叉核对
python platform/plugin-store/build-builtin-catalog.py                      # 重建内置目录
```

`validate.mjs` **校验器支持两种包形态**：同一份目录里 wasm 包与 `target: task-script`
包可以混着放，它按包体形状分流（判据与网关同一条，见 `core/task_plugins/store_remote.rs`
的 `looks_like_task_plugin_zip`），wasm 包仍查 `wasm.json` 与「目录权限 ⊇ 包内能力」，
任务包则查 `pack.json` + `script.js`、头部声明块、`permissions.domains` / `notify` 与
三方 id/version 一致，不做那套能力对账：

```bash
node platform/plugin-store/validate.mjs platform/plugin-store                       # 根级远端目录
node platform/plugin-store/validate.mjs desktop-tauri/src-tauri/server/assets/plugin-store   # 内置目录
```

zip 用固定时间戳与固定成员顺序，因此**同一份源码打出来的字节可复现**，
`index.json` 里登记的 `sha256` 才能跨机器一致。

### 12.4 安装链路

同一条商店安装入口，在 `store::install_entry` 里按包体形状分流：

```
目录条目 → read_archive（下载 / 内置兜底 + sha256）
        → looks_like_task_plugin_zip 吗？
             ├─ 是 → prepare_zip_bytes（解包 + 校验 + 签名）→ upsert 进 task_plugins 表
             └─ 否 → packages::prepare（wasm 清单校验）→ 解包落盘 → 激活宿主
```

分流之后：商店里显示「已安装」，`/api/task-plugins` 立刻能读到它，「定时任务」页
可以新建任务；卸载走 `DELETE /api/plugin-store/{id}`，删的是 `task_plugins` 表里
那一行（与 `DELETE /api/task-plugins/{id}` 同一动作）。

定时任务包**不做** `ensure_catalog_covers_pack` 那套权限对账：它没有 `wasm.json`，
能力声明在脚本头部，由「定时任务」页逐项展示与开关。

### 12.5 现有条目

五个 `target: task-script` 插件，全部**不联网**（`permissions.domains = []`）、不需要
上游账号、不依赖桌面端 —— 装上去就能在手机上点按钮或按 cron 跑出结果：

| 插件 | 做什么 | 权限 | 端到端证据（`core/plugin_host/store.rs`） |
| --- | --- | --- | --- |
| `key-expiry-watch` 凭据到期巡检 | 登记凭据到期日 → 按 cron 巡检 → 临期发通知 | `notify` | `task_script_pack_installs_from_the_store_and_really_runs`（安装 → 落表 → 沙箱真跑 → 卸载） |
| `text-tools` 文本工具箱 | 去重行 / 排序 / 统计字数行数 / 提取网址 / 提取邮箱，结果回显 + 最近 10 次历史 | 无 | `text_tools_pack_installs_from_the_store_and_really_dedupes`（去重 5 行 → 3 行、按数字排序、卸载） |
| `usage-digest` 用量日报 | 登记额度与已用量 → 算剩余 / 日均 / 还能撑几天 → 每日日报，临超支发通知 | `notify` | `usage_digest_pack_installs_from_the_store_and_really_writes_the_report`（登记 → 90% 预警 → 定时日报 → 关掉通知仍出报并说明原因） |
| `channel-check` 渠道配置体检 | 渠道清单逐条体检：必填项、Key 空/占位符/没贴全、地址格式、重复项 → 问题清单 | `notify` | 结构 / 三方一致由 `verify-task-plugin.py` 与 `validate.mjs` 覆盖；插件行为见 `plugins/channel-check/README.md` |
| `reminder-ping` 定时提醒 | 事项 + 时间（一次性 / 每天）→ 到点推送；没有可用渠道时把原因显示出来 | `notify` | 同上（`no_channel_enabled` / `disabled_by_user` 语义见 `plugins/reminder-ping/README.md`） |

`key-expiry-watch` 是第一个真正干活的插件；其余四个是「手机上要有插件、而且点得动」
这一轮补的：全部只用宿主已有能力（`ctx.form / ctx.task / ctx.storage / ctx.notify /
ctx.crypto / ctx.log`），没有一条假装能读宿主的用量统计或探测远端 —— 读不到的就说读不到。

### 12.6 官方目录的定时任务条目（official 层）

商店目录除了上面四层（tag ∪ main 远端 + 本地 `index.json` + 内置兜底），还会把**官方
插件目录**（`catalog.json`，见 `core/plugin_host/catalog.rs`）里 `category =
scheduled_task` 的条目并进来，来源标 `official`。手机端「定时任务插件」页签读的
`/api/plugin-store/catalog` 因此能看到官方条目，不用再「官网有、商店里没有」。

要点：

* **只合 scheduled_task**：官方目录 51 条里，agent / web 是提供商插件（走
  `/api/plugins*` 那条线，服务端 `api::plugins_list::is_provider_store_item` 按
  `category` 过滤，两边口径一致），`local_collector` 是本机采集器包（商店目录没有
  它的消费方）。这两类都不进商店目录。
* **版本在 Release 里**：官方条目一律 `version: null`，目录条目把版本收成空串并附
  `installMode: "latest_release"`（与提供商侧 `mark_unversioned_official` 同款标记）；
  界面把安装按钮画成「安装最新版」。
* **安装走官方发布路径**：`store::install_official_task_entry` 按 id 回官方目录
  （`catalog::resolve_install_entry` 的 official 层），目录没给版本时按
  `repository` 现查 GitHub Releases 挑 `task-script` 资产
  （`catalog::resolve_task_release_platform`），下载复用 `operations::download_asset`
  的判据（官网地址走 `update::download`，GitHub 资产按第三方公网口径：强制 HTTPS、
  禁私网、2 MiB 上限），sha256 与 Release 记录核对，然后与商店任务包同一条落盘链路
  （`looks_like_task_plugin_zip` → `prepare_zip_bytes` → upsert `task_plugins` 表）。
* **签名是硬要求**：官方 wasm 包要求可信签名，官方任务脚本包同一口径 —— 包内没有
  可验证的 ed25519 官方签名（`pack.json.signature`，见 §12.2）就整单拒绝。
* **形态不符就停**：下载到的包若不是任务脚本插件包（缺 `pack.json` 的
  `task-script` / `scheduled_task` 声明，也没有 `@agent2api-task-plugin` 脚本头部），
  安装直接报错停下，不做任何「凑合装上」的降级。
* **回滚与卸载**：安装归档照旧缓存进 `archives/{id}/{version}.zip`、安装记录写
  `plugin_store_installs`（`source = official`），回滚按包体形状分流到任务包路径
  （`store::rollback_task_entry`）；卸载删 `task_plugins` 表那一行，与商店自建任务
  包同一动作。


> 内置兜底：四个新包的 zip 既放进了 `desktop-tauri/src-tauri/server/assets/plugin-store/packs/`，
> 也在 `core/plugin_host/bundled.rs` 的 `PACKS` 表里各加了一行（`include_bytes!`）——
> 「离线 + 商店目录里没有这份文件」那一跳因此对新包同样成立
> （`builtin_entries_parse_like_a_real_catalog` 会逐条核对这件事）。
