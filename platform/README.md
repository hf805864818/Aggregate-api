<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# platform/

自有层。上游文件只在必要时改：必须带 `A2A-PLATFORM` 标记并登记 NOTICE；必须改的，通过本目录的模块 + 最小 patch 承接。

> **状态（2026-12-10 更正）**：本目录**早期**作为自有层的参考实现；**交付以 `mobile/` 下为准**。
> 分叉实例：`platform/android/GatewayForegroundService.kt`（14732 B）与交付的
> `mobile/android/.../platform/GatewayForegroundService.kt`（22418 B）已经不同；
> `platform/ios/KeepAlive` 缺 `KeepAlivePlugin.swift`，`platform/` 下也没有
> `App/LocalGateway/**`（两份 Swift）与 Android 的 `LocalGatewayPlugin.kt`。
> 需要对照时看 `mobile/`，不要拿这里的旧副本当基线。

```
backend/   插件后端选择器（Wasm / Native / ScriptBun / ScriptRemote）
sources/   目录与资产源
security/  默认拒绝基线
release/   通道、版本、回滚
ios/       保活（AudioKeeper / State / Watchdog / SilentWav，早期副本）
android/   前台服务 + JNI 薄壳（早期副本）
native/    内嵌网关的原生 crate：android/（cdylib + JNI）、ios/（staticlib + C ABI）
features/  全量自研功能（对应 docs/PRD.md）
docs/      PRD、验收、踩坑
```

现状摘要（2026-12-11）：

| 项 | 状态 |
|---|---|
| `platform/native/android` | 已落地，CI 真编 `libagent2api_server.so`（`android-build.yml` 的 `native-lib` job） |
| `platform/native/ios` | 已落地，CI（`ios-native.yml`）已产出 `libagent2api_server.a`（**57.8 MB**）；`ios-ipa-any.yml` 的 `resolve-lib` 已验证并把它链进 IPA（**≈36.3 MB**）。**近 3 次 `ios-native` 失败**，所以复用的可能是 12-10 05:15 UTC 的旧库；**真机 NOT RUN** |
| `platform/android`、`platform/ios` | 已被 `mobile/` 下的交付实现取代，仅作参考 |
| 真机验证 | `NOT RUN`（没有设备侧证据） |
