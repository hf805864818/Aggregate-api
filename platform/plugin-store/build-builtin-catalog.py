#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""写内置目录（server/assets/plugin-store/index.json）。

内置目录是「商店页回落到的那一份」：商店目录里没有 index.json 时界面读它。
现在归档也内置了（`plugin_host/bundled.rs`），所以内置目录里的条目**点安装
就能装上**，不再要求用户先往 `{store_dir}/packs/` 里拷 zip。
"""
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PACKS = os.path.join(ROOT, "platform", "plugin-store", "packs")
TARGET = os.path.join(ROOT, "desktop-tauri", "src-tauri", "server", "assets", "plugin-store", "index.json")

ENTRIES = [
    {
        "id": "example-hello",
        "name": "示例 · Hello",
        "version": "0.1.0",
        "zip": "example-hello-0.1.0.zip",
        "permissions": [],
        "summary": "链路验证条目：归档内置在程序里，所以不联网也能装上；包里的 wasm 是空模块，激活会失败并回滚。",
        "readme": (
            "# 示例 · Hello\n\n"
            "这是**内置目录**里的链路验证条目。归档（zip）编进了程序二进制，"
            "所以「点安装」不需要联网、也不需要你先把文件拷进商店目录。\n\n"
            "它验证的是：内置/远端归档 → sha256 校验 → 解包 → 权限对账 → 起宿主做 INIT 握手。\n\n"
            "## 它会失败（这是设计）\n\n"
            "包里的 `plugin.wasm` 是 8 字节空模块，没有导出 "
            "`memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`，"
            "宿主握手必然失败，安装事务回滚 —— 界面会显示明确的失败原因。\n\n"
            "想看「装上并激活成功」的那一个，用同目录里的 `example-echo-live`。\n\n"
            "- 包内文件：`pack.json`、`wasm.json`、`plugin.wasm`\n"
            "- 能力声明：无（`requires: []`）；签名：无（界面标「未验证」）"
        ),
    },
    {
        "id": "example-echo",
        "name": "示例 · Echo",
        "version": "0.2.1",
        "zip": "example-echo-0.2.1.zip",
        "permissions": ["clock.v1"],
        "summary": "链路验证条目：比 Hello 多声明一项宿主能力（clock.v1），用来验证「目录权限必须覆盖包内能力」；同样是空模块，激活失败回滚。",
        "readme": (
            "# 示例 · Echo\n\n"
            "第二个链路验证条目：`wasm.json` 声明了 `clock.v1`，因此目录条目的 "
            "`permissions` 必须包含它 —— 商店只允许「目录多报」，不允许「包内有能力但目录没写」。"
            "少报会在解包之后、落盘之前被拒绝。\n\n"
            "归档同样内置在程序里；和 Hello 一样**不是功能插件**：`plugin.wasm` 是空模块，"
            "激活阶段的 INIT 握手会失败，安装事务回滚。\n\n"
            "- 能力声明：`clock.v1`（`origins: []`，不联网）；签名：无"
        ),
    },
    {
        "id": "example-echo-live",
        "name": "示例 · Echo Live（真模块）",
        "version": "0.1.0",
        "zip": "example-echo-live-0.1.0.zip",
        "permissions": [],
        "summary": "真 Wasm 模块示例：归档内置，装完能通过宿主 INIT 握手并激活（不回滚）。只实现 init 与 ping。",
        "readme": (
            "# 示例 · Echo Live（真模块）\n\n"
            "这个包里的 `plugin.wasm` **不是空模块**：它是五百来字节的合法 wasm32 模块，"
            "导出 `memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`，"
            "能被宿主实例化并完成 INIT 握手 —— 也就是**装完真的激活**。\n\n"
            "## 它做什么\n\n"
            "- `init`：回一个 provider（`echo-live`，`capabilities.chat = false`）；\n"
            "- `ping`：回 `null`；\n"
            "- 其他方法：回一条明确的协议错误，不假装成功。\n\n"
            "不联网、不读账号、不 import 任何宿主函数（`requires: []`、`origins: []`）。\n\n"
            "## 为什么归档也内置\n\n"
            "目标网络里 `raw.githubusercontent.com` 被 RST，CDN 对 `packs/*.zip` 会 301 "
            "跳回 raw —— 远端归档常常下不下来。字节编进程序后，"
            "**iPhone 上不联网到 GitHub 也能装上**；取到的内置字节仍然要过目录 sha256。\n\n"
            "字节由 `platform/plugin-store/build-wasm-plugin.py` 生成（`--check` 可复验）。"
        ),
    },
]


def digest(path: str) -> str:
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def main() -> int:
    check = "--check" in sys.argv
    plugins = []
    for entry in ENTRIES:
        path = os.path.join(PACKS, entry["zip"])
        if not os.path.exists(path):
            print(f"缺少 {path}")
            return 1
        plugins.append({
            "id": entry["id"],
            "name": entry["name"],
            "version": entry["version"],
            "summary": entry["summary"],
            "readme": entry["readme"],
            "archive": f"packs/{entry['zip']}",
            "sha256": digest(path),
            "permissions": entry["permissions"],
        })
    text = json.dumps({"plugins": plugins}, indent=2, ensure_ascii=False) + "\n"

    if check:
        current = open(TARGET, encoding="utf-8").read() if os.path.exists(TARGET) else ""
        if current != text:
            print("DRIFT 内置目录与 packs/ 不一致（需要重建）")
            return 1
        print("OK    内置目录一致")
        return 0

    os.makedirs(os.path.dirname(TARGET), exist_ok=True)
    with open(TARGET, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    print(f"write {os.path.relpath(TARGET, ROOT)}  {len(plugins)} 条")
    return 0


if __name__ == "__main__":
    sys.exit(main())
