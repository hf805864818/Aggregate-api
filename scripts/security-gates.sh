#!/bin/sh
# 四道静态安全闸：命中即失败
set -eu
fail=0
check() {
  name=$1; pattern=$2
  if grep -Rn --include='*.plist' --include='*.xml' --include='*.json' --include='*.yml' --include='*.yaml' -E "$pattern" . >/tmp/gate.out 2>/dev/null; then
    echo "GATE FAIL: $name"; cat /tmp/gate.out; fail=1
  else
    echo "GATE OK: $name"
  fi
}
check "iOS ATS 任意加载" 'NSAllowsArbitraryLoads[^<]*</key>[[:space:]]*<true/>'
check "Android 明文全局" 'usesCleartextTraffic="true"'
check "调试 entitlement" '<key>get-task-allow</key>[[:space:]]*<true/>'
check "未签名插件开关" 'AGENT2API_ALLOW_UNSIGNED[A-Z_]*=1'
exit $fail