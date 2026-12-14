# Clash Worker 重建指南

这里保存 KUYVUB 生产 Worker `profiles4kuyvub` 的源码，可用于 Cloudflare 控制台或 Wrangler 部署。源码已内置 YAML 解析依赖，包含 `/s/<订阅ID>` 下载、`/ci/kuyvub/publish` 发布和 2yaml 防误删功能。生产配置的日常更新由 GitHub Actions 处理。[Worker 源码](src/index.mjs) · [自动发布与恢复流程](../README.md)

## 1. 部署 Worker 并绑定 KV

- **Cloudflare 控制台**中，打开目标 Worker，进入代码编辑器，把 [src/index.mjs](src/index.mjs) 的完整内容粘贴到 Worker 脚本中。将原有 KV 命名空间绑定为 `SUBS`。填好下面的配置后部署。
- **Wrangler** 可把 [wrangler.toml.example](wrangler.toml.example) 复制成 `wrangler.local.toml`，填写 Worker 名称与 KV 命名空间 ID。从 `Clash/Worker` 执行 `npx wrangler deploy --config wrangler.local.toml --keep-vars`。部署完成后在控制台配置 Secrets。[Wrangler 文档](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)

要保留旧订阅，沿用原 Worker 域名、原订阅 ID 和原 KV。若恢复到新 KV 命名空间，先绑定新命名空间，再按第 3 步补回原 ID 对应的记录。

旧域名 `mihomo-2yaml.kuyvub.workers.dev` 由 [转发 Worker](legacy/) 保留订阅兼容。重建时先确认 `profiles4kuyvub` 正常运行，再为 `mihomo-2yaml` 部署 [转发模块](legacy/index.mjs)，按 [配置](legacy/cloudflare.config.ts) 添加指向 `profiles4kuyvub` 的 `KUYVUB_WORKER` service binding，并启用 `workers.dev`。

## 2. 设置 Workers Secrets

在目标 Worker 的 **Settings → Variables and Secrets** 添加以下绑定。示例值使用占位符。真实值填写到自己的 Cloudflare 账户中。[Cloudflare Secrets 文档](https://developers.cloudflare.com/workers/configuration/secrets/)

| 绑定名 | 填写内容 |
| --- | --- |
| `KUYVUB_PROFILE_HASH` | 原订阅 ID 的 SHA-256，小写十六进制字符串 |
| `KUYVUB_CI_PUBLISH_TOKEN` | 64 位小写十六进制发布令牌，与 GitHub `CLOUDFLARE_PUBLISH_TOKEN` 相同 |
| `MAIN_SUBSCRIPTION_URL` | `<主力机场订阅地址>` |
| `BACKUP_SUBSCRIPTION_URL` | `<备用机场订阅地址>` |
| `SUBSCRIPTION_ALLOWED_HOSTS` | Worker 允许主动拉取的订阅源和跳转目标域名，以逗号分隔。比如 `primary.example.com,backup.example.com,limbopro.com` |
| `RESIDENTIAL_IP` | `<住宅 SOCKS5 IP>` |
| `RESIDENTIAL_PORT` | `<住宅 SOCKS5 端口>` |
| `RESIDENTIAL_USERNAME` | `<住宅 SOCKS5 用户名>` |
| `RESIDENTIAL_PASSWORD` | `<住宅 SOCKS5 密码>` |

用 Bash 计算哈希时，只输入原链接中 `/s/` 后的 32 位小写十六进制 ID。将命令输出填入 `KUYVUB_PROFILE_HASH`。

```bash
read -rsp '原订阅 ID：' subscription_id
printf '\n'
if [[ "$subscription_id" =~ ^[0-9a-f]{32}$ ]]; then
  printf '%s' "$subscription_id" | shasum -a 256 | cut -d ' ' -f 1
else
  printf '订阅 ID 格式错误\n' >&2
fi
unset subscription_id
```

在 GitHub 的 `clash-production` 环境中，`KUYVUB_SUBSCRIPTION_ID` 填原 ID 本身。保留相同的发布令牌和 Worker 域名时，现有工作流可以继续使用。

## 3. 确认原 KV 记录并发布

在 `SUBS` 对应的命名空间查找原 ID。若该记录缺失，按[恢复原订阅](../README.md#按原-id-恢复订阅)的方法，用原 ID 新增一条无过期时间的记录。KV 值是包含 `managedProfile: "kuyvub-v1"` 和 `baseYaml` 的 JSON，`baseYaml` 取自仓库的 [Profiles4KUYVUB.yaml](../Config/Profiles4KUYVUB.yaml)。

接着从 `main` 手动运行一次 `Deploy KUYVUB Clash config`，确认发布成功，并从客户端刷新 `https://<Worker域名>/s/<订阅ID>`。部署源自公开模板，Worker 在下载时用绑定值替换占位符。

## 4. 防误删验证

Worker 会在 2yaml 的删除入口保护配置哈希对应的原 ID，同时保护标记为 `kuyvub-v1` 的 KV 记录。命中保护时返回 HTTP 409。缺少有效的 `KUYVUB_PROFILE_HASH` 时返回 HTTP 503 并拦截删除。普通 2yaml 订阅仍可走原来的删除流程。

验证时可在本地用模拟 KV 测试受保护记录和普通记录，线上通过 GET 原订阅和重新运行 GitHub Actions 检查下载与发布。Cloudflare 控制台对 KV 的直接操作由账户权限管理。
