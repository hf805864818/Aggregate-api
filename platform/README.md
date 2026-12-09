<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# platform/

本目录是**唯一**自有层。上游文件只在必要时改：必须带 `A2A-PLATFORM` 标记并登记 NOTICE；必须改的，通过本目录的模块 + 最小 patch 承接。

```
backend/   插件后端选择器（Wasm / Native / ScriptBun / ScriptRemote）
sources/   目录与资产源
security/  默认拒绝基线
release/   通道、版本、回滚
ios/       新壳（supervisor + daemon + embedded + 音频保活）
android/   内嵌网关 + 前台服务
features/  全量自研功能（对应 docs/PRD.md）
docs/      PRD、验收、踩坑
```
