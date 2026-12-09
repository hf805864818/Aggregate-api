#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# 四道静态安全闸。
# 规则：文件里带 `A2A-ACCEPTED-RISK` 标记 → 该条降级为 "ACCEPTED"（不算失败）。
# 严格模式：A2A_GATES_STRICT=1 时，未标记的命中即失败。
set -u

# A2A-PLATFORM：默认就是严格模式。想只看报告必须显式 A2A_GATES_STRICT=0 ——
# 反过来（默认 0）会让任何忘记带 env 的调用方恒绿，等于没有闸。
strict="${A2A_GATES_STRICT:-1}"
fail=0
accepted=0
tmp="$(mktemp)" || exit 1
trap 'rm -f "$tmp"' EXIT

note() { printf '%s\n' "$*"; }
fail_hit() { note "GATE FAIL: $1"; shift; printf '%s\n' "$@" | sed 's/^/    /'; fail=1; }
accept_hit() { note "GATE ACCEPTED: $1（有 A2A-ACCEPTED-RISK 标记）"; accepted=1; }
ok() { note "GATE OK: $1"; }

# 1) iOS ATS 任意加载（plist 跨行，必须用解析器，不能用行式 grep）
ats_out=$(python3 - <<'PY'
import os, plistlib
bad, acc = [], []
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
        a = data.get('NSAppTransportSecurity') if isinstance(data, dict) else None
        if not isinstance(a, dict):
            continue
        if a.get('NSAllowsArbitraryLoads') or a.get('NSAllowsArbitraryLoadsInWebContent'):
            try:
                raw = open(p, encoding='utf-8', errors='replace').read()
            except Exception:
                raw = ''
            (acc if 'A2A-ACCEPTED-RISK' in raw else bad).append(p)
print('BAD ' + ' '.join(bad))
print('ACC ' + ' '.join(acc))
PY
)
ats_bad=$(printf '%s\n' "$ats_out" | sed -n 's/^BAD //p')
ats_acc=$(printf '%s\n' "$ats_out" | sed -n 's/^ACC //p')
has() { [ -n "$(printf '%s' "$1" | tr -d '[:space:]')" ]; }
if has "$ats_bad"; then fail_hit "iOS ATS 任意加载" $ats_bad;
elif has "$ats_acc"; then accept_hit "iOS ATS 任意加载（$ats_acc）";
else ok "iOS ATS 任意加载"; fi

# 2) Android 明文
if grep -RIn --include='*.xml' 'usesCleartextTraffic="true"' . >"$tmp" 2>/dev/null; then
  files=$(cut -d: -f1 "$tmp" | sort -u)
  if [ -n "$files" ] && grep -q 'A2A-ACCEPTED-RISK' $files 2>/dev/null; then
    accept_hit "Android 明文全局"
  else
    fail_hit "Android 明文全局" "$(cat "$tmp")"
  fi
else
  ok "Android 明文全局"
fi

# 3) 调试 entitlement（历史漏了 *.entitlements）
if grep -RIn --include='*.entitlements' --include='*.plist' -A1 'get-task-allow' . 2>/dev/null | grep -q '<true/>'; then
  ents=$(grep -RIl --include='*.entitlements' --include='*.plist' 'get-task-allow' . 2>/dev/null)
  if [ -n "$ents" ] && grep -q 'A2A-ACCEPTED-RISK' $ents 2>/dev/null; then
    accept_hit "调试 entitlement"
  else
    fail_hit "调试 entitlement（发布包必须 get-task-allow=false）"
  fi
else
  ok "调试 entitlement"
fi

# 4) 未签名插件开关
if grep -RIn --include='*.plist' --include='*.sh' --include='*.yml' --include='*.yaml' \
     -E 'AGENT2API_ALLOW_UNSIGNED[A-Z_]*["<]*[= ]*"?1' . >"$tmp" 2>/dev/null; then
  files=$(cut -d: -f1 "$tmp" | sort -u)
  if [ -n "$files" ] && grep -q 'A2A-ACCEPTED-RISK' $files 2>/dev/null; then
    accept_hit "未签名插件开关"
  else
    fail_hit "未签名插件开关" "$(cat "$tmp")"
  fi
else
  ok "未签名插件开关"
fi

# 5) 移动端配置文件必须可解析
# 历史事故：把 ACCEPTED-RISK 注释插进 <application> 属性位，Android 打包直接失败，
# 而行式 grep 完全看不见 —— 所以这里做真正的解析。
parse_bad=$(python3 - <<'PY'
import os
import plistlib
import xml.etree.ElementTree as ET

bad = []
PRUNE = {'build', 'node_modules', '.gradle', '.cxx', 'intermediates', 'generated'}
for root, dirs, files in os.walk('desktop-tauri/mobile'):
    # 剪掉构建中间产物：Gradle 会把 merged_manifest 写成二进制 AXML，
    # 半截的 values.xml 也常见 —— 不剪枝的话跑过一次 gradle 的工作区必然假红。
    dirs[:] = [d for d in dirs if d not in PRUNE and not d.startswith('.git')]
    if '/.git' in root:
        continue
    for name in files:
        p = os.path.join(root, name)
        if name.endswith('.xml'):
            try:
                ET.parse(p)
            except Exception as exc:
                bad.append('%s(%s)' % (p, exc))
        elif name.endswith('.plist'):
            try:
                with open(p, 'rb') as fh:
                    plistlib.load(fh)
            except Exception as exc:
                bad.append('%s(%s)' % (p, exc))
print(' '.join(bad))
PY
)
if [ -n "$parse_bad" ]; then
  fail_hit "移动端配置解析失败" $parse_bad
else
  ok "移动端 XML/plist 解析"
fi

if [ "$fail" -ne 0 ]; then
  if [ "$strict" = "1" ]; then
    note "security gates: FAILED (strict)"
    exit 1
  fi
  note "security gates: 有未标记的命中，非严格模式（A2A_GATES_STRICT=0）不阻塞"
fi
exit 0
