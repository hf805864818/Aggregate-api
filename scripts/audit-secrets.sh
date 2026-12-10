#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# S-33：敏感字面量只读审计（供 CI 后续接入）。
#
# 扫描 desktop-tauri/src-tauri/server/src/**/*.rs，跳过测试/示例/基准代码
# （*_tests.rs、tests.rs、test_support.rs、*/tests/* 以及文件内
# `#[cfg(test)] mod ...` 块）。脚本不改仓库，只在临时目录里做一份去掉测试
# 代码的镜像再扫描。
#
# 命中默认 exit 1（严格模式）；--warn-only 只报告、恒 exit 0。输出只有
# file:line 与规则名，**不回显**命中内容 —— CI 日志本身也是泄露面。
# 需要本地排查时设 A2A_SECRETS_SHOW=1，额外打印脱敏片段。
#
# 用法：
#   scripts/audit-secrets.sh
#   scripts/audit-secrets.sh --warn-only
#   A2A_SECRETS_TARGET=/path/to/src scripts/audit-secrets.sh

set -u

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
target=${A2A_SECRETS_TARGET:-"$repo_root/desktop-tauri/src-tauri/server/src"}
show=${A2A_SECRETS_SHOW:-0}
warn_only=0
for arg in "$@"; do
  case "$arg" in
    --warn-only) warn_only=1 ;;
    --help|-h)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      printf '[audit-secrets] 未知参数: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

if [ ! -d "$target" ]; then
  printf '[audit-secrets] 扫描目录不存在: %s\n' "$target" >&2
  exit 2
fi

work=$(mktemp -d) || exit 2
trap 'rm -rf "$work"' EXIT

# 生成“去测试代码”的镜像：行号保持不变，测试模块整段置空。
find "$target" -type f -name '*.rs' \
    ! -path '*/tests/*' ! -path '*/examples/*' ! -path '*/benches/*' \
    ! -path '*_tests/*' ! -name '*_tests.rs' ! -name 'tests.rs' \
    ! -name 'test_support.rs' -print0 2>/dev/null |
while IFS= read -r -d '' file; do
  rel=${file#"$target"/}
  mkdir -p "$work/$(dirname -- "$rel")"
  awk '
    /^[[:space:]]*#\[cfg\([^]]*test/ { pending = 1; print ""; next }
    pending && /^[[:space:]]*(pub[[:space:]]+)?mod[[:space:]]+[A-Za-z0-9_]+[[:space:]]*\{/ {
      pending = 0; inside = 1
      depth = gsub(/\{/, "{") - gsub(/\}/, "}")
      print ""; next
    }
    # `#[cfg(test)]` 也可能标在单个 fn/static 上：只吞掉属性行，别把后面的
    # 生产代码一起吞了（宁可多扫，不可漏扫）。
    pending { pending = 0; print; next }
    inside {
      depth += gsub(/\{/, "{") - gsub(/\}/, "}")
      if (depth <= 0) inside = 0
      print ""; next
    }
    { print }
  ' "$file" > "$work/$rel"
done

found=0

# 脱敏命中文本：保留前 4 后 4，其余 *（与 server/src/server/logging.rs 同口径）。
mask() {
  printf '%s' "$1" | awk '{
    n = length($0);
    if (n <= 8) { out = ""; for (i = 0; i < n; i++) out = out "*"; print out; next }
    head = substr($0, 1, 4); tail = substr($0, n - 3, 4);
    out = head; for (i = 0; i < n - 8; i++) out = out "*"; print out tail;
  }'
}

scan() {
  label=$1
  pattern=$2
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    file=${hit%%:*}
    rest=${hit#*:}
    line=${rest%%:*}
    text=${rest#*:}
    # 明确的占位值不算泄露（保留极短白名单，避免把真密钥放过去）。
    case "$text" in
      *'"placeholder"'*|*'"PLACEHOLDER"'*|*'"changeme"'*|*'"your-'*|*'<key>'*|*'${'*)
        continue
        ;;
      *'A2A-SECRETS-ALLOW'*)
        continue
        ;;
    esac
    rel=${file#"$work"/}
    printf '[audit-secrets] FINDING %s:%s %s\n' \
      "desktop-tauri/src-tauri/server/src/$rel" "$line" "$label"
    if [ "$show" = "1" ]; then
      printf '[audit-secrets]         %s\n' "$(mask "$text")"
    fi
    found=$((found + 1))
  done < <(grep -rnIE -- "$pattern" "$work" 2>/dev/null || true)
}

# 1) 赋值型：api_key = "..." / token: "..." 等。
scan 'assignment-literal' \
  '(api[_-]?key|apikey|secret|token|password|passwd)[[:space:]]*[:=][[:space:]]*"[^"<${][^"]{7,}"'

# 2) Bearer 令牌（排除 "Bearer <key>" 占位）。
scan 'bearer-token' \
  'Bearer[[:space:]]+[A-Za-z0-9._~+/=-]{12,}'

# 3) 常见平台前缀。
scan 'openai-sk'      '(^|[^[:alnum:]_])sk-[A-Za-z0-9_-]{16,}'
scan 'github-pat'     '(^|[^[:alnum:]_])(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})'
scan 'aws-access-key' '(^|[^[:alnum:]_])AKIA[0-9A-Z]{16}([^[:alnum:]_]|$)'
scan 'google-api-key' '(^|[^[:alnum:]_])AIza[0-9A-Za-z_-]{35}'
scan 'slack-token'    '(^|[^[:alnum:]_])xox[baprs]-[A-Za-z0-9-]{10,}'

printf '[audit-secrets] scanned: %s\n' "$target"
printf '[audit-secrets] findings: %s\n' "$found"
if [ "$found" -gt 0 ]; then
  printf '[audit-secrets] result: FOUND %s\n' "$found"
  [ "$warn_only" = "1" ] && exit 0
  exit 1
fi
printf '[audit-secrets] result: CLEAN\n'
exit 0