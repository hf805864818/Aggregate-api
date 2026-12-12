#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""确定性生成 `example-echo-live` 插件包：手写 wasm32 字节 + STORED zip + 目录摘要。

为什么手写字节（而不是 SDK / wat2wasm）
────────────────────────────────────────────────────────────────
`example-echo-live` 要证明的不是「能编 iOS 风格大插件」，而是
**「商店 → 下载 → 校验 → 解包 → 宿主 INIT 握手 → 激活成功」这条链路对真模块成立**。
本机没有 cargo/rustc/wasm 工具链，而宿主侧对模块的要求是**四条导出 + 一个 memory**：

    memory              export, 线性内存
    a2a_abi_version     () -> i32        必须返回 1（wasm/manifest.rs::ABI）
    a2a_alloc           (i32) -> i32     申请入站缓冲区，返回指针（<0 = 失败）
    a2a_call            (i32,i32) -> i64 处理一条 JSON 信封，返回 (len<<32)|ptr

（签名逐字对应 `wasm/runtime.rs` 的 `get_typed_func` 调用：
 行 589 `::<(), i32>("a2a_abi_version")`、行 601 `::<i32, i32>("a2a_alloc")`、
 行 602 `::<(i32, i32), i64>("a2a_call")`、行 603 `get_memory("memory")`。）

少到只有这四条导出时，一个 type/function/memory/export/data/code 六段的模块
三百多字节就够，手写比引工具链更可控、也可审计 —— 重点是**它真的能被 wasmtime
实例化并完成握手**，而不是「像是个 wasm」。

限制（必须知道）
────────────────────────────────────────────────────────────────
* 不带工具链 → 没有 JSON 解析器，也不调用宿主（不 import `agent2api.call/read`）。
  所以它只实现**握手**（`init`）与**存活探测**（`ping`）；其余方法回一条明确的
  协议错误，而不是假装成功。
* 方法名不靠完整 JSON 解析，而是读信封前缀。宿主序列化的是 `runtime.rs` 里的
  `struct Envelope { method: &str, params: &Value }`，serde 按字段声明顺序输出，
  于是 `{"method":"` 之后 4 字节就是方法名首段：`init` / `ping` / `shut`。
* 零 imports：`Runtime::load` 只放行 `agent2api.call` / `agent2api.read`，本模块
  一条都不 import，因此不存在「导入了未授权系统接口」的失败面。

用法
────
    python platform/plugin-store/build-wasm-plugin.py            # 生成（wasm + zip + index 摘要）
    python platform/plugin-store/build-wasm-plugin.py --check    # 只比对，不写盘；漂移则退出码 1

产物是确定性的：固定线性内存布局、固定 DOS 时间戳、全部 STORED 不压缩、条目顺序固定，
同样的输入永远得到同样的字节与同样的 sha256。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PACKS_DIR = os.path.join(HERE, "packs")
INDEX_FILE = os.path.join(HERE, "index.json")
# 编进二进制的副本（`plugin_host/bundled.rs` 的 `include_bytes!` 指向这里）。
# 远端 raw 在目标网络被 RST、CDN 对 zip 会 301 回 raw，所以归档必须有内置兜底。
ASSETS_PACKS_DIR = os.path.join(
    HERE, "..", "..", "desktop-tauri", "src-tauri", "server", "assets", "plugin-store", "packs"
)

REPO = "hf805864818/Aggregate-api"
RAW = f"https://raw.githubusercontent.com/{REPO}/main/platform/plugin-store"

# ── 条目定义（唯一事实来源）────────────────────────────────────
# provider id 必须与握手回包里的 `id` 逐字一致：`Host::start_wasm` 会核对
# `providers[0].id == options.provider`（host.rs 行 96-98），不一致直接
# 「Wasm 提供商身份与安装清单不一致」。
PROVIDER_ID = "echo-live"
PACK_ID = "example-echo-live"
PACK_NAME = "示例 · Echo Live（真模块）"
VERSION = "0.1.0"

# `capabilities.chat` 在协议 crate 里默认是 true（provider.rs `#[serde(default = "yes")]`）。
# 声明 true 会连带要求 `chat.stream.v1` + `accounts.cas.v1` 两项能力，而本模块
# 并不实现对话转发 —— 与其在清单里撒谎，不如显式写 false：宿主跳过能力对账，
# 界面也不会把「不能聊」的包摆进对话选择器。
CAPABILITIES = {"chat": False}
REQUIRES: list[str] = []
ORIGINS: list[str] = []

# ── 线性内存布局 ───────────────────────────────────────────────
# 0..16        保留（便于肉眼识别 dump）
# 16..         三个固定回包（data 段）
# 65536..      入站缓冲区（a2a_alloc 返回的指针；按需 memory.grow）
DATA_BASE = 16
INPUT_BASE = 65536
MIN_PAGES = 1  # 64 KiB：够放三个回包

METHOD_OFFSET = 11  # `{"method":"` 的长度
HEADER = b'{"method":"'


def response_init() -> bytes:
    """INIT 回包：`{"result":[ProviderInfo]}`。

    `errors::decode` 只认两种外层形状：带 `error` 的失败，或带 `result` 的成功
    （wasm/errors.rs 行 21-40）。所以 provider 数组必须裹在 `result` 里。
    """
    provider = {"id": PROVIDER_ID, "label": "Echo Live", "capabilities": CAPABILITIES}
    return json.dumps(
        {"result": [provider]},
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


def response_null() -> bytes:
    """存活探测回包：`ping` 按协议应立刻回 `null`。"""
    return b'{"result":null}'


def response_error() -> bytes:
    """其余方法：一条明确的协议错误，不假装成功。

    形状对应 `wasm/errors.rs` 的 `Failure`（`deny_unknown_fields`：
    只允许 message/code/status/upstream_code/reset_at/credential_scope）。
    """
    return json.dumps(
        {
            "error": {
                "message": (
                    "echo-live 是链路验证插件：只实现 init 握手与 ping 存活探测，"
                    "不实现对话/目录/登录等上游转发"
                ),
                "code": "unsupported",
            }
        },
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


# ── LEB128 ────────────────────────────────────────────────────
def uleb(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def sleb(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        done = (value == 0 and not byte & 0x40) or (value == -1 and byte & 0x40)
        out.append(byte if done else byte | 0x80)
        if done:
            return bytes(out)


def section(section_id: int, payload: bytes) -> bytes:
    return bytes([section_id]) + uleb(len(payload)) + payload


def vec(items: list[bytes]) -> bytes:
    return uleb(len(items)) + b"".join(items)


# ── 模块 ──────────────────────────────────────────────────────
def build_module() -> bytes:
    init, null, err = response_init(), response_null(), response_error()

    # data 段：三个回包首尾相接，指针在生成时算好
    p_init = DATA_BASE
    p_null = p_init + len(init)
    p_err = p_null + len(null)
    data_blob = init + null + err

    def packed(pointer: int, length: int) -> int:
        return (length << 32) | pointer

    # 方法名首段的 4 字节 LE 整数（比较用）
    def magic(text: str) -> int:
        raw = text.encode("ascii")
        assert len(raw) == 4, text
        return int.from_bytes(raw, "little")

    m_init, m_ping, m_shut = magic("init"), magic("ping"), magic("shut")

    # 类型段：() -> i32 / (i32) -> i32 / (i32,i32) -> i64
    types = vec([
        b"\x60\x00\x01\x7f",
        b"\x60\x01\x7f\x01\x7f",
        b"\x60\x02\x7f\x7f\x01\x7e",
    ])
    functions = vec([uleb(0), uleb(1), uleb(2)])
    memories = vec([b"\x00" + uleb(MIN_PAGES)])  # 无上限；由宿主 StoreLimits 兜底

    exports = vec([
        uleb(len(b"a2a_abi_version")) + b"a2a_abi_version" + b"\x00" + uleb(0),
        uleb(len(b"a2a_alloc")) + b"a2a_alloc" + b"\x00" + uleb(1),
        uleb(len(b"a2a_call")) + b"a2a_call" + b"\x00" + uleb(2),
        uleb(len(b"memory")) + b"memory" + b"\x02" + uleb(0),
    ])

    # func 0：a2a_abi_version() -> 1
    body_abi = b"\x00" + b"\x41" + sleb(1) + b"\x0b"

    # func 1：a2a_alloc(len) -> INPUT_BASE，必要时 memory.grow 到 (INPUT_BASE+len) 所在页
    #   局部 1 = pages_needed，局部 2 = 当前页数
    body_alloc = b"".join([
        b"\x01\x02\x7f",                    # 两个 i32 局部
        b"\x20\x00",                        # local.get 0        (len)
        b"\x41" + sleb(INPUT_BASE + 0xFFFF),  # i32.const len+INPUT_BASE+65535
        b"\x6a",                            # i32.add
        b"\x41" + sleb(16),                 # i32.const 16
        b"\x76",                            # i32.shr_u          → pages_needed
        b"\x21\x01",                        # local.set 1
        b"\x3f\x00",                        # memory.size
        b"\x21\x02",                        # local.set 2
        b"\x20\x01\x20\x02\x4b",            # pages_needed > current ?
        b"\x04\x40",                        # if
        b"\x20\x01\x20\x02\x6b",            #   pages_needed - current
        b"\x40\x00",                        #   memory.grow
        b"\x41" + sleb(-1) + b"\x46",       #   == -1 ?
        b"\x04\x40",                        #   if
        b"\x41" + sleb(-1),                 #     i32.const -1
        b"\x0f",                            #     return
        b"\x0b",                            #   end
        b"\x0b",                            # end
        b"\x41" + sleb(INPUT_BASE),         # i32.const INPUT_BASE
        b"\x0b",                            # end (function)
    ])

    def eq_magic(value: int) -> bytes:
        return b"\x41" + sleb(value) + b"\x46"  # i32.const v; i32.eq

    def ret_i64(value: int) -> bytes:
        return b"\x42" + sleb(value) + b"\x0f"  # i64.const v; return

    # func 2：a2a_call(ptr, len) -> (len<<32)|ptr
    #   局部 2 = 信封里的方法名首 4 字节
    body_call = b"".join([
        b"\x01\x01\x7f",                    # 一个 i32 局部
        # len < 15 → 连 4 字节方法名都读不到，按协议错误回
        b"\x20\x01",
        b"\x41" + sleb(METHOD_OFFSET + 4),  # i32.const 15
        b"\x49",                            # i32.lt_u
        b"\x04\x40",                        # if
        ret_i64(packed(p_err, len(err))),
        b"\x0b",                            # end
        # 读 ptr+11 处的 4 字节方法名
        b"\x20\x00",                        # local.get 0  (ptr)
        b"\x28\x00" + uleb(METHOD_OFFSET),  # i32.load align=1 offset=11
        b"\x21\x02",                        # local.set 2
        b"\x20\x02" + eq_magic(m_init) + b"\x04\x40",
        ret_i64(packed(p_init, len(init))),
        b"\x0b",
        b"\x20\x02" + eq_magic(m_ping) + b"\x04\x40",
        ret_i64(packed(p_null, len(null))),
        b"\x0b",
        b"\x20\x02" + eq_magic(m_shut) + b"\x04\x40",
        ret_i64(packed(p_null, len(null))),
        b"\x0b",
        ret_i64(packed(p_err, len(err))),
        b"\x0b",                            # end (function)
    ])

    code = vec([uleb(len(b)) + b for b in (body_abi, body_alloc, body_call)])

    data_section = vec([
        b"\x00" + b"\x41" + sleb(DATA_BASE) + b"\x0b" + uleb(len(data_blob)) + data_blob
    ])

    return b"".join([
        b"\x00asm\x01\x00\x00\x00",
        section(1, types),
        section(3, functions),
        section(5, memories),
        section(7, exports),
        section(10, code),
        section(11, data_section),
    ])


# ── 包内清单 ──────────────────────────────────────────────────
def pack_manifest() -> dict:
    return {
        "id": PACK_ID,
        "name": PACK_NAME,
        "version": VERSION,
        # 必须等于网关 PROTOCOL_VERSION（当前 1）
        "protocol": 1,
        "providers": [
            {
                "id": PROVIDER_ID,
                "label": "Echo Live",
                "order": 20,
                "default_enabled": True,
            }
        ],
        # wasm 入口只认 wasm32-unknown-unknown 这一档（manifest::TARGET）
        "entry": {"wasm32-unknown-unknown": "plugin.wasm"},
    }


def wasm_permissions() -> dict:
    return {"abi": 1, "requires": REQUIRES, "origins": ORIGINS}


def pretty(value) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def pack_files() -> list[tuple[str, bytes]]:
    return [
        ("pack.json", pretty(pack_manifest())),
        ("wasm.json", pretty(wasm_permissions())),
        ("plugin.wasm", build_module()),
    ]


# ── 确定性 STORED zip（与 build-example-packs.mjs 逐字节同构）──
def _crc_table() -> list[int]:
    table = []
    for n in range(256):
        c = n
        for _ in range(8):
            c = (0xEDB88320 ^ (c >> 1)) if c & 1 else (c >> 1)
        table.append(c)
    return table


CRC_TABLE = _crc_table()


def crc32(data: bytes) -> int:
    c = 0xFFFFFFFF
    for byte in data:
        c = CRC_TABLE[(c ^ byte) & 0xFF] ^ (c >> 8)
    return c ^ 0xFFFFFFFF


DOS_TIME = 0
DOS_DATE = 0x0021  # 1980-01-01


def build_zip(files: list[tuple[str, bytes]]) -> bytes:
    locals_, centrals = [], []
    offset = 0
    for name, data in files:
        name_bytes = name.encode("utf-8")
        crc = crc32(data)
        local = bytearray(30)
        local[0:4] = (0x04034B50).to_bytes(4, "little")
        local[4:6] = (20).to_bytes(2, "little")
        local[6:8] = (0).to_bytes(2, "little")
        local[8:10] = (0).to_bytes(2, "little")  # STORED
        local[10:12] = DOS_TIME.to_bytes(2, "little")
        local[12:14] = DOS_DATE.to_bytes(2, "little")
        local[14:18] = crc.to_bytes(4, "little")
        local[18:22] = len(data).to_bytes(4, "little")
        local[22:26] = len(data).to_bytes(4, "little")
        local[26:28] = len(name_bytes).to_bytes(2, "little")
        local[28:30] = (0).to_bytes(2, "little")
        locals_.extend([bytes(local), name_bytes, data])

        central = bytearray(46)
        central[0:4] = (0x02014B50).to_bytes(4, "little")
        central[4:6] = (20).to_bytes(2, "little")
        central[6:8] = (20).to_bytes(2, "little")
        central[8:10] = (0).to_bytes(2, "little")
        central[10:12] = (0).to_bytes(2, "little")
        central[12:14] = DOS_TIME.to_bytes(2, "little")
        central[14:16] = DOS_DATE.to_bytes(2, "little")
        central[16:20] = crc.to_bytes(4, "little")
        central[20:24] = len(data).to_bytes(4, "little")
        central[24:28] = len(data).to_bytes(4, "little")
        central[28:30] = len(name_bytes).to_bytes(2, "little")
        central[30:32] = (0).to_bytes(2, "little")
        central[32:34] = (0).to_bytes(2, "little")
        central[34:36] = (0).to_bytes(2, "little")
        central[36:38] = (0).to_bytes(2, "little")
        central[38:42] = (0).to_bytes(4, "little")
        central[42:46] = offset.to_bytes(4, "little")
        centrals.extend([bytes(central), name_bytes])

        offset += len(local) + len(name_bytes) + len(data)

    central_bytes = b"".join(centrals)
    end = bytearray(22)
    end[0:4] = (0x06054B50).to_bytes(4, "little")
    end[4:6] = (0).to_bytes(2, "little")
    end[6:8] = (0).to_bytes(2, "little")
    end[8:10] = len(files).to_bytes(2, "little")
    end[10:12] = len(files).to_bytes(2, "little")
    end[12:16] = len(central_bytes).to_bytes(4, "little")
    end[16:20] = offset.to_bytes(4, "little")
    end[20:22] = (0).to_bytes(2, "little")
    return b"".join(list(locals_) + [central_bytes, bytes(end)])


# ── 目录条目 ──────────────────────────────────────────────────
def catalog_entry(sha256: str, archive_name: str) -> dict:
    return {
        "id": PACK_ID,
        "name": PACK_NAME,
        "version": VERSION,
        "summary": (
            "真 Wasm 模块示例：手写的 wasm32 二进制，装进商店后能通过宿主 INIT 握手并激活"
            "（不再回滚）。它只实现 init 与 ping，用来证明「下载→校验→解包→激活」对真模块成立。"
        ),
        "readme": (
            "# 示例 · Echo Live（真模块）\n\n"
            "与 `example-hello` / `example-echo` 不同，这个包里的 `plugin.wasm` **不是空模块**：\n"
            "它是三百多字节的合法 wasm32 模块，导出 `memory` / `a2a_abi_version` / "
            "`a2a_alloc` / `a2a_call`，能被宿主实例化并完成 INIT 握手。\n\n"
            "## 发生了什么\n\n"
            "1. 商店从目录读出条目，下载归档，比对 `sha256`；\n"
            "2. 解包落盘到 `plugins/example-echo-live/0.1.0/`，做权限对账；\n"
            "3. 宿主加载 `plugin.wasm`，调 `a2a_abi_version()` 拿到 `1`，"
            "`a2a_alloc` 拿到缓冲区，把 `{\"method\":\"init\",...}` 写进去，再调 `a2a_call`；\n"
            "4. 插件回 `{\"result\":[{\"id\":\"echo-live\",...}]}`，身份与安装清单一致 —— **激活成功**。\n\n"
            "## 它做什么、不做什么\n\n"
            "- `init`：回一个 provider（`echo-live`），`capabilities.chat = false`；\n"
            "- `ping`：回 `null`；\n"
            "- 其他方法：回一条明确的协议错误，**不假装成功**。\n\n"
            "也就是说：它证明的是安装与激活链路，不是对话转发。它不联网、不读账号、"
            "不 import 任何宿主函数（`requires: []`、`origins: []`）。\n\n"
            "- 包内文件：`pack.json`、`wasm.json`、`plugin.wasm`\n"
            "- 能力声明：无\n"
            "- 签名：无（未签名包，界面标「未验证」）\n\n"
            "字节由 `platform/plugin-store/build-wasm-plugin.py` 生成，`--check` 可复验。"
        ),
        "archive": f"{RAW}/packs/{archive_name}",
        "sha256": sha256,
        "permissions": [],
    }


# ── 主流程 ────────────────────────────────────────────────────
def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_index() -> dict:
    with open(INDEX_FILE, "r", encoding="utf-8") as handle:
        return json.load(handle)


def merge_entry(index: dict, entry: dict) -> dict:
    plugins = [item for item in index.get("plugins", []) if item.get("id") != PACK_ID]
    plugins.append(entry)
    return {"plugins": plugins}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只比对，不写盘")
    args = parser.parse_args()

    archive_name = f"{PACK_ID}-{VERSION}.zip"
    archive_path = os.path.join(PACKS_DIR, archive_name)

    wasm_bytes = build_module()
    zip_bytes = build_zip(pack_files())
    digest = sha256(zip_bytes)
    index_text = (
        json.dumps(merge_entry(load_index(), catalog_entry(digest, archive_name)),
                   indent=2, ensure_ascii=False) + "\n"
    ).encode("utf-8")

    # 内置副本要覆盖**目录里的每一个包**（不只是本脚本产的这个），否则
    # `plugin_host/bundled.rs` 那张表会有一个指向不存在的文件。
    def bundled_names() -> list[str]:
        if not os.path.isdir(PACKS_DIR):
            return []
        return sorted(name for name in os.listdir(PACKS_DIR) if name.endswith(".zip"))

    bundled = bundled_names()

    if args.check:
        problems = []
        if not os.path.exists(archive_path):
            problems.append(f"缺少 {archive_name}")
        elif sha256(open(archive_path, "rb").read()) != digest:
            problems.append(f"{archive_name} 内容漂移（需要重建）")
        if not os.path.exists(INDEX_FILE):
            problems.append("缺少 index.json")
        else:
            with open(INDEX_FILE, "rb") as handle:
                if handle.read() != index_text:
                    problems.append("index.json 与本脚本推算的目录不一致")
        for name in bundled:
            source = os.path.join(PACKS_DIR, name)
            copy = os.path.join(ASSETS_PACKS_DIR, name)
            if not os.path.exists(copy):
                problems.append(f"内置副本缺少 {name}")
            elif sha256(open(copy, "rb").read()) != sha256(open(source, "rb").read()):
                problems.append(f"内置副本 {name} 与 packs/ 不一致（需要重建）")
        for problem in problems:
            print(f"DRIFT {problem}")
        if problems:
            return 1
        print(f"OK    {archive_name}  wasm={len(wasm_bytes)}B  zip={len(zip_bytes)}B  sha256={digest[:12]}…")
        print(f"OK    index.json 一致")
        print(f"OK    内置副本 {len(bundled)} 个与 packs/ 逐字节一致")
        return 0

    os.makedirs(PACKS_DIR, exist_ok=True)
    with open(archive_path, "wb") as handle:
        handle.write(zip_bytes)
    os.makedirs(ASSETS_PACKS_DIR, exist_ok=True)
    bundled = bundled_names()  # 新包写完之后重新枚举，否则会漏掉它自己
    for name in bundled:
        with open(os.path.join(PACKS_DIR, name), "rb") as source:
            payload = source.read()
        target = os.path.join(ASSETS_PACKS_DIR, name)
        with open(target, "wb") as handle:
            handle.write(payload)
    with open(INDEX_FILE, "wb") as handle:
        handle.write(index_text)
    print(f"write {archive_name}  wasm={len(wasm_bytes)}B  zip={len(zip_bytes)}B  sha256={digest}")
    print(f"write {os.path.relpath(INDEX_FILE, HERE)}")
    print(f"write 内置副本 {len(bundled)} 个 → {os.path.relpath(ASSETS_PACKS_DIR, HERE)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
