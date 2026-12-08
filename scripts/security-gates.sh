#!/bin/sh
# 四道静态安全闸。
# 默认只报告（exit 0），便于在修复上游遗留问题期间不阻塞 CI；
# 置 A2A_GATES_STRICT=1 时命中即失败（S1 安全整改完成后在 CI 里打开）。
set -u

strict="${A2A_GATES_STRICT:-0}"
fail=0

check() {
  name="$1"; pattern="$2"
  if grep -Rn --include='*.plist' --include='*.xml' --include='*.json' --include='*.yml' --include='*.yaml' \
        -E "$pattern" . >/tmp/a2a-gate.out 2>/dev/null; then
    echo "GATE FAIL: $name"
    sed 's/^/    /' /tmp/a2a-gate.out
    fail=1
  else
    echo "GATE OK: $name"
  fi
}

check "iOS ATS 任意加载" 'NSAllowsArbitraryLoads[^<]*</key>[[:space:]]*<true/>'
check "Android 明文全局" 'usesCleartextTraffic="true"'
check "调试 entitlement" '<key>get-task-allow</key>[[:space:]]*<true/>'
check "未签名插件开关" 'AGENT2API_ALLOW_UNSIGNED[A-Z_]*=1'

if [ "$fail" -ne 0 ]; then
  if [ "$strict" = "1" ]; then
    echo "security gates: FAILED (strict)"
    exit 1
  fi
  echo "security gates: 有命中，但当前为非严格模式（A2A_GATES_STRICT=0），不阻塞"
fi
exit 0
