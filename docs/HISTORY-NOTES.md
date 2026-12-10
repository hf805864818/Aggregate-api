<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# HISTORY-NOTES · 不重写历史的前提下记录瑕疵提交

| sha | 日期 | 类型 | 说明 | 是否已由后续提交补正 |
|---|---|---|---|---|
| `c8e3c821` | 2026-12-09 | 空提交 | 声称修 `build-notes`，实际 tree 与父相同 | 无内容需要补正（目标行本就不存在） |
| `c90c8448` | 2026-12-09 | 空提交 | 同上，第二次 | 同上 |
| `b4048d5a` | 2026-12-09 | 空提交 | 声称重新应用 S-04，实际未改文件 | 内容已由 `e23998d5` 落地 |
| `96e4c61e` | 2026-12-09 | 信息乱码 | merge 信息中文变成 `?` | 内容无误，仅信息不可读 |
| `9416977a` | 2026-12-10 | 空提交 | 声称给 `LocalGateway.swift` 补 `import Darwin` 修 `RTLD_DEFAULT`，实际 tree 与父相同 | 无内容需要补正（同文件在后继提交里已带上该 import） |
| `825ebd03` | 2026-12-10 | 空提交 | 声称在链接期 `-C strip=symbols`，实际未改任何文件 | 无内容需要补正（该参数现由 `android-build.yml` 的 `CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS` 提供，另有独立 strip 步骤兜底） |

处理原则：**不重写 main**（会打断 fork 与别人的引用）。空提交不影响代码，只是历史噪声
（目前累计 5 个：`c8e3c821` / `c90c8448` / `b4048d5a` / `9416977a` / `825ebd03`）；
用本文件与 `docs/PITFALLS.md` 记录。`.githooks/pre-commit` 里的空提交守卫原先写在两个
`exit 0` 之后、从未执行，2026-12-10 已移到钩子最前面并实测（`git commit --allow-empty` 被拒）。
