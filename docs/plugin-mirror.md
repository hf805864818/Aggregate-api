# 插件下载镜像（国内网络兜底）

插件包（提供商插件 / 社区插件 / 自定义源插件 / GitHub 仓库直装）的下载默认**先直连原地址，失败后再按镜像前缀逐个重试**。这一页说明镜像怎么配、它换掉了什么、以及**没有**换掉什么。

适用范围：网关进程（桌面端内置网关 / 服务端 / Docker）读取配置，手机端不需要单独设置 —— 手机端装插件走的是桌面端网关的下载通道，失败时会提示「可在桌面端配置插件镜像」。

---

## 一、配置方式（优先级从高到低）

| 方式 | 写法 | 生效范围 |
| --- | --- | --- |
| 环境变量 `AGENT2API_PLUGIN_MIRROR` | 逗号分隔的前缀：`https://gh-proxy.com/,https://ghfast.top/` | 该进程；桌面端重启后仍在（服务形态见 [install.md](./install.md) 的环境变量表） |
| 配置文件 `{config_dir}/plugin-mirrors.json` | `["https://gh-proxy.com/", "https://ghfast.top/"]`，或 `{ "prefixes": [ … ] }` | 该数据目录；不用重启即可在下次下载生效 |
| 都不配 | —— | 使用内置默认：`https://gh-proxy.com/`、`https://ghfast.top/` |

`{config_dir}` 就是数据目录（默认 `~/.agent2api`，可用 `AGENT2API_PROXY_HOME` 改）。

**显式留空 = 只用直连**：环境变量设成空串（`AGENT2API_PLUGIN_MIRROR=`）或文件里写 `[]`，表示「不要再试镜像了」。这时失败文案里不会出现「插件镜像」字样 —— 没试过的东西不该出现在错误里。

前缀两种写法：

- `https://gh-proxy.com/` —— 把原始地址**整段接在后面**（`https://gh-proxy.com/https://github.com/…`，gh-proxy 家族的习惯）；
- `https://mirror.example.com/archive/{url}` —— `{url}` 会被替换成原始地址（自建镜像用这种）。

前缀必须是**公网 HTTPS**。写成 `http://`、`127.0.0.1`、`192.168.*`、`[::1]` 这类会被直接丢掉，并在最终错误里列出被忽略的原因。

---

## 二、镜像只换通道，不换信任

下载一个插件包时，每个候选地址都要各自过一遍同样的关：

1. **地址校验逐次生效**：直连地址与每个镜像候选都重新走 `validate_public_https_url`（仅 HTTPS、禁本机 / 私网 / 保留地址 / 带账号密码 / 带锚点片段），**走镜像不放宽私网校验**；跳转目标同样逐跳校验。
2. **大小与超时逐次生效**：每个候选都用同一份上限（第三方包 `MAX_PACK_BYTES`，定时任务包 2 MiB，图标 2 MiB）与同一份超时，镜像不享有任何例外。
3. **最终校验不变**：拿到的字节仍要过 **SHA-256**（目录里记录了摘要时）与**包签名 / 清单校验**（`packages::prepare` 那一步）。镜像返回一份被篡改的包，会在这一步被拒，而不是被装进去。

也就是说：**镜像只能改变「从哪个主机取字节」，不能改变「什么字节能被装上」。**

---

## 三、什么时候该动它

| 现象 | 处理 |
| --- | --- |
| 装官方插件卡在「下载中」很久，最后报网络错误 | 先确认本机能不能直连 `agent2api.dev` / `cdn.agent2api.dev`；不能就配一个能转发这些域名的镜像前缀 |
| 从 GitHub 仓库直装插件（`owner/repo`）经常失败 | 官方目录的资产在 `agent2api.dev` / `cdn.agent2api.dev` 上，GitHub 只是发布仓库；但**仓库直装**是真从 `github.com/…/releases/download/…` 取包，这类最吃镜像 —— 默认的两个前缀就是为它准备的 |
| 报「直连与 N 个插件镜像均不可用」 | 说明直连和每个前缀都失败了：看错误里最后一条原因（DNS / 超时 / HTTP 状态），再决定是换前缀还是查网络 |
| 报「另有 N 个不合规的前缀已被忽略」 | 你配的前缀里有非 HTTPS 或私网地址，被按第 2 节的规则丢弃了 |

> 官方目录的 51 个插件包当前指向 `agent2api.dev/downloads/plugins/…` 与 `cdn.agent2api.dev/agent2api/plugins/…`。镜像前缀**必须能被目标镜像服务转发这些域名**才有意义 —— 只认 GitHub 的反代（部分 gh-proxy 实例）对官方域名会直接 404，这时它只是多花一次超时，不会让安装变坏，但也帮不上忙。真正要提速官方源，请自建一个转发 `agent2api.dev` 的前缀（例如 `https://你的镜像/`，由它按 `/{url}` 模板转发）。

---

## 四、实现位置（给维护者）

| 位置 | 职责 |
| --- | --- |
| `server/core/plugin_host/third_party/net.rs` | 前缀解析 / 规范化 / 候选序列（`download_attempts`）、逐次校验、镜像失败文案（`mirror_failure_message`，含手机端认的「插件镜像」标记） |
| `server/core/plugin_host/update.rs::download_via_mirrors` | 官方包下载的镜像兜底（直连 `website::request` 失败后才进，SHA-256 与签名校验在 `download` 里继续跑） |
| `server/core/plugin_host/third_party/install.rs` | 社区 / 自定义源 / GitHub 仓库直装的下载（经 `net::fetch_public_bytes`，已带镜像候选） |
| `mobile/src/core/provider-plugins.ts` | 手机端认「插件镜像」标记，把「镜像也失败」换成「可在桌面端配置插件镜像」 |

单测（`cargo test -p agent2api-server` 覆盖）：`mirror_prefixes_are_tried_after_the_direct_url`、`mirror_download_still_validates_private_addresses`、`empty_mirror_list_means_direct_only`（均在 `net.rs` 的 `mod tests`）。
