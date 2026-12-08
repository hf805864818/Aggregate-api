# 版本号规则

- 产品版本：`10.<upstream_minor>.<upstream_patch>`（例：上游 3.6.4 → 我们 10.6.4）
- 预发布：`10.6.4-beta.N`
- 内测构建：`oem-canary-bNNN`（**不进** 更新 feed）
- 上游映射记录在 `docs/UPSTREAM-MAP.md`：`10.6.4 ← upstream v3.6.4`

## 为什么是 10.x
网关的比较器只读前三段数字，`10.x` 恒大于上游 `3.x`，永不混淆；上游跳 4.x 也不撞。

## 发布通道
| 通道 | tag | 可见 |
|---|---|---|
| stable | `oem-v10.6.4` | 默认 |
| beta | `oem-v10.6.4-beta.N` | 用户开关 |
| canary | `oem-canary-bNNN` | 不进 feed |

> 我们的 tag 以 `oem-` 开头，不会命中上游 `build.yml` 的 `v*` 触发器，因此不会误派发到 Agent2Builder。
