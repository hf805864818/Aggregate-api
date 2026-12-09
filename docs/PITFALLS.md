<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# PITFALLS · 本 fork 的事故记录

| # | 事故 | 教训 |
|---|---|---|
| 1 | S-02 提交时用离线上游副本当底稿，把刚提交的 S-01 覆盖回去 | 改上游文件前必须取仓库当前内容 |
| 2 | S-04 被测试提交覆盖；且实现标记与测试注释同名，被误判“已存在”而跳过 | 实现用 `A2A-PLATFORM S-xx-IMPL`，文档/测试只写 `S-xx` |
| 3 | 把 `A2A-ACCEPTED-RISK` 注释插进 `<application>` 属性位与根标签，Android XML 非法而 grep 门禁看不见 | 结构性文件用解析器校验，不用 grep |
| 4 | `panel.rs` 的一次编辑读的是上一轮缓存，覆盖了 S-03 的改动 | 每次编辑前重新取，推送后回写本地副本 |
