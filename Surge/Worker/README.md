# Surge Family Config Cloudflare Worker

将公开仓库中的脱敏模板 [Surge-Family_Remote.conf](../Configs/Surge-Family_Remote.conf) 打包进 Cloudflare Worker，运行时注入 Cloudflare Secrets 并自动拼接 `#!MANAGED-CONFIG` 头部，供 Surge Mac / iOS 家庭设备作为托管配置自动同步。

## 一、GitHub Actions 自动 CI/CD 配置

在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 中添加以下 2 个 Repository Secrets：

| Secret 名称 | 说明 |
| :--- | :--- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token（模板选择 **Edit Cloudflare Workers**） |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 控制台右侧的 Account ID |

之后每次推送 `Surge/Configs/Surge-Family_Remote.conf` 或 `Surge/Worker/**` 到 `main` 分支，GitHub Actions 会自动：
1. 运行 `node Surge/Worker/scripts/build.mjs` 校验模板完整性与防泄密检查；
2. 通过 `wrangler deploy --keep-vars` 自动部署最新 Worker（保留 Cloudflare 控制台里已配置的 Secrets 和自定义变量）。

## 二、Cloudflare Workers Secrets 清单（共 12 项）

所有敏感信息**仅存在 Cloudflare Workers Secrets**，切勿写入本仓库。可通过 Cloudflare Dashboard（`Workers & Pages -> surge-family-config -> Settings -> Variables and Secrets`）或本地 `wrangler secret put` 录入：

| Secret 名称 | 用途 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问 Worker 的随机鉴权令牌（建议 32 位以上随机字符） |
| `SURGE_API_PASSWORD` | `[General]` 中 `external-controller-access` 和 `http-api` 的密钥 |
| `US_RESIDENTIAL_HOST` | `US-Residential` 节点 IP 或域名 |
| `US_RESIDENTIAL_PORT` | `US-Residential` 节点端口 |
| `US_RESIDENTIAL_USER` | `US-Residential` 节点用户名 |
| `US_RESIDENTIAL_PASS` | `US-Residential` 节点密码 |
| `SUB_PRIMARY` | 主力机场 Surge 远程订阅链接 |
| `SUB_BACKUP` | 备用机场 Surge 远程订阅链接 |
| `SUB_DISASTER` | 容灾机场 Surge 远程订阅链接 |
| `SUB_FALLBACK` | 兜底机场 Surge 远程订阅链接 |
| `CA_PASSPHRASE` | `[MITM]` CA 根证书口令 |
| `CA_P12` | `[MITM]` CA 根证书 PKCS#12 Base64 字符串 |

## 三、Surge 客户端导入地址

部署并配置完 Secrets 后，在 Surge Mac / iOS 中选择「从 URL 下载配置」：

```text
https://<你的Worker域名>/surge.conf?token=<ACCESS_TOKEN>
```

Worker 会自动在首行注入官方 `#!MANAGED-CONFIG` 声明（默认 `interval=86400 strict=false`），并附带 `Cache-Control: no-store, private` 防止中间缓存。
