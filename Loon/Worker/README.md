# Loon 托管配置与 Cloudflare Workers 自动部署指南

本指南记录基于 **GitHub 公开仓库 + GitHub Actions CI/CD + Cloudflare Workers Secrets** 实现 Loon 托管配置自动构建、安全分发与多端同步的完整流程（与 Surge、Quantumult X、Clash Worker 完全独立）。

---

## 一、整体架构

```text
GitHub 公开仓库 (Surge-Rules)
  ├── Loon/Config/Loon.conf                # 脱敏配置模板（仅含 {{LOON_*}} 占位符，零敏感信息）
  ├── Loon/Worker/                         # 独立 Cloudflare Worker 源码与校验构建脚本
  └── .github/workflows/deploy-loon.yml    # 推送 main 自动校验并部署 Worker
            │
            ▼ (git push 自动触发 CI/CD)
Cloudflare Worker (loon-family-config)
  ├── 内置构建好的 Loon 模板
  ├── 运行时校验 ACCESS_TOKEN（常量时间比对，失败返回 404）
  ├── 注入 Cloudflare Workers Secrets（4 项敏感信息）
  └── 返回完整配置 + Cache-Control: no-store
            │
            ▼ (HTTPS 远程配置导入/更新)
Loon (iOS / macOS)
```

---

## 二、仓库关键文件说明

| 路径 | 作用 |
| :--- | :--- |
| [Loon/Config/Loon.conf](../Config/Loon.conf) | 公开仓库中的 Loon 配置模板，含地区 `url-test` 测速组、AI 细分策略组（`AI`/`Claude`/`ChatGPT`/`Gemini`/`Grok`）、DNS 防泄漏规则与分流规则 |
| [Loon/Worker/wrangler.toml](./wrangler.toml) | 独立 Worker 名称（`loon-family-config`）、构建钩子与下发文件名（`PROFILE_FILENAME=Loon.conf`） |
| [Loon/Worker/scripts/build.mjs](./scripts/build.mjs) | 构建前自动校验：检查 9 个必需配置段、核对占位符数量、逐行防泄密检查，生成 `src/template.generated.js` |
| [Loon/Worker/src/index.js](./src/index.js) | Worker 入口：Token 鉴权、Secrets 完整性检查、安全替换占位符 |
| [.github/workflows/deploy-loon.yml](../../.github/workflows/deploy-loon.yml) | 监听 `Loon/Config/Loon.conf` 与 `Loon/Worker/**` 变更，自动校验并执行 `wrangler deploy --keep-vars` |

---

## 三、GitHub Actions 自动 CI/CD 配置

复用仓库已配置的 2 个 Repository Secrets（`Settings -> Secrets and variables -> Actions`）：
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`（`Edit Cloudflare Workers` 模板）

每次向 `main` 分支推送 `Loon/Config/Loon.conf` 或 `Loon/Worker/**`，GitHub Actions 会自动校验并部署新版本（保留 Cloudflare 后台已配置的全部 Secrets）。

---

## 四、Cloudflare Workers Secrets 清单与维护

所有敏感信息**仅保存在 Cloudflare Workers Secrets**（切勿写入本仓库），路径：
Cloudflare Dashboard → **Workers & Pages** → **loon-family-config** → **Settings** → **Variables and Secrets**。

共 4 项 Secrets（与 Surge / Quantumult X 完全独立）：

| Secret 名称 | 用途说明 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问 Worker 的随机鉴权令牌（建议 `openssl rand -hex 24` 生成） |
| `LOON_SUB_PRIMARY` | 主力节点订阅链接（Glados） |
| `LOON_CA_PASSPHRASE` | `[MITM]` CA 根证书口令 |
| `LOON_CA_P12` | `[MITM]` CA 根证书 PKCS#12 Base64 字符串（需在 5 KB 以内） |

### 命令行维护 Secrets（可选）

```bash
cd Loon/Worker

# 首次登录 Cloudflare（浏览器点 Allow）
npx wrangler login

# 修改单个 Secret（例如更换订阅链接，输入时不回显）
npx wrangler secret put LOON_SUB_PRIMARY
```

---

## 五、Loon 客户端导入与日常更新

### 托管链接标准格式

```text
https://<你的Worker域名或自定义域名>/Loon.conf?token=<ACCESS_TOKEN>
```

- 兼容路径：`/Loon.conf`、`/loon.conf`、`/`。

### 导入与更新步骤

1. 打开 Loon → **配置** → **从 URL 下载配置**（或导入远程配置）；
2. 粘贴托管链接并下载启用；
3. 按配置注释，在 Loon 的 **DNS** 页面将 DoH 流量模式设为 `RULE`，关闭查询回落和包含系统 DNS；
4. 以后修改 `Loon/Config/Loon.conf` 并推送到 `main`，等待 GitHub Actions 自动部署完成后，在 Loon 里点更新配置即可同步。

---

## 六、常见排查速查

| 现象 | 原因与解决方法 |
| :--- | :--- |
| 访问托管链接返回 `404` | `token` 错误、缺失，或请求路径不在允许列表内（检查 `?token=` 与路径 `/Loon.conf`） |
| 访问返回 `500 Missing Cloudflare Secrets: ...` | 对应名称的 Secret 尚未在 Cloudflare 配置，或刚上传仍在几秒内的全球传播期，稍等刷新即可 |
| GitHub Actions 构建失败 | 查看 Actions 日志：常见原因是模板中误填了明文订阅或证书触发防泄密检查 |
| 国内直连更新 `*.workers.dev` 偶发超时 | 在 Cloudflare Worker 的 **Settings -> Domains & Routes** 绑定自己的自定义域名，替换链接中的域名即可 |
