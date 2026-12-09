<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 版本号规则
> 状态：**已落地**。`3.6.4-oem.1` 已统一到 12 处版本字段，tag `oem-v3.6.4-oem.1`
> 指向首个 OEM 提交；后续 bump 用 `scripts/bump-version.mjs`（见 `docs/VERSIONING-NOTES.md`）。


- **产品版本**：`<upstream_version>-oem.<N>`，例：上游 `3.6.4` → 我们 `3.6.4-oem.1`
- 预发布：`3.6.4-oem.1-beta.N`
- 内测构建：`oem-canary-bNNN`（不进更新 feed）
- tag：`oem-v3.6.4-oem.1`（以 `oem-` 开头，不会命中上游 `build.yml` 的 `v*`）

## 为什么不用 10.x

1. `10.0.0 > 3.6.4`，Tauri updater 之后**拒绝向 3.6.5 升级**——单向门；
2. 上游 `build.yml` 的 `VERSION="${REF#v}"` 只剥首字母 `v`，`oem-v10.x` 会撞 `^[0-9]` 正则直接 exit。

## 映射表

见 `docs/UPSTREAM-MAP.md`。
