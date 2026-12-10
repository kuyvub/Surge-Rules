# Quantumult X Cloudflare Worker 托管部署指南

将公开仓库中的脱敏模板 [QuantumultX.conf](../Config/QuantumultX.conf) 打包进独立 Cloudflare Worker（`qx-family-config`），运行时注入 Cloudflare Secrets（节点订阅与 MITM CA 证书），与 Surge / Clash Worker 完全隔离。

## 一、自动 CI/CD 触发机制

复用仓库已配置的 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` Secrets。每次推送 `QuantumultX/Config/QuantumultX.conf` 或 `QuantumultX/Worker/**` 到 `main` 分支，GitHub Actions 会自动：
1. 执行 `node QuantumultX/Worker/scripts/build.mjs` 校验模板完整性与防泄密检查；
2. 执行 `wrangler deploy --keep-vars` 自动部署 `qx-family-config` Worker。

## 二、Cloudflare Workers Secrets 清单（共 5 项）

路径：Cloudflare Dashboard → **Workers & Pages** → **qx-family-config** → **Settings** → **Variables and Secrets**。

| Secret 名称 | 用途说明 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问 Worker 的随机鉴权令牌（与 Surge 独立） |
| `QX_SUB_PRIMARY` | 主力节点订阅链接（Glados） |
| `QX_SUB_BACKUP` | 备用节点订阅链接（linuxdo） |
| `QX_CA_PASSPHRASE` | `[mitm]` CA 根证书口令 |
| `QX_CA_P12` | `[mitm]` CA 根证书 PKCS#12 Base64 字符串 |

## 三、Quantumult X 导入地址

在 Quantumult X 中进入 **配置文件 -> 下载**，填入：

```text
https://<你的Worker域名或自定义域名>/QuantumultX.conf?token=<ACCESS_TOKEN>
```

> 兼容路径：`/QuantumultX.conf`、`/qx.conf`、`/`。响应头强制 `Cache-Control: no-store, private`，避免敏感配置被缓存。
