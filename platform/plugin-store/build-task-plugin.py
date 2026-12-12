#!/usr/bin/env python3
"""把 `plugins/<id>/` 打成一个定时任务插件包（`target: task-script`）。

用法：
    python platform/plugin-store/build-task-plugin.py --id key-expiry-watch
    python platform/plugin-store/build-task-plugin.py --id key-expiry-watch --check
    python platform/plugin-store/build-task-plugin.py --all

产物：`platform/plugin-store/packs/<id>-<version>.zip`，zip 根目录下是
`script.js` / `pack.json` / `README.md` / `icon.svg`（宿主按**文件名**找
`script.js` 或 `plugin.js`，见 `core/task_plugins/store_remote.rs`
的 `import_zip_bytes_with_meta`）。

为什么是 python 而不是 node：本目录已经有 `build-example-packs.mjs`（node），
但那条路只服务 wasm 提供商包。任务插件包只需要标准库，python 在任何开发机与
CI 上都现成，且能确定性地生成同样的字节（固定时间戳 + 固定顺序），这样
`index.json` 里登记的 `sha256` 才能跨机器复现。

`--check` 不写盘，只比对 `packs/` 里已有包的 sha256 与当前源码是否一致。
"""

import argparse
import hashlib
import json
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGINS_DIR = os.path.join(HERE, "plugins")
PACKS_DIR = os.path.join(HERE, "packs")

# zip 内固定的成员顺序：先清单，再脚本，其余按名字。顺序固定 = 字节可复现。
MEMBER_ORDER = ["pack.json", "script.js", "README.md", "icon.svg"]
HEADER_MARKER = "@agent2api-task-plugin"
# 1980-01-01 00:00:00，zip 时间戳的下界；固定它，避免同一份源码打出不同的包。
FIXED_DATE = (1980, 1, 1, 0, 0, 0)


def read_text(path):
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def header_meta(script_text):
    """从 `/* @agent2api-task-plugin ... */` 头部块里取元数据。"""
    start = script_text.find("/*")
    if start < 0:
        raise SystemExit("script.js 缺少头部声明块（应以 /* %s 开头）" % HEADER_MARKER)
    after = script_text[start + 2 :]
    end = after.find("*/")
    if end < 0:
        raise SystemExit("script.js 的头部声明块没有闭合（缺少 */）")
    block = after[:end].strip()
    if not block.startswith(HEADER_MARKER):
        raise SystemExit("头部声明块必须以 %s 开头" % HEADER_MARKER)
    try:
        return json.loads(block[len(HEADER_MARKER) :].strip())
    except json.JSONDecodeError as error:
        raise SystemExit("头部声明 JSON 有误：%s" % error)


def collect(plugin_id):
    root = os.path.join(PLUGINS_DIR, plugin_id)
    if not os.path.isdir(root):
        raise SystemExit("没有这个插件目录：%s" % root)
    script_path = os.path.join(root, "script.js")
    manifest_path = os.path.join(root, "pack.json")
    if not os.path.isfile(script_path):
        raise SystemExit("缺少 script.js：%s" % script_path)
    if not os.path.isfile(manifest_path):
        raise SystemExit("缺少 pack.json：%s" % manifest_path)

    script_text = read_text(script_path)
    meta = header_meta(script_text)
    manifest = json.loads(read_text(manifest_path))

    # 包清单与脚本声明必须是同一份事实：宿主在解包时也这么比（id 与 version 不一致直接拒装）。
    for key in ("id", "version"):
        script_value = str(meta.get(key, "")).strip()
        manifest_value = str(manifest.get(key, "")).strip()
        if script_value != manifest_value:
            raise SystemExit(
                "pack.json 的 %s（%s）与 script.js 头部声明（%s）不一致"
                % (key, manifest_value or "空", script_value or "空")
            )
    if manifest.get("target") != "task-script":
        raise SystemExit("pack.json 的 target 必须是 task-script，当前是：%r" % manifest.get("target"))
    if manifest.get("category") != "scheduled_task":
        raise SystemExit(
            "pack.json 的 category 必须是 scheduled_task，当前是：%r" % manifest.get("category")
        )

    members = []
    for name in MEMBER_ORDER:
        path = os.path.join(root, name)
        if os.path.isfile(path):
            members.append((name, path))
    declared = set(manifest.get("files") or [])
    missing = declared.difference(name for name, _ in members)
    if missing:
        raise SystemExit("pack.json 声明了但目录里没有：%s" % ", ".join(sorted(missing)))

    return {
        "id": str(meta["id"]).strip(),
        "version": str(meta["version"]).strip(),
        "name": meta.get("name", ""),
        "script_text": script_text,
        "manifest": manifest,
        "members": members,
    }


def build_bytes(bundle):
    buffer = []
    import io

    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in bundle["members"]:
            info = zipfile.ZipInfo(name, date_time=FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(path, "rb") as handle:
                archive.writestr(info, handle.read())
    data = stream.getvalue()
    buffer.append(data)
    return data


def pack_path(bundle):
    return os.path.join(PACKS_DIR, "%s-%s.zip" % (bundle["id"], bundle["version"]))


def main(argv=None):
    parser = argparse.ArgumentParser(description="打包定时任务插件（target: task-script）")
    parser.add_argument("--id", help="要打包的插件目录名（plugins/<id>）")
    parser.add_argument("--all", action="store_true", help="打包 plugins/ 下的全部插件")
    parser.add_argument("--check", action="store_true", help="只校验已打好的包，不写盘")
    args = parser.parse_args(argv)

    if not args.id and not args.all:
        parser.error("要么给 --id，要么给 --all")

    ids = []
    if args.all:
        ids = sorted(
            name
            for name in os.listdir(PLUGINS_DIR)
            if os.path.isdir(os.path.join(PLUGINS_DIR, name)) and not name.startswith(".")
        )
    else:
        ids = [args.id]

    if not args.check:
        os.makedirs(PACKS_DIR, exist_ok=True)

    failures = 0
    for plugin_id in ids:
        bundle = collect(plugin_id)
        data = build_bytes(bundle)
        digest = hashlib.sha256(data).hexdigest()
        target = pack_path(bundle)

        if args.check:
            if not os.path.isfile(target):
                print("MISSING %s" % target)
                failures += 1
                continue
            with open(target, "rb") as handle:
                existing = handle.read()
            existing_digest = hashlib.sha256(existing).hexdigest()
            status = "OK" if existing_digest == digest else "STALE"
            if status != "OK":
                failures += 1
            print("%-8s %s  sha256=%s  bytes=%d" % (status, os.path.basename(target), digest, len(data)))
            continue

        with open(target, "wb") as handle:
            handle.write(data)
        print("wrote %s" % target)
        print("  name    : %s" % bundle["name"])
        print("  version : %s" % bundle["version"])
        print("  members : %s" % ", ".join(name for name, _ in bundle["members"]))
        print("  bytes   : %d" % len(data))
        print("  sha256  : %s" % digest)

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
