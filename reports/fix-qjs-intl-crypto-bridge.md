# QuickJS 预置层修复：Intl polyfill 与 JS→Rust 桥参数类型

日期：2026-12-19

涉及文件：

- `_rel372c/Aggregate-api-main/desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host/qjs_prelude.js`
- `_qjs_sim/sim_batch.mjs`
- `_qjs_sim/intl_smoke.mjs`（新增）
- `reports/fix-qjs-intl-crypto-bridge.md`（本报告）

未修改任何 `.rs`、mobile 文件，未执行 vite build，未 commit/push。

## 一、根因

### 1. Vercel v0 插件：`Intl is not defined`

iOS 版内嵌 QuickJS（rquickjs）没有内建 `Intl`。v0 插件在模块顶层执行 `new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })`，加载期直接抛出 `Intl is not defined`，插件无法注册。

### 2. Kiro 插件：`Error converting from js 'object' into type 'array'`

Rust 侧桥函数签名（`script/host_qjs.rs` 的 `install_bridges()`，504/507/510/520/530 行）：

```rust
__a2a_digest(alg: String, bytes: Vec<u8>) -> Vec<u8>
__a2a_hmac(alg: String, key: Vec<u8>, bytes: Vec<u8>) -> Vec<u8>
__a2a_random(len: i32) -> Vec<u8>
__a2a_uuid() -> String
__a2a_user_load(spec: String, from: String) -> String
__a2a_send(text: String)
```

rquickjs 把 JS 值转成 `Vec<u8>` 时只接受 **普通 JS Array**，传 `Uint8Array` 会抛出：

```
Error converting from js 'object' into type 'array'
```

旧 prelude 的问题点：

1. `Hash.prototype.digest` 把 `joined`（`Uint8Array`）直接传给 `__a2a_digest`。
2. `Hmac.prototype.digest` 把 `this._key` 与 `joined`（均为 `Uint8Array`）直接传给 `__a2a_hmac`。
3. `nodeCrypto.randomBytes` 与 `nodeCrypto.getRandomValues` 调用 `__a2a_random(out, i, end)`，而 Rust 签名只有一个 `len: i32` 参数且返回新的 `Vec<u8>`；前者首个参数还是 `Uint8Array`，必然类型转换失败。
4. `globalThis.crypto.getRandomValues` 虽然只传一个长度参数，但只取一次随机数、且长度用的是 `byteLength`，超过 `1_048_575` 上限或非 8 位 typed array 时行为不对。

## 二、修法

### 任务 A：`Intl` 轻量 polyfill

位置：`qjs_prelude.js` 第 107–812 行（IIFE 顶部，`Buffer` 定义与任何使用处之前）；安装条件 `if (!g.Intl) { ... g.Intl = IntlPolyfill; }`（第 812 行）。

- 默认 locale：`en-US`（`resolvedOptions().locale` 未指定时返回 `en-US`）。
- `Intl.NumberFormat`
  - `style`: `decimal` / `currency` / `percent`
  - `currency` 符号表：USD `$`、CNY `¥`、EUR `€`、JPY `¥`、GBP `£`、HKD `HK$`、TWD `NT$`、KRW `₩`、INR `₹`、AUD `A$`、CAD `C$`，另附常见货币；未知代码回退为 `XXX 1.00` 形式
  - `currencyDisplay`: `symbol` / `code` / `name`
  - `minimumFractionDigits` / `maximumFractionDigits`（currency 默认 2/2、percent 默认 0、decimal 默认 0/3）
  - `minimumIntegerDigits`、`useGrouping`（默认 true，三位分组）
  - `format()`、`formatToParts()`（`minusSign` / `currency` / `integer` / `group` / `decimal` / `fraction` / `percentSign` 等）、`resolvedOptions()`、静态 `supportedLocalesOf`
  - `Number.prototype.toLocaleString(locales, options)` 走 polyfill
- `Intl.DateTimeFormat`
  - `timeZone` 固定偏移表（UTC、Asia/Shanghai、Asia/Tokyo、Asia/Seoul、Asia/Singapore、Asia/Hong_Kong、Asia/Kolkata、Europe/London、Europe/Paris、Europe/Berlin、America/New_York、America/Los_Angeles、America/Chicago 等 60+ 项；未知名回退本机 `-getTimezoneOffset()`）
  - `year` / `month` / `day` / `weekday` / `hour` / `minute` / `second` 的 `numeric` / `2-digit` / `short` / `long` / `narrow`
  - `hour12`、`hourCycle`（`h12` / `h23` / `h11` / `h24`）、`timeZoneName` 简版
  - `format()`、`formatToParts()`（`year` `month` `day` `weekday` `hour` `minute` `second` `dayPeriod` `literal` 等）、`resolvedOptions()` 返回 `{ locale, timeZone, ... }`
  - `Date.prototype.toLocaleString` / `toLocaleDateString` / `toLocaleTimeString` 走 polyfill
- `Intl.Collator`（`compare`、`resolvedOptions`，支持 `numeric` / `sensitivity` / `ignorePunctuation`）与 `String.prototype.localeCompare`
- `Intl.RelativeTimeFormat`（`format(value, unit)`，`numeric: 'always' | 'auto'`，en 输出 `3 days ago` / `in 2 hours` / `yesterday`，zh 简版）
- `Intl.PluralRules`（`select(n)`，en cardinal `one` / `other`，zh 恒为 `other`）
- `Intl.ListFormat`（`format([...])` / `formatToParts`，en `a, b, and c`）
- `Intl.Segmenter`（`segment(str)` 返回可迭代对象，yield `{ segment, index, input }`；grapheme 用 `Array.from` 按码点切分，另含 word / sentence 简易切分与 `containing()`）
- `Intl.supportedValuesOf(key)` 支持 `timeZone` / `calendar` / `currency` / `numberingSystem` / `collation` / `unit`
- 附带 `Intl.DisplayNames`（极简）与 `Intl.getCanonicalLocales`
- 所有构造器都支持 `new` 与不带 `new` 调用，构造阶段不抛异常；`typeof Intl === "object"`
- 只在 `!g.Intl` 时安装，并同时覆盖 `Number.prototype.toLocaleString`、三个 `Date.prototype.toLocale*` 与 `String.prototype.localeCompare`（原生 Intl 存在时不改动原生行为）

### 任务 B：JS→Rust 桥参数类型修复

位置：`qjs_prelude.js` 第 861–900 行（helper + WebCrypto）与 1280–1335 行（node:crypto）。

- 新增 `bridgeU8(x)`：把 `Uint8Array` / 类数组按字节拷贝成普通 `Array`（`x[i] & 255`）。
- 新增 `bridgeFillRandom(target, count)`：按每块 ≤ `1_000_000` 字节（Rust 上限 `1_048_575`）调用 `globalThis.__a2a_random(part)`，逐字节回填到目标数组。
- `Hash.prototype.digest`：`__a2a_digest(this._alg, bridgeU8(joined))`。
- `Hmac.prototype.digest`：`__a2a_hmac(this._alg, bridgeU8(this._key), bridgeU8(joined))`。
- `nodeCrypto.randomBytes(n, cb)`：`n` 缺省为 0，校验为非负整数（否则抛 `RangeError`）；用 `bridgeFillRandom` 分块填充 `Uint8Array`；返回 `Buffer.from(out)`，回调形态 `cb(null, buf)`。
- `nodeCrypto.getRandomValues(arr)`：校验 typed array，`bridgeFillRandom(arr, arr.length)` 回填并返回 `arr`。
- `globalThis.crypto.getRandomValues(arr)`：同样改为 `bridgeFillRandom(arr, arr.length)` 分块回填。
- 其余桥调用核对（均匹配 Rust 类型）：
  - `__a2a_fs(op: String, argsJson: String)`：`op` 来自固定字符串，`JSON.stringify(args)` 为 string；且 `fsArg` 会把路径转 string。
  - `__a2a_user_load(spec: String, fromDir: String)`：调用处已 `String(spec), String(fromDir || "")`。
  - `__a2a_uuid()`：无参调用。
  - `__a2a_send(text)`：由宿主 bundle 以 `JSON.stringify(frame)` 字符串调用。
  - `crypto.subtle.digest`：已使用 `Array.prototype.slice.call(view)` 传普通数组，符合 `Vec<u8>` 转换要求。

### 任务 C：模拟器贴合真机约束

`_qjs_sim/sim_batch.mjs`：

- 创建 vm context 后执行 `inCtx('globalThis.Intl = undefined')`，模拟 QuickJS 无 `Intl`；prelude 必须靠自身 polyfill 工作。
- 包装沙箱桥函数做 rquickjs 等价类型断言：
  - `__a2a_digest(alg, bytes)`：`alg` 必须 string、`bytes` 必须 `Array.isArray`，否则抛 `Error converting from js '<type>' into type 'array'`。
  - `__a2a_hmac(alg, key, bytes)`：`alg` string，`key` / `bytes` 必须普通 Array。
  - `__a2a_random(len)`：只取第一个参数，必须为合法 i32（整数、范围内），否则抛 `... into type 'i32'`；返回长度按 Rust 语义 `len > 0 && len < 1_048_576 ? len : 0`。
  - `__a2a_fs(op, args)`：两者必须 string。
  - `__a2a_user_load(spec, fromDir)`：两者必须 string。
  - `__a2a_send(text)`：必须 string。
  - `__a2a_uuid()`：不允许带参数（`arguments.length === 0`）。
- 保留原有 `--multi` 模式与 `OK/FAIL/SUMMARY` 输出格式。

新增 `_qjs_sim/intl_smoke.mjs`：在 vm 中禁用 Node `Intl` 后载入 prelude，逐条断言 Intl polyfill 行为。

## 三、测试命令与结果

> 注：`_qjs_sim/run_batch.sh` 第 3 行当前硬编码根目录为 `_rel372b/Aggregate-api-main`（旧树，未改动）。本次按要求在 `_rel372c/Aggregate-api-main` 上改动并用完全相同的 `sim_batch.mjs` 参数直接指向 `_rel372c` 执行；若要让 `run_batch.sh` 直接验证 `_rel372c`，只需把该行 `_rel372b` 改为 `_rel372c`（遵守本次只改清单文件的要求，未动它）。

### 1. Intl 冒烟测试

```bash
wsl -e bash -lc 'cd /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_qjs_sim && /opt/node-v24.22.3-linux-x64/bin/node intl_smoke.mjs'
```

结果：**SUMMARY pass 22 fail 0**

关键断言输出：

```
PASS typeof Intl === "object" => "object"
PASS NumberFormat en-US USD format(1234.5) => "$1,234.50"
PASS NumberFormat en-US USD format(0.5) => "$0.50"
PASS NumberFormat en-US maximumFractionDigits:2 format(12345.678) => "12,345.68"
PASS DateTimeFormat en-CA Shanghai parts -> 2026-12-19 => "2026-12-19"
PASS DateTimeFormat en-US UTC weekday/hour/minute parts => "Sat|05|07"
PASS DateTimeFormat().resolvedOptions().timeZone is string => "string"
PASS Segmenter grapheme "a😀b" -> 3 segments => "3|a|😀|b"
PASS Intl.supportedValuesOf("timeZone") is array with content => "true|true|true"
PASS RelativeTimeFormat en auto -1 day -> yesterday => "yesterday"
SUMMARY pass 22 fail 0
```

### 2. opencode-* 64 个提供商插件

```bash
wsl -e bash -lc 'cd /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_qjs_sim && /opt/node-v24.22.3-linux-x64/bin/node --max-old-space-size=4096 sim_batch.mjs /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_rel372c/Aggregate-api-main opencode-'
```

结果：

```
SUMMARY ok 64 fail 0
```

（`^OK` 行数 64。）

### 3. 指定插件回归

```bash
node --max-old-space-size=4096 sim_batch.mjs <_rel372c 根目录> v0-auth
node --max-old-space-size=4096 sim_batch.mjs <_rel372c 根目录> kiro-auth
node --max-old-space-size=4096 sim_batch.mjs <_rel372c 根目录> loomy-auth
```

结果：

```
OK   magpie-community__opencode-v0-auth :: OK v0        (SUMMARY ok 1 fail 0)
OK   magpie-community__opencode-kiro-auth :: OK kiro    (SUMMARY ok 1 fail 0)
OK   magpie-community__opencode-loomy-auth :: OK loomy  (SUMMARY ok 1 fail 0)
```

### 4. 新模拟器对旧 prelude 的负向验证

用同一份新 `sim_batch.mjs` 指向未修改的 `_rel372b`（旧 prelude）：

```
FAIL magpie-community__opencode-kiro-auth :: PKG_FAIL: 脚本插件加载失败：Error converting from js 'object' into type 'array'
FAIL magpie-community__opencode-v0-auth :: PKG_FAIL: 脚本插件加载失败：Cannot read properties of undefined (reading 'NumberFormat')
```

说明模拟器已能复现真机两类失败，而新 prelude 下均通过。

### 5. `--multi` 模式

```bash
node --max-old-space-size=4096 sim_batch.mjs <_rel372c 根目录> --multi magpie-community__opencode-kiro-auth magpie-community__opencode-v0-auth
```

结果：`MULTI OK kiro,v0`。

### 6. 桥加密功能冒烟（临时脚本，测完已删除）

在同样禁用 Intl、带严格类型断言的沙箱中验证：

- SHA-256("abc") 十六进制 = `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`
- HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog") = `f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8`
- `randomBytes(16)` 长度 16；`randomBytes(0)` 长度 0；`randomBytes(1000005)` 长度 1000005（分两块：1,000,000 + 5，无超限）
- `randomBytes` 回调形式 `cb(null, buf)` 正常
- `nodeCrypto.getRandomValues`、`crypto.getRandomValues`、`crypto.subtle.digest` 正常
- 记录到 `__a2a_random` 最大单次请求 1,000,000 字节，所有调用 ≤ 1,000,000

结果：`BRIDGE_SMOKE_OK`。

### 7. `_mp_all` 全目录运行说明

`_mp_all` 共 161 个目录，其中仅 64 个 `opencode-*` 是 OpenCode 提供商插件；其余 `agent-*` / `page-*` / `gateway-*` / `hooks-*` / `tools-*` 不是 OpenCode 提供商入口。全量运行时：

- 64 个 `opencode-*` 全部 OK；
- 其余非 OpenCode 包按既有规则报 `Package has no OpenCode provider entry` / `No compatible OpenCode (v1/v2) or Pi provider was exported` 等；
- 运行到 `magpie-community__tools-memorysql`（依赖 `bun:sqlite`，模拟器未提供）时在同一位置因未捕获的异步拒绝退出，与改动前基线 `_sim_full_final.out` 的行为一致（基线同为 66 OK / 88 FAIL 后在同一处退出）。

## 四、结论

- 64/64 `opencode-*` 插件在禁用 Node `Intl` + 严格 rquickjs 类型断言的模拟器下全部通过。
- `v0-auth`、`kiro-auth`、`loomy-auth` 均通过。
- Intl 冒烟 22/22 通过；桥加密冒烟全部通过。
- 未改动任何 Rust 签名、mobile 文件，未 commit/push。
- 剩余事项：`_qjs_sim/run_batch.sh` 的根目录仍指向 `_rel372b`（未在本次允许改动文件清单内，故未改）；需要时可把 `_rel372b` 改为 `_rel372c` 后直接使用该脚本。
