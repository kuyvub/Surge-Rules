# Quantumult X 托管配置与 Cloudflare Workers 自动部署指南

本指南记录基于 **GitHub 公开仓库 + GitHub Actions CI/CD + Cloudflare Workers Secrets** 实现 Quantumult X 托管配置自动构建、安全分发与多端同步的完整流程（与 Surge、Clash Worker 完全独立）。

---

## 一、整体架构

```text
GitHub 公开仓库 (Surge-Rules)
  ├── QuantumultX/Config/QuantumultX.conf    # 脱敏配置模板（仅含 {{QX_*}} 占位符，零敏感信息）
  ├── QuantumultX/Worker/                    # 独立 Cloudflare Worker 源码与校验构建脚本
  └── .github/workflows/deploy-qx.yml        # 推送 main 自动校验并部署 Worker
            │
            ▼ (git push 自动触发 CI/CD)
Cloudflare Worker (qx-family-config)
  ├── 内置构建好的 QuantumultX 模板
  ├── 运行时校验 ACCESS_TOKEN（常量时间比对，失败返回 404）
  ├── 注入 Cloudflare Workers Secrets（5 项敏感信息）
  └── 返回完整配置 + Cache-Control: no-store
            │
            ▼ (HTTPS 下载更新)
Quantumult X (iOS / macOS)
```

---

## 二、仓库关键文件说明

| 路径 | 作用 |
| :--- | :--- |
| [QuantumultX/Config/QuantumultX.conf](../Config/QuantumultX.conf) | 公开仓库中的 QX 配置模板，含自动测速策略组（`url-latency-benchmark`）、AI 细分策略组（`AI`/`Claude`/`ChatGPT`/`Gemini`/`Grok`/`Muse`/`Apple Intelligence`）及全部重写/分流规则 |
| [QuantumultX/Worker/wrangler.toml](./wrangler.toml) | 独立 Worker 名称（`qx-family-config`）、构建钩子与下发文件名（`PROFILE_FILENAME=QuantumultX.conf`） |
| [QuantumultX/Worker/scripts/build.mjs](./scripts/build.mjs) | 构建前自动校验：检查 9 个必需配置段、核对占位符数量、逐行防泄密检查，生成 `src/template.generated.js` |
| [QuantumultX/Worker/src/index.js](./src/index.js) | Worker 入口：Token 鉴权、Secrets 完整性检查、安全替换占位符 |
| [.github/workflows/deploy-qx.yml](../../.github/workflows/deploy-qx.yml) | 监听 `QuantumultX/Config/QuantumultX.conf` 与 `QuantumultX/Worker/**` 变更，自动校验并执行 `wrangler deploy --keep-vars` |

---

## 三、GitHub Actions 自动 CI/CD 配置

复用仓库已配置的 2 个 Repository Secrets（`Settings -> Secrets and variables -> Actions`）：
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`（`Edit Cloudflare Workers` 模板）

每次向 `main` 分支推送 `QuantumultX/Config/QuantumultX.conf` 或 `QuantumultX/Worker/**`，GitHub Actions 会自动：
1. 运行 `node QuantumultX/Worker/scripts/build.mjs` 校验模板完整性与防泄密；
2. 执行 `wrangler deploy --keep-vars` 发布新版本（保留 Cloudflare 后台已配置的全部 Secrets）。

---

## 四、Cloudflare Workers Secrets 清单与维护

所有敏感信息**仅保存在 Cloudflare Workers Secrets**（切勿写入本仓库），路径：
Cloudflare Dashboard → **Workers & Pages** → **qx-family-config** → **Settings** → **Variables and Secrets**。

共 5 项 Secrets（与 Surge 完全独立）：

| Secret 名称 | 用途说明 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问 Worker 的随机鉴权令牌（建议 `openssl rand -hex 24` 生成） |
| `QX_SUB_PRIMARY` | 主力节点订阅链接 |
| `QX_SUB_BACKUP` | 备用节点订阅链接（默认 `enabled=false`） |
| `QX_CA_PASSPHRASE` | `[mitm]` CA 根证书口令 |
| `QX_CA_P12` | `[mitm]` CA 根证书 PKCS#12 Base64 字符串（需在 5 KB 以内） |

### 命令行维护 Secrets（可选）

```bash
cd QuantumultX/Worker

# 首次登录 Cloudflare（浏览器点 Allow）
npx wrangler login

# 修改单个 Secret（例如更换主力节点订阅，输入时不回显）
npx wrangler secret put QX_SUB_PRIMARY

# 批量更新（临时 JSON 放 /tmp，切勿放仓库，传完立刻删除）
npx wrangler secret bulk /tmp/qx-secrets.json
rm -f /tmp/qx-secrets.json
```

---

## 五、如何查看与找回托管链接

### 1. 托管链接标准格式

```text
https://<你的Worker域名或自定义域名>/QuantumultX.conf?token=<ACCESS_TOKEN>
```

- 兼容路径：`/QuantumultX.conf`、`/qx.conf`、`/`。

### 2. 在 Quantumult X 中查看已保存的下载链接

- 打开 Quantumult X → 进入 **配置文件** → **下载**，界面中通常会保留上一次填入的下载链接。

### 3. 如果忘记了 `ACCESS_TOKEN` 怎么办？

- **域名**可在 Cloudflare Dashboard → **Workers & Pages -> qx-family-config -> Settings -> Domains & Routes** 中查看；
- **`ACCESS_TOKEN`** 为加密 Secret，后台无法明文回看。如需重置：
  1. 终端生成新令牌：`openssl rand -hex 24`；
  2. 在 Cloudflare Dashboard（或 `npx wrangler secret put ACCESS_TOKEN`）覆盖写入；
  3. 用新 token 拼出新链接并在 QX 中重新下载即可（旧链接自动失效返回 `404`）。

---

## 六、Quantumult X 客户端导入与日常更新

### 首次导入步骤

1. 打开 Quantumult X（iOS / macOS）；
2. 进入底部风车图标 → **配置文件** → **下载**；
3. 粘贴托管链接并确认下载，替换当前配置；
4. 若是新设备首次使用该共享 MITM 证书，在 **重写 -> MitM** 中安装并信任根证书即可。

### 日常修改配置流程

1. 修改本地仓库中的 `QuantumultX/Config/QuantumultX.conf`（切勿填入真实订阅或证书私钥）；
2. `git add` → `git commit` → `git push origin main`；
3. 等待 GitHub Actions（约 20~30 秒）自动校验并部署完成；
4. 在 Quantumult X → **配置文件 -> 下载** 中重新拉取即可同步最新版。

---

## 七、常见排查速查

| 现象 | 原因与解决方法 |
| :--- | :--- |
| 访问托管链接返回 `404` | `token` 错误、缺失，或请求路径不在允许列表内（检查 `?token=` 与路径 `/QuantumultX.conf`） |
| 访问返回 `500 Missing Cloudflare Secrets: ...` | 对应名称的 Secret 尚未在 Cloudflare 配置，或刚上传仍在几秒内的全球传播期，稍等刷新即可 |
| GitHub Actions 构建失败 | 查看 Actions 日志：常见原因是模板中误填了明文订阅或证书触发防泄密检查，或修改了文件名未同步 `build.mjs` |
| 国内直连下载 `*.workers.dev` 偶发超时 | 在 Cloudflare Worker 的 **Settings -> Domains & Routes** 绑定自己的自定义域名，替换链接中的域名即可 |
