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
        "summary": "示例条目：链路验证用，归档内置在程序里（不联网也能装）；包里的 wasm 是空模块，激活会失败并回滚。",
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
        "summary": "示例条目：链路验证用，多声明一项宿主能力（clock.v1）验证「目录权限必须覆盖包内能力」；同样是空模块，激活失败回滚。",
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
        "summary": "示例条目：真 Wasm 模块，归档内置，装完能通过宿主 INIT 握手并激活（不回滚）。只实现 init 与 ping。",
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
    {
        "id": "key-expiry-watch",
        "name": "凭据到期巡检",
        "version": "1.0.0",
        "zip": "key-expiry-watch-1.0.0.zip",
        "permissions": ["发送系统通知"],
        "summary": "能真干活的定时任务插件：登记 API Key / 令牌的到期日，按 cron 巡检，临期发系统通知并给出到期表。不联网、不需要上游账号。",
        "readme": (
            "# 凭据到期巡检\n\n"
            "这是**第一个真正能干活的插件**（前三个 `example-*` 只验证安装链路）。"
            "它是 `target: task-script` 的定时任务插件：装完之后在「定时任务」页新建任务，"
            "它会在内嵌 QuickJS 沙箱里按 cron 跑。\n\n"
            "## 它做什么\n\n"
            "- 按钮「登记 / 更新」：把一条凭据的名称、到期日、提前提醒天数写进任务存储；\n"
            "- 按钮「删除登记」：按名称删掉一条；\n"
            "- 定时 / 手动「运行」：汇总全部登记 → 算剩余天数 → 排成到期表 → 临期发系统通知，"
            "并把「登记条数 / 最近到期 / 剩余天数」写回任务卡片。\n\n"
            "## 为什么不联网\n\n"
            "`permissions.domains` 是空数组：任何 `ctx.http` 调用都会被宿主按白名单拒绝。"
            "巡检是纯日期计算 —— 跑不出结果只可能是日期写错了，不会悄悄联网。\n\n"
            "## 权限\n\n"
            "- `notify`：临期提醒靠系统通知。用户可以在任务页关掉；关掉后巡检照常跑，只是不发通知。\n"
            "- 任务存储按任务隔离、加密落库，单任务上限 256 KB；本插件只用两个键、最多 100 条登记。\n\n"
            "## 两个方便核对的细节\n\n"
            "- 「结算基准日」留空按今天算，填了按那一天算（补算历史 / 复现一次告警）；\n"
            "- 「密钥值」不落库，只取末 4 位做对账，明文既不进任务存储也不进日志。\n\n"
            "源码与打包脚本：`platform/plugin-store/plugins/key-expiry-watch/`、"
            "`platform/plugin-store/build-task-plugin.py`。"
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
