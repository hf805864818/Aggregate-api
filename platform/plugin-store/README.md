# 插件商店 · 本地目录源（示例 + 校验 + 安装）

> 仓库里原本没有任何示例目录，所以装完包、打开「插件 → 商店」永远只有一句
> 「插件目录是空的」，安装链路也就没法演示、没法验收。这个目录补上三样东西：
>
> - `example/` —— 一份能通过解析的目录 + 两个最小插件包；
> - `validate.mjs` —— 按网关真实判据做静态校验；
> - `install-example.sh` —— 把示例装进本机商店目录（幂等）。

目录源是**本地文件**，不是远端 feed：网关只读 `{config_dir}/plugin-store/index.json`，
不会联网。安全模型与限制见 [§5](#5-签名怎么来) 与 [§6](#6-警告本地目录源不是供应链安全边界)。

---

## 1. 落点

| 项 | 值 |
| --- | --- |
| 商店目录 | `$AGENT2API_PLUGIN_STORE_DIR`，否则 `{config_dir}/plugin-store` |
| 配置目录 `{config_dir}` | `$AGENT2API_PROXY_HOME` → `$WORKBUDDY_PROXY_HOME`（旧名）→ `~/.agent2api` |
| 索引文件 | `<商店目录>/index.json` |
| 归档 | `index.json` 里 `archive` 指向的 zip，**必须落在商店目录内** |
| 安装缓存 | 网关自己写 `<商店目录>/archives/<id>/<version>.zip`（回滚用，无需手建） |

判据来源：`desktop-tauri/src-tauri/server/src/server/core/plugin_host/store.rs`
（`store_dir` / `archive_path`）与 `src/paths.rs`（`config_dir`）。

```
{config_dir}/plugin-store/
├── index.json                     # 唯一的目录索引
├── packs/                         # 示例归档（archive 指向这里）
│   ├── example-hello-0.1.0.zip
│   └── example-echo-0.2.1.zip
└── archives/                      # 网关安装时写入的回滚缓存
    └── <id>/<version>.zip
```

接口（`catalog` / `detail` 每次请求都重读 `index.json`，所以改完刷新页面就能看到；
重启网关是保守做法，不是必须的 —— 安装脚本按惯例提示「重启网关后可见」）：

```
GET  /api/plugin-store/catalog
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

- ✅ **能**：目录解析（`catalog` / `detail`）、`sha256` 校验、zip 解包、清单校验、协议/ABI 校验、
  权限对账 —— 这些都在安装前的 `packages::prepare` 里跑，示例包全部通过。
- ❌ **不能**：真正点「安装」时，网关会在激活阶段起宿主并做一次 INIT 握手
  （`lifecycle.rs`：`call_coded(methods::gateway::INIT, …)`）。宿主要求模块导出
  `memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`（`wasm/runtime.rs`），
  空模块一个都没有，握手必失败 → `start_install` 报错 → `transaction.rollback()`
  把这一版撤掉。所以它是**解析与安装前链路的样例**，不是功能插件。
- 想要装完能跑的包：用 `agent2api-wasm-sdk` 编出真模块替换 `plugin.wasm`，其余字段照抄。

这也是为什么两个示例都**不签名**：它演示的是目录格式，不是发布流程。

---

## 8. 工具

| 文件 | 作用 |
| --- | --- |
| `validate.mjs` | 静态校验：字段齐全 / 类型 / id 与版本形态 / `sha256` 与归档一致 / `archive` 不越界 / zip 结构 / `pack.json`、`wasm.json` 字段 / 目录权限覆盖包内能力。`node validate.mjs [目录]`，退出码 0/1 |
| `build-example-packs.mjs` | 确定性重建示例 zip 与 `index.json` 摘要；`--check` 只比对不写盘 |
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
| 安装到一半失败并回滚 | 激活阶段（启动宿主 / 实例化 wasm）失败；示例包的空模块必然命中，见 §7 |

---

## 10 手机端 / 内嵌网关怎么用

手机端的「插件商店」读的是**本机网关**里的同一份 `{config_dir}/plugin-store/index.json`，
但手机上没有「终端里跑 `install-example.sh`」这条路：`{config_dir}` 落在 App 沙箱里，
要先知道它在哪里，再把文件放进去。

### 10.1 没放索引时看到的是什么：内置目录

为了让手机第一次打开商店不是空白/报错，网关内置了一份目录
（`desktop-tauri/src-tauri/server/assets/plugin-store/index.json`）：

- `{store_dir}/index.json` **不存在** → 返回内置目录，列表里能看到 `example-hello` /
  `example-echo` 两条**示例条目**，`readme` 里写着「把包放到 `packs/` 才能装」；
- 内置条目的 `archive` 指向 `{store_dir}/packs/…zip`，**仓库不附带这两个 zip 到这个目录**。
  所以点「安装」会明确失败 —— 这是有意的：内置目录只负责「讲清怎么装」，不伪造可安装的包；
- `index.json` **存在但 `plugins: []`** → 如实返回空列表，**不会**被内置目录替换
  （那是用户明确写了「没有插件」）；
- 想真的装示例：把 `platform/plugin-store/example/packs/*.zip` 放进
  `{store_dir}/packs/`，刷新商店，`sha256` 与内置条目一致，点「安装」就能走完校验链路
  （示例包是空模块，激活阶段仍会失败，见 §7）。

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
