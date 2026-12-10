<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# PITFALLS · 本 fork 的事故记录

| # | 事故 | 教训 |
|---|---|---|
| 1 | S-02 提交时用离线上游副本当底稿，把刚提交的 S-01 覆盖回去 | 改上游文件前必须取仓库当前内容 |
| 2 | S-04 被测试提交覆盖；且实现标记与测试注释同名，被误判“已存在”而跳过 | 实现用 `A2A-PLATFORM S-xx-IMPL`，文档/测试只写 `S-xx` |
| 3 | 把 `A2A-ACCEPTED-RISK` 注释插进 `<application>` 属性位与根标签，Android XML 非法而 grep 门禁看不见 | 结构性文件用解析器校验，不用 grep |
| 4 | `panel.rs` 的一次编辑读的是上一轮缓存，覆盖了 S-03 的改动 | 每次编辑前重新取，推送后回写本地副本 |
| 5 | 2026-12-09 连发两个「已修好」提交（`c8e3c821`、`c90c8448`），`git show --stat` 都是 0 个文件：脚本按行匹配根本没命中目标行，却照常提交 | 提交前必须看 `--stat` 的文件数；脚本匹配 0 处就 `exit 1`，不能落提交 |
| 6 | 2026-12-09 同一份 `platform/android/build-notes.md` 被 6 个 `_fix_buildnotes*.py` 反复覆盖，根因是拿离线副本当底稿 | 改仓库文件一律现取 head 的 blob 字节；离线副本只做只读比对，永不写回 |
| 7 | 2026-12-09 `b4048d5a` 也是一次空提交（tree 与父相同）：脚本按行匹配没命中仍直接提交 | 到此刻为止空提交共 3 个（后来又出两个，见第 9 条）；脚本匹配 0 处必须 `exit 1`，`.githooks/pre-commit` 已加 `git diff --cached --quiet` 守卫 |
| 8 | 2026-12-09 `96e4c61e` 的提交信息中文被替换成 `?`（写入侧丢字符，不是编码误解） | 提交信息也属于提交内容；批量生成 message 时用 JSON 传参，不要拼 shell 字符串 |
| 9 | 2026-12-10 又出**两个**空提交：`9416977a`（声称 `import Darwin for RTLD_DEFAULT`）、`825ebd03`（声称 strip cdylib），`git show --stat` 都是 0 个文件。根因是第 7 条加的那个守卫被追加在 `.githooks/pre-commit` 末尾、两个 `exit 0` **之后** —— 钩子根本走不到它，等于没有守卫；同时这两条「修复」实际没落地（`build-notes.md` 的 `export export AR_…` 与 `android-build.yml` 的 `echo "echo "AR_…` 至今仍是坏的） | 空提交累计 **5 个**；守卫的生命周期只有一条：**必须在任何 `exit 0` 之前**。改钩子后要实测（`git commit --allow-empty` 必须被拒），别只看代码在不在 |
