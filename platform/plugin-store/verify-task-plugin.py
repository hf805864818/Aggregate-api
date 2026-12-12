#!/usr/bin/env python3
"""交叉核对定时任务插件包（`target: task-script`）。

查的是「装上能不能真的跑起来」这条链上最容易错、又最不容易在开发机上发现的三处：

1. **zip 结构**：`script.js`（或 `plugin.js`）必须在 zip 根目录 —— 宿主按**文件名**
   找它（`core/task_plugins/store_remote.rs` 的 `import_zip_bytes_with_meta`），
   放在子目录里会被判成「ZIP 包内缺少 script.js」。
2. **清单与脚本头部一致**：`pack.json` 的 `id` / `version` 与脚本头部声明必须逐字相同，
   否则解包阶段直接拒装。
3. **两份目录登记的 sha256 与实际字节一致**：`index.json`（根级远端目录）与
   `server/assets/plugin-store/index.json`（内置目录）都要对得上，且内置那一份的
   `archive` 文件必须与 `platform/plugin-store/packs/` 里的逐字节相同 ——
   `bundled.rs` 编进二进制的是后者，两边一旦漂移，离线安装就会在摘要校验处失败。

用法：
    python platform/plugin-store/verify-task-plugin.py
    python platform/plugin-store/verify-task-plugin.py key-expiry-watch
"""

import hashlib
import json
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PLUGINS = os.path.join(HERE, "plugins")
PACKS = os.path.join(HERE, "packs")
INDEX_ROOT = os.path.join(HERE, "index.json")
ASSETS = os.path.join(ROOT, "desktop-tauri", "src-tauri", "server", "assets", "plugin-store")
INDEX_ASSET = os.path.join(ASSETS, "index.json")

HEADER_MARKER = "@agent2api-task-plugin"
MAX_PACK_BYTES = 2 * 1024 * 1024

_failures = 0


def check(label, cond, detail=""):
    global _failures
    if cond:
        print("  PASS  " + label)
    else:
        _failures += 1
        print("  FAIL  " + label + ("" if detail == "" else "  -> " + str(detail)))


def sha256(path):
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def header_meta(script_text):
    start = script_text.find("/*")
    if start < 0:
        return None
    after = script_text[start + 2 :]
    end = after.find("*/")
    if end < 0:
        return None
    block = after[:end].strip()
    if not block.startswith(HEADER_MARKER):
        return None
    try:
        return json.loads(block[len(HEADER_MARKER) :].strip())
    except json.JSONDecodeError:
        return None


def load_index(path):
    if not os.path.isfile(path):
        return None
    try:
        return json.load(open(path, encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def catalog_item(index, plugin_id):
    if not index:
        return None
    for item in index.get("plugins", []):
        if item.get("id") == plugin_id:
            return item
    return None


def verify_one(plugin_id):
    print("\n== " + plugin_id)
    root = os.path.join(PLUGINS, plugin_id)
    manifest_path = os.path.join(root, "pack.json")
    if not os.path.isfile(manifest_path):
        check("plugins/%s/pack.json 存在" % plugin_id, False, manifest_path)
        return
    manifest = json.load(open(manifest_path, encoding="utf-8"))
    version = str(manifest.get("version", "")).strip()
    zip_name = "%s-%s.zip" % (plugin_id, version)
    zip_platform = os.path.join(PACKS, zip_name)
    zip_asset = os.path.join(ASSETS, "packs", zip_name)

    check("target = task-script", manifest.get("target") == "task-script", manifest.get("target"))
    check("category = scheduled_task", manifest.get("category") == "scheduled_task", manifest.get("category"))
    check("entry = script.js 或 plugin.js", manifest.get("entry") in ("script.js", "plugin.js"), manifest.get("entry"))
    check("zip 已打出来（%s）" % zip_name, os.path.isfile(zip_platform), zip_platform)
    if not os.path.isfile(zip_platform):
        return

    data = open(zip_platform, "rb").read()
    check("zip < 2 MB（宿主上限）", len(data) < MAX_PACK_BYTES, len(data))
    with zipfile.ZipFile(zip_platform) as archive:
        names = archive.namelist()
        check("成员都在 zip 根目录", all("/" not in name for name in names), names)
        entry_name = manifest.get("entry") or "script.js"
        check("含 %s" % entry_name, entry_name in names, names)
        if entry_name not in names:
            return
        script = archive.read(entry_name).decode("utf-8")
        meta = header_meta(script)
        check("脚本头部带 %s 标记且可解析" % HEADER_MARKER, meta is not None)
        if meta:
            check("头部 id 与 pack.json 一致", meta.get("id") == manifest.get("id"), (meta.get("id"), manifest.get("id")))
            check(
                "头部 version 与 pack.json 一致",
                str(meta.get("version")) == version,
                (meta.get("version"), version),
            )
            domains = (meta.get("permissions") or {}).get("domains", [])
            print("        domains = %s（空数组 = 这个插件不联网）" % json.dumps(domains, ensure_ascii=False))
        check("脚本定义 onSchedule", "onSchedule" in script)

    digest = sha256(zip_platform)
    check("assets 里的 zip 与 platform 逐字节相同", os.path.isfile(zip_asset) and sha256(zip_asset) == digest, zip_asset)

    for label, index_path, expect_relative in (
        ("根级远端目录", INDEX_ROOT, False),
        ("内置目录", INDEX_ASSET, True),
    ):
        index = load_index(index_path)
        item = catalog_item(index, plugin_id)
        check(label + " 有这一条", item is not None, index_path)
        if not item:
            continue
        check(label + " version 与包一致", str(item.get("version")) == version, item.get("version"))
        check(label + " sha256 与实际 zip 一致", item.get("sha256") == digest, item.get("sha256"))
        archive_ref = str(item.get("archive", ""))
        if expect_relative:
            check(label + " archive 是 packs/ 相对路径", archive_ref == "packs/" + zip_name, archive_ref)
            check("归档文件名与 bundled.rs 的表键一致", os.path.basename(archive_ref) == zip_name, archive_ref)
        else:
            check(
                label + " archive 是 https 绝对地址",
                archive_ref.startswith("https://") and archive_ref.endswith(zip_name),
                archive_ref,
            )
        check(label + " 带 readme（详情页要显示）", len(str(item.get("readme", ""))) > 200, len(str(item.get("readme", ""))))


def main(argv):
    ids = argv[1:]
    if not ids:
        ids = sorted(
            name
            for name in os.listdir(PLUGINS)
            if os.path.isdir(os.path.join(PLUGINS, name)) and not name.startswith(".")
        )
    if not ids:
        print("plugins/ 下还没有任何插件")
        return 1
    for plugin_id in ids:
        verify_one(plugin_id)
    print("\n%s" % ("ALL PASS" if _failures == 0 else "%d FAILURES" % _failures))
    return 0 if _failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
