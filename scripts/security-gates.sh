#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# 四道静态安全闸。
# 默认报告模式（exit 0）；A2A_GATES_STRICT=1 时命中即失败。
# 跨行 plist 用 python 检查（行式 grep 会漏，历史上有假阴性）。
set -u

strict="${A2A_GATES_STRICT:-0}"
fail=0
tmp="$(mktemp)" || exit 1
trap 'rm -f "$tmp"' EXIT

note() { printf '%s\n' "$*"; }
hit() { note "GATE FAIL: $1"; shift; printf '%s\n' "$@" | sed 's/^/    /'; fail=1; }
ok() { note "GATE OK: $1"; }

# 1) iOS ATS：任意加载（plist 里 key 与 <true/> 常分两行）
if command -v python3 >/dev/null 2>&1; then
  ats=$(python3 - "$@" <<'PY'
import plistlib, sys, os
bad = []
for root, dirs, files in os.walk('.'):
    if '/.git' in root:
        continue
    for name in files:
        if not name.endswith('.plist'):
            continue
        p = os.path.join(root, name)
        try:
            with open(p, 'rb') as fh:
                data = plistlib.load(fh)
        except Exception:
            continue
        ats = data.get('NSAppTransportSecurity') or {}
        if isinstance(ats, dict) and (ats.get('NSAllowsArbitraryLoads') or ats.get('NSAllowsArbitraryLoadsInWebContent')):
            bad.append(p)
print('\n'.join(bad))
PY
)
  if [ -n "$ats" ]; then hit "iOS ATS 任意加载" $ats; else ok "iOS ATS 任意加载"; fi
else
  if grep -RIn --include='*.plist' -A1 'NSAllowsArbitraryLoads' . | grep -q '<true/>'; then
    hit "iOS ATS 任意加载（grep 近似）"
  else
    ok "iOS ATS 任意加载（grep 近似）"
  fi
fi

# 2) Android 明文
if grep -RIn --include='*.xml' 'usesCleartextTraffic="true"' . >"$tmp" 2>/dev/null; then
  hit "Android 明文全局" "$(cat "$tmp")"
else
  ok "Android 明文全局"
fi

# 3) 调试 entitlement（含 .entitlements，历史上漏了）
if grep -RIn --include='*.entitlements' --include='*.plist' -A1 'get-task-allow' . >"$tmp" 2>/dev/null && grep -q '<true/>' "$tmp"; then
  hit "调试 entitlement" "$(cat "$tmp")"
else
  ok "调试 entitlement"
fi

# 4) 未签名插件开关默认开
if grep -RIn --include='*.plist' --include='*.sh' --include='*.yml' --include='*.yaml'      -E 'AGENT2API_ALLOW_UNSIGNED[A-Z_]*["<]*[= ]*"?1' . >"$tmp" 2>/dev/null; then
  hit "未签名插件开关" "$(cat "$tmp")"
else
  ok "未签名插件开关"
fi

if [ "$fail" -ne 0 ] && [ "$strict" = "1" ]; then
  note "security gates: FAILED (strict)"
  exit 1
fi
[ "$fail" -ne 0 ] && note "security gates: 有命中，非严格模式（A2A_GATES_STRICT=0）不阻塞"
exit 0
