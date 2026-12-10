#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# S-33：敏感字面量只读审计（CI 由 compile-check.yml 的 gates 作业调用）。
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
# ── 豁免标记要带工单号（S6-05）──────────────────────────────
# 只有 `A2A-SECRETS-ALLOW(TICKET-123)` 这种带工单号的形态才算豁免。
# 裸标记 `A2A-SECRETS-ALLOW` 不豁免，照常报 finding 并在规则名后标
# `allow-marker-without-ticket` —— 否则「随手加一行标记」就是一条永久
# 静默通道，而审计的全部价值在于每条豁免都能追到一次具体评估。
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
      sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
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
    # `#[cfg(test)]` 与 `mod tests {` 之间允许夹**连续的属性行**
    # （`#[allow(unused)]` / `#[cfg(feature = "…")]` 都是常见写法）。
    # 夹属性时不能清掉 pending：清了之后 mod 那一行会被当成生产代码原样输出，
    # 整个测试模块就不再被置空，测试夹具里的假密钥随即变成误报。
    pending && /^[[:space:]]*#\[.*\][[:space:]]*$/ { print ""; next }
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

# 脱敏命中文本：短值整段打码，长值只留后 4 位
# （与 server/src/server/logging.rs 的 `redact` 同口径）。
mask() {
  printf '%s' "$1" | awk '{
    n = length($0);
    if (n < 16) { out = ""; for (i = 0; i < n; i++) out = out "*"; print out; next }
    out = ""; for (i = 0; i < n - 4; i++) out = out "*"; print out substr($0, n - 3, 4);
  }'
}

# 豁免标记的合法形态：必须带工单号。裸标记见下面的注释。
# 工单号允许 `TICKET-123` 与仓库自己的 `S6-05` / `S-33` 两种写法
# （字母后可以跟数字再跟 `-数字`，否则本仓库的评审编号一个都用不了）。
allow_pattern='A2A-SECRETS-ALLOW\([A-Za-z][A-Za-z0-9]*-[0-9]+\)'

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
    esac
    # 带工单号的标记 = 已评估过的豁免。
    if printf '%s' "$text" | grep -qE "$allow_pattern"; then
      continue
    fi
    # 裸标记不豁免：照常计数，规则名后加标记，好让人一眼看出「这条是因为
    # 标记没写工单号才报的」，而不是以为规则误报。
    note=''
    case "$text" in
      *'A2A-SECRETS-ALLOW'*) note=' (allow-marker-without-ticket)' ;;
    esac
    rel=${file#"$work"/}
    printf '[audit-secrets] FINDING %s:%s %s\n' \
      "desktop-tauri/src-tauri/server/src/$rel" "$line" "$label$note"
    if [ "$show" = "1" ]; then
      printf '[audit-secrets]         %s\n' "$(mask "$text")"
    fi
    found=$((found + 1))
    # 大小写不敏感（S6-06）：`BEARER` / `SK-…` / `Api_Key` 与全小写同样算命中。
    # 规则本身仍写成小写形态，可读性不受影响。
  done < <(grep -rniE -- "$pattern" "$work" 2>/dev/null || true)
}

# 1) 赋值型（Rust）：api_key = "..." / token: "..." 等。
#    注意它**不**覆盖 JSON：`"api_key": "..."` 里 key 名后面先有一个引号，
#    这里的模式要求名字紧跟 `:` 或 `=`，所以漏掉——那正是规则 2 存在的理由。
scan 'assignment-literal' \
  '(api[_-]?key|apikey|secret|token|password|passwd)[[:space:]]*[:=][[:space:]]*"[^"<${][^"]{7,}"'

# 2) JSON 键值形态：{"api_key":"..."} / {"access_token": "..."}（S6-06）。
#    覆盖压缩、带空格、单引号包裹的 JSON，以及任意前缀版本。
#
#    值必须「像凭据」：**含数字，或长度 ≥20**。真密钥两条至少满足一条
#    （`sk-…` / hex / base64 都含数字；`ghp_` + 36 位靠长度），而纯字母的短
#    标识符两条都不满足 —— `"key": "accountSource"`、`"key": "configDir"`、
#    `"secrets": "account_store_only"` 这类 UI / 能力描述全在 `*_subscription`
#    与 `plugin_host` 的 schema 里，它们是**字段名**不是凭据。不收这道闸，
#    gates 每跑必红，红久了就没人看，规则等于没有。
scan 'json-key-literal' \
  '"[a-z_]*(key|token|secret|password)[a-z_]*"[[:space:]]*:[[:space:]]*"[^"<${]([^"]*[0-9][^"]*|[^"]{19,})"'

# 3) Bearer 令牌（排除 "Bearer <key>" 占位；-i 让 BEARER / bearer 同样命中）。
scan 'bearer-token' \
  'Bearer[[:space:]]+[A-Za-z0-9._~+/=-]{12,}'

# 4) 常见平台前缀。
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