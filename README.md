# Surge-Rules

个人及家庭多端代理配置仓库，统一维护 **Surge**、**Quantumult X**、**Loon**、**Clash (Mihomo)** 四大客户端的脱敏配置模板、分流规则、图标与 **Cloudflare Workers + GitHub Actions 自动托管部署方案**。

---

## 核心特性

- **零敏感信息入库**：公开仓库仅存放带 `{{...}}` / `@@...@@` 占位符的配置模板与 Worker 代码，所有机场订阅、代理账密、MITM CA 私钥全部存储在 Cloudflare Workers Secrets 中。
- **自动防泄密校验 + CI/CD**：每次推送到 `main` 分支，GitHub Actions 会自动校验配置结构与占位符数量，逐行扫描防止明文密钥泄漏，通过后自动构建并部署到 Cloudflare Workers。
- **多端完全隔离**：Surge、Quantumult X、Loon、Clash 各自使用独立的 Cloudflare Worker、独立的访问鉴权 `ACCESS_TOKEN` 和独立的 GitHub Actions 工作流，互不影响。
- **零外部运行时依赖**：模板在构建阶段直接打包进 Worker，运行时无须回源拉取 GitHub Raw，响应更快更稳定。
- **安全分发机制**：Worker 使用 SHA-256 + `crypto.subtle.timingSafeEqual` 常量时间比对 `ACCESS_TOKEN`（鉴权失败统一返回 `404`），并强制返回 `Cache-Control: no-store, no-cache, must-revalidate, private` 与 `X-Robots-Tag: noindex, nofollow`。

---

## 仓库目录结构

```text
Surge-Rules/
├── .github/workflows/
│   ├── deploy-surge.yml          # Surge Worker 自动校验与部署
│   ├── deploy-qx.yml             # Quantumult X Worker 自动校验与部署
│   ├── deploy-loon.yml           # Loon Worker 自动校验与部署
│   └── deploy-clash.yml          # Clash 配置校验与发布
├── Surge/
│   ├── Configs/Surge-Family.conf # Surge 脱敏配置模板
│   ├── Worker/                   # Surge 独立 Cloudflare Worker 工程与文档
│   ├── Modules/                  # Surge 模块
│   ├── Rules/                    # Surge 规则
│   └── Scripts/                  # Surge 脚本
├── QuantumultX/
│   ├── Config/QuantumultX.conf   # Quantumult X 脱敏配置模板
│   ├── Worker/                   # Quantumult X 独立 Cloudflare Worker 工程与文档
│   ├── Modules/                  # QX 模块
│   └── Rules/                    # QX 规则
├── Loon/
│   ├── Config/Loon.conf          # Loon 脱敏配置模板
│   ├── Worker/                   # Loon 独立 Cloudflare Worker 工程与文档
│   ├── Modules/                  # Loon 模块
│   └── Rules/                    # Loon 规则
└── Clash/
    ├── Config/                   # Clash / Mihomo 脱敏模板
    ├── Icons/                    # 策略组图标
    └── README.md                 # Clash 部署文档
```

---

## 各客户端托管方案总览

| 客户端 | 模板路径 | Cloudflare Worker | CI/CD 工作流 | 详细文档 |
| :--- | :--- | :--- | :--- | :--- |
| **Surge** | [Surge/Configs/Surge-Family.conf](./Surge/Configs/Surge-Family.conf) | `surge-family-config` | [deploy-surge.yml](./.github/workflows/deploy-surge.yml) | [Surge/Worker/README.md](./Surge/Worker/README.md) |
| **Quantumult X** | [QuantumultX/Config/QuantumultX.conf](./QuantumultX/Config/QuantumultX.conf) | `qx-family-config` | [deploy-qx.yml](./.github/workflows/deploy-qx.yml) | [QuantumultX/Worker/README.md](./QuantumultX/Worker/README.md) |
| **Loon** | [Loon/Config/Loon.conf](./Loon/Config/Loon.conf) | `loon-family-config` | [deploy-loon.yml](./.github/workflows/deploy-loon.yml) | [Loon/Worker/README.md](./Loon/Worker/README.md) |
| **Clash (Mihomo)** | [Clash/Config/Profiles4KUYVUB.yaml](./Clash/Config/Profiles4KUYVUB.yaml) | 独立发布 Worker | [deploy-clash.yml](./.github/workflows/deploy-clash.yml) | [Clash/README.md](./Clash/README.md) |

---

## 从零部署指南

### 第 1 步：准备 Cloudflare API 凭证

1. **获取 Account ID**：登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → 进入 **Workers & Pages** → 复制右侧栏的 32 位 **Account ID**。
2. **创建 API Token**：打开 [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token** → 使用 **Edit Cloudflare Workers** 模板：
   - **Account Resources**：选择你的账号（`Include -> 你的账号`）
   - **Zone Resources**：选择 `Include -> All zones`（或指定自定义域名）
   - 点击 **Continue to summary → Create Token** 并保存生成的令牌。

### 第 2 步：在 GitHub 仓库配置 Actions Secrets

进入 GitHub 仓库 → **Settings → Secrets and variables → Actions → Repository secrets**，添加：

| Secret 名称 | 说明 |
| :--- | :--- |
| `CLOUDFLARE_ACCOUNT_ID` | 第 1 步获取的 Cloudflare Account ID |
| `CLOUDFLARE_API_TOKEN` | 第 1 步生成的 Edit Cloudflare Workers API Token |

> 如需启用 Clash 工作流，请额外按 [Clash/README.md](./Clash/README.md) 配置 `clash-production` 环境中的发布凭证。

### 第 3 步：触发首次自动部署

进入 GitHub 仓库的 **Actions** 页面，手动运行对应工作流（`Run workflow`），或修改对应模板并推送到 `main` 分支：
- `Deploy Surge Family Worker` → 创建并部署 `surge-family-config`
- `Deploy QuantumultX Worker` → 创建并部署 `qx-family-config`
- `Deploy Loon Worker` → 创建并部署 `loon-family-config`

> 提示：首次创建全新 Worker 时，若 Cloudflare 控制面尚未完成全球传播导致 `/subdomain` 偶发 `10007` 报错，点一次 **Re-run jobs** 即可通过。

### 第 4 步：在 Cloudflare Workers 配置敏感凭证（Secrets）

首次部署成功后，进入 Cloudflare Dashboard → **Workers & Pages → 对应 Worker → Settings → Variables and Secrets**，以 **Secret**（加密类型）逐项录入下方清单；或使用命令行工具批量录入：

```bash
# 以 Surge 为例（QuantumultX / Loon 切换到各自 Worker 目录）
cd Surge/Worker

# 首次登录 Cloudflare（会打开浏览器授权）
npx wrangler login

# 方式 A：单个交互录入（输入时不回显，适合日常更换单个订阅）
npx wrangler secret put SUB_PRIMARY

# 方式 B：批量录入（临时 JSON 放在 /tmp，切勿放进仓库，传完立刻删除）
npx wrangler secret bulk /tmp/secrets.json
rm -f /tmp/secrets.json
```

---

## 各端敏感凭证（Cloudflare Secrets）清单

### 1. Surge（`surge-family-config`，共 18 项）

| Secret 名称 | 用途 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问鉴权令牌（建议 `openssl rand -hex 24` 生成） |
| `SURGE_API_PASSWORD` | `[General]` 中 `external-controller-access` 与 `http-api` 密钥 |
| `US_RESIDENTIAL_HOST` | 住宅 socks5 落地节点 IP / 域名 |
| `US_RESIDENTIAL_PORT` | 住宅 socks5 落地节点端口 |
| `US_RESIDENTIAL_USER` | 住宅 socks5 落地节点用户名 |
| `US_RESIDENTIAL_PASS` | 住宅 socks5 落地节点密码 |
| `ALIYUN_VPN_IP` | 阿里云白名单跳板服务器公网 IP |
| `ALIYUN_VPN_PORT` | 阿里云 `Shadowsocks-2022` 节点端口 |
| `ALIYUN_VPN_PSK` | 阿里云 `Shadowsocks-2022`（`2022-blake3-aes-256-gcm`）Base64 密钥 |
| `ALIYUN_ECS_TEST_IP` | 阿里云测试服务器公网 IP（走 `AliCloud` 策略组） |
| `ALIYUN_ECS_ASR_IP` | 阿里云录制转写服务器公网 IP（走 `AliCloud` 策略组） |
| `ALIYUN_ECS_APP_IP` | 阿里云应用服务器公网 IP（走 `AliCloud` 策略组） |
| `SUB_PRIMARY` | 主力机场 Surge 远程订阅链接 |
| `SUB_BACKUP` | 备用机场 Surge 远程订阅链接 |
| `SUB_DISASTER` | 容灾机场 Surge 远程订阅链接 |
| `SUB_FALLBACK` | 兜底机场 Surge 远程订阅链接（需为 Surge 原生格式，如 `&surge`） |
| `CA_PASSPHRASE` | `[MITM]` 根证书口令 |
| `CA_P12` | `[MITM]` 根证书 PKCS#12 Base64 字符串 |

### 2. Quantumult X（`qx-family-config`，共 5 项）

| Secret 名称 | 用途 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问鉴权令牌（与 Surge 独立） |
| `QX_SUB_PRIMARY` | 主力节点远程订阅链接 |
| `QX_SUB_BACKUP` | 备用节点远程订阅链接 |
| `QX_CA_PASSPHRASE` | `[mitm]` 根证书口令 |
| `QX_CA_P12` | `[mitm]` 根证书 PKCS#12 Base64 字符串 |

### 3. Loon（`loon-family-config`，共 4 项）

| Secret 名称 | 用途 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问鉴权令牌（与 Surge / QX 独立） |
| `LOON_SUB_PRIMARY` | 主力节点远程订阅链接 |
| `LOON_CA_PASSPHRASE` | `[MITM]` 根证书口令 |
| `LOON_CA_P12` | `[MITM]` 根证书 PKCS#12 Base64 字符串 |

### 4. Clash / Mihomo

详见 [Clash/README.md](./Clash/README.md)。

---

## 如何查看、拼接与导入最终托管链接

### 1. 托管链接格式

| 客户端 | 推荐导入链接格式 | 兼容路径 |
| :--- | :--- | :--- |
| **Surge** | `https://<你的Worker域名或自定义域名>/Surge-Family.conf?token=<ACCESS_TOKEN>` | `/Surge-Family.conf`、`/surge.conf`、`/` |
| **Quantumult X** | `https://<你的Worker域名或自定义域名>/QuantumultX.conf?token=<ACCESS_TOKEN>` | `/QuantumultX.conf`、`/qx.conf`、`/` |
| **Loon** | `https://<你的Worker域名或自定义域名>/Loon.conf?token=<ACCESS_TOKEN>` | `/Loon.conf`、`/loon.conf`、`/` |

> 默认 Workers 域名形如 `https://<worker-name>.<你的子域>.workers.dev`，可在 Cloudflare Dashboard → **Workers & Pages → 对应 Worker → Settings → Domains & Routes** 中随时查看。

### 2. 客户端导入与查看方式

- **Surge（Mac / iOS）**：
  - 导入：**切换配置 → 从 URL 下载配置**，弹窗「托管配置范围」建议直接点 **完全托管模式**（首行由 Worker 自动注入 `#!MANAGED-CONFIG ... interval=86400 strict=false`，每 24 小时自动同步）。
  - 查看链接：在 Surge 中右键/查看已导入配置文本，**第 1 行 `#!MANAGED-CONFIG`** 后即为完整链接。
- **Quantumult X（iOS / macOS）**：
  - 导入：**配置文件 → 下载**，粘贴链接覆盖即可。
  - 查看链接：再次打开 **配置文件 → 下载** 通常会保留上次使用的 URL。
- **Loon（iOS / macOS）**：
  - 导入：**配置 → 从 URL 下载配置**，粘贴链接导入；按配置注释在 **DNS** 页面将 DoH 流量模式设为 `RULE`，关闭查询回落和包含系统 DNS，并在 App 内按需设置远程订阅自动更新间隔（如 48 小时）。

### 3. 忘记 `ACCESS_TOKEN` 如何找回 / 重置？

Cloudflare Workers Secrets 写入后**不可明文回看**。如果所有客户端均未保存旧链接：
1. 在终端生成新令牌：`openssl rand -hex 24`；
2. 在 Cloudflare Dashboard（或 `npx wrangler secret put ACCESS_TOKEN`）覆盖该 Worker 的 `ACCESS_TOKEN`；
3. 用新令牌重新拼接链接并导入客户端（旧链接会立刻失效并返回 `404`）。

---

## 运维建议与注意事项

1. **绑定自定义域名（强烈建议）**：`*.workers.dev` 在部分网络环境下可能无法直连更新。可在 Cloudflare Dashboard → 对应 Worker → **Settings → Domains & Routes** 绑定自己的二级域名（例如 `surge.yourdomain.com`），替换托管链接中的域名即可稳定直连更新。
2. **订阅格式匹配**：不同客户端支持的远程订阅格式不同（例如 Surge `policy-path` 需使用原生 Surge 格式 `&surge`，不可直接填 Clash YAML `&clash`）。
3. **CA 证书大小限制**：Cloudflare Workers 单个 Secret 上限为 **5 KB**；常规自签 MITM PKCS#12 证书（3.4～4.3 KB）均在限额内，无需拆分。
4. **策略组防环路**：修改 Surge 策略组时，切勿让空白国家组回退到包含它的父级组（如 `Proxy`），应回退到无环的机场组（如 `主力机场, REJECT`）。
5. **严禁明文入库**：切勿把真实 `ACCESS_TOKEN`、托管链接、`.dev.vars` 或临时 JSON 提交到本仓库；CI 校验脚本会在部署前自动拦截已知敏感字段的硬编码泄漏。

---

## 常见排查速查

| 现象 | 原因与解决方法 |
| :--- | :--- |
| 访问托管链接返回 `404` | `token` 不匹配、缺失，或请求路径不在允许列表内 |
| 访问托管链接返回 `500 Missing Cloudflare Secrets: ...` | 对应名称的 Secret 尚未配置，或刚上传仍在几秒内的全球传播期，稍等重试即可 |
| GitHub Actions 构建失败 | 查看 Actions 日志：常见原因是误写入明文密钥触发防泄密脚本拦截，或重命名了模板文件未同步 `build.mjs` / workflow |
| `wrangler deploy` 会不会清空已有 Secrets？ | 不会，所有工作流均使用 `wrangler deploy --keep-vars`，且 Cloudflare Secrets 与代码部署相互独立 |
