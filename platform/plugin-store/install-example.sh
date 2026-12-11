#!/usr/bin/env bash
# 把示例插件目录装进本机插件商店，让「插件目录是空的」变成能点安装的演示数据。
#
# 落点与网关里 `plugin_host::store::store_dir()` 的判据逐条对齐：
#   1. $AGENT2API_PLUGIN_STORE_DIR            —— 直接指定商店目录
#   2. ${AGENT2API_PROXY_HOME}/plugin-store   —— 配置目录下的 plugin-store
#   3. ${WORKBUDDY_PROXY_HOME}/plugin-store   —— 配置目录旧名（兼容读）
#   4. ${HOME}/.agent2api/plugin-store        —— 默认配置目录
#
# 幂等性：重复执行不会产生嵌套目录、不会重复追加条目，也不会改动内容一致的文件。
# 若目标位置已有一份**内容不同**的 index.json（通常是你自己的真目录），脚本默认
# 拒绝覆盖，避免把用户的目录换成示例；确实要换就加 --force，旧文件会备份成
# index.json.bak。
#
# 用法：
#   bash platform/plugin-store/install-example.sh            # 安装 / 确认已是最新
#   bash platform/plugin-store/install-example.sh --force     # 覆盖已有目录（先备份）
#   bash platform/plugin-store/install-example.sh --dry-run   # 只说会做什么
#   bash platform/plugin-store/install-example.sh --uninstall # 只删本脚本装进去的文件
#
# 卸载只动本脚本负责的两样东西：index.json 与 packs/ 下的示例 zip，不碰
# archives/、plugins/、agent2api.db 或别的条目。

set -euo pipefail

FORCE=0
DRY_RUN=0
UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help)
      sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数：$arg（试 --help）" >&2
      exit 2
      ;;
  esac
done

# 脚本所在目录：兼容「从仓库任意位置调用」，也兼容路径里有空格。
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source_dir="$here/example"
source_index="$source_dir/index.json"
source_packs="$source_dir/packs"

[ -f "$source_index" ] || { echo "找不到示例目录索引：$source_index" >&2; exit 1; }
[ -d "$source_packs" ] || { echo "找不到示例包目录：$source_packs" >&2; exit 1; }

# 与 store.rs 的优先级完全一致：先看插件商店专用变量，再看配置目录。
if [ -n "${AGENT2API_PLUGIN_STORE_DIR:-}" ]; then
  store_dir="$AGENT2API_PLUGIN_STORE_DIR"
elif [ -n "${AGENT2API_PROXY_HOME:-}" ]; then
  store_dir="$AGENT2API_PROXY_HOME/plugin-store"
elif [ -n "${WORKBUDDY_PROXY_HOME:-}" ]; then
  store_dir="$WORKBUDDY_PROXY_HOME/plugin-store"
else
  store_dir="$HOME/.agent2api/plugin-store"
fi

echo "示例来源：$source_dir"
echo "安装目标：$store_dir"

# 列出声明的归档（相对路径），确保复制时不漏文件。
mapfile -t archives < <(grep -o '"archive"[[:space:]]*:[[:space:]]*"[^"]*"' "$source_index" \
  | sed 's/.*"\([^"]*\)"$/\1/')
if [ "${#archives[@]}" -eq 0 ]; then
  echo "index.json 里没有 archive 字段，示例目录可能已损坏" >&2
  exit 1
fi

if [ "$UNINSTALL" -eq 1 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] 会删除 $store_dir/index.json 与 packs/ 下 ${#archives[@]} 个示例包"
    exit 0
  fi
  removed=0
  for archive in "${archives[@]}"; do
    target="$store_dir/$archive"
    if [ -f "$target" ]; then rm -f "$target"; removed=$((removed + 1)); fi
  done
  # packs/ 变空就一并删掉，喜欢的目录层级不留残余
  if [ -d "$store_dir/packs" ] && [ -z "$(ls -A "$store_dir/packs" 2>/dev/null)" ]; then
    rmdir "$store_dir/packs"
  fi
  if [ -f "$store_dir/index.json" ] && cmp -s "$source_index" "$store_dir/index.json"; then
    rm -f "$store_dir/index.json"
    removed=$((removed + 1))
  fi
  echo "已删除 $removed 个示例文件（plugins/、archives/ 与数据库未改动）"
  echo "重启网关后生效。"
  exit 0
fi

# ── 已有目录的处理 ────────────────────────────────────────────
if [ -f "$store_dir/index.json" ] && ! cmp -s "$source_index" "$store_dir/index.json"; then
  if [ "$FORCE" -ne 1 ]; then
    cat >&2 <<EOF
目标位置已有一份**内容不同**的 index.json：
  $store_dir/index.json

这多半是你自己的插件目录。脚本不会覆盖它 —— 示例条目会顶掉你的真实条目。
想保留现有条目，就手工把 example/index.json 里的 plugins 项合并进去（字段说明见 README）。

确认要用示例替换，重新执行：
  bash $0 --force
EOF
    exit 3
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] 会把现有 index.json 备份为 index.json.bak 再写入示例索引"
  else
    cp -p "$store_dir/index.json" "$store_dir/index.json.bak"
    echo "已备份现有索引：$store_dir/index.json.bak"
  fi
fi

# ── 复制 ──────────────────────────────────────────────────────
created=0
for archive in "${archives[@]}"; do
  src="$source_dir/$archive"
  dst="$store_dir/$archive"
  if [ ! -f "$src" ]; then
    echo "示例索引引用了不存在的归档：$archive（先跑 build-example-packs.mjs）" >&2
    exit 1
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] 复制 $archive"
    continue
  fi
  mkdir -p "$(dirname -- "$dst")"
  if ! cmp -s "$src" "$dst"; then
    cp -p "$src" "$dst"
    created=$((created + 1))
  fi
done

if [ "$DRY_RUN" -eq 1 ]; then
  if [ -f "$store_dir/index.json" ] && cmp -s "$source_index" "$store_dir/index.json"; then
    echo "[dry-run] index.json 已与示例一致，不会改动"
  else
    echo "[dry-run] 写入 index.json（${#archives[@]} 条示例条目）"
  fi
  exit 0
fi

mkdir -p "$store_dir"
if cmp -s "$source_index" "$store_dir/index.json" 2>/dev/null; then
  index_state="index.json 已是示例内容，未改动"
else
  cp -p "$source_index" "$store_dir/index.json"
  index_state="index.json 已写入（${#archives[@]} 条示例条目）"
  created=$((created + 1))
fi

echo "复制了 $created 个新文件；$index_state"

# 有 node 就顺手校验一遍（校验的是**目标目录**，不是仓库里的源）。
if command -v node >/dev/null 2>&1 && [ -f "$here/validate.mjs" ]; then
  echo
  if node "$here/validate.mjs" "$store_dir"; then
    :
  else
    echo "校验未通过 —— 上面的错误要修掉，否则网关会跳过这些条目。" >&2
    exit 1
  fi
else
  echo "（未找到 node，跳过 validate.mjs 自检）"
fi

echo
echo "重启网关后可见：管理面板 →「插件」→ 商店页会出现 $(grep -c '"archive"' "$store_dir/index.json") 条示例条目。"
# 目录是每次请求重读的，刷新页面通常就够；重启只是最省心的验证方式。这一点写清楚，
# 免得有人以为「没重启」是目录空的原因，白排查一轮。
echo "示例包未签名，装完会标黄；它只用于演示目录/安装链路，不提供真实能力。"