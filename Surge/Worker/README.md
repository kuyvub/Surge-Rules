# Surge 托管配置与 Cloudflare Workers 自动部署指南

本指南记录基于 **GitHub 公开仓库 + GitHub Actions CI/CD + Cloudflare Workers Secrets** 实现 Surge 家庭托管配置自动构建、安全分发与多端同步的完整流程。

---

## 一、整体架构

```text
GitHub 公开仓库 (Surge-Rules)
  ├── Surge/Configs/Surge-Family.conf        # 脱敏配置模板（仅含 {{...}} 占位符，零敏感信息）
  ├── Surge/Worker/                          # Cloudflare Worker 源码与校验构建脚本
  └── .github/workflows/deploy-surge.yml     # 推送 main 自动校验并部署 Worker
            │
            ▼ (git push 自动触发 CI/CD)
Cloudflare Worker (surge-family-config)
  ├── 内置构建好的 Surge 模板
  ├── 运行时校验 ACCESS_TOKEN（常量时间比对，失败返回 404）
  ├── 注入 Cloudflare Workers Secrets（18 项敏感信息）
  └── 首行动态拼接 #!MANAGED-CONFIG + Cache-Control: no-store
            │
            ▼ (HTTPS 自动托管同步，默认每 24 小时)
Surge Mac / iOS 家庭设备
```

---

## 二、仓库关键文件说明

| 路径 | 作用 |
| :--- | :--- |
| [Surge/Configs/Surge-Family.conf](../Configs/Surge-Family.conf) | 公开仓库中的 Surge 配置模板，所有敏感项统一用 `{{...}}` 占位 |
| [Surge/Worker/wrangler.toml](./wrangler.toml) | Worker 名称（`surge-family-config`）、构建钩子与托管参数（`MANAGED_INTERVAL=86400`、`MANAGED_STRICT=false`、`PROFILE_FILENAME=Surge-Family.conf`） |
| [Surge/Worker/scripts/build.mjs](./scripts/build.mjs) | 构建前自动校验：检查 6 个必需段、核对占位符数量、逐行防泄密检查，生成 `src/template.generated.js` |
| [Surge/Worker/src/index.js](./src/index.js) | Worker 入口：Token 鉴权、Secrets 完整性检查、安全替换占位符、注入 `#!MANAGED-CONFIG` |
| [.github/workflows/deploy-surge.yml](../../.github/workflows/deploy-surge.yml) | 监听 `Surge/Configs/Surge-Family.conf` 与 `Surge/Worker/**` 变更，自动校验并执行 `wrangler deploy --keep-vars` |

> 注意：如果后续重命名配置文件，需同步修改 `build.mjs`、`wrangler.toml`、`src/index.js` 和 `deploy-surge.yml` 中的文件名。

---

## 三、GitHub Actions 自动 CI/CD 配置

在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 中配置 2 个 Repository Secrets：

| Secret 名称 | 获取方式 |
| :--- | :--- |
| `CLOUDFLARE_ACCOUNT_ID` | 登录 Cloudflare Dashboard → 左侧 **Workers & Pages** → 右侧栏复制 32 位 **Account ID**（或地址栏中的 32 位字符） |
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard → **My Profile -> API Tokens -> Create Token** → 使用 **Edit Cloudflare Workers** 模板（Account Resources 选账号，Zone Resources 选 All zones） |

配置完成后，每次向 `main` 分支推送模板或 Worker 代码，GitHub Actions 会自动：
1. 运行 `node Surge/Worker/scripts/build.mjs` 校验模板完整性与防泄密；
2. 执行 `wrangler deploy --keep-vars` 发布新版本（保留 Cloudflare 后台已配置的所有 Secrets）。

---

## 四、Cloudflare Workers Secrets 清单与维护

所有敏感信息**仅保存在 Cloudflare Workers Secrets**（切勿写入本仓库），路径：
Cloudflare Dashboard → **Workers & Pages** → **surge-family-config** → **Settings** → **Variables and Secrets**。

共 18 项 Secrets：

| Secret 名称 | 用途说明 |
| :--- | :--- |
| `ACCESS_TOKEN` | 访问 Worker 的随机鉴权令牌（建议 `openssl rand -hex 24` 生成） |
| `SURGE_API_PASSWORD` | `[General]` 中 `external-controller-access` 和 `http-api` 密钥 |
| `US_RESIDENTIAL_HOST` | 住宅代理 `US-Residential` IP 或域名 |
| `US_RESIDENTIAL_PORT` | 住宅代理端口 |
| `US_RESIDENTIAL_USER` | 住宅代理用户名 |
| `US_RESIDENTIAL_PASS` | 住宅代理密码 |
| `ALIYUN_VPN_IP` | 阿里云白名单跳板服务器公网 IP |
| `ALIYUN_VPN_PORT` | 阿里云 `Shadowsocks-2022` 节点端口 |
| `ALIYUN_VPN_PSK` | 阿里云 `Shadowsocks-2022`（`2022-blake3-aes-256-gcm`）32 字节 Base64 密钥 |
| `ALIYUN_ECS_TEST_IP` | 阿里云测试服务器公网 IP（走 `AliCloud` 策略组） |
| `ALIYUN_ECS_ASR_IP` | 阿里云录制转写服务器公网 IP（走 `AliCloud` 策略组） |
| `ALIYUN_ECS_APP_IP` | 阿里云应用服务器公网 IP（走 `AliCloud` 策略组） |
| `SUB_PRIMARY` | 主力机场 Surge 远程订阅链接 |
| `SUB_BACKUP` | 备用机场 Surge 远程订阅链接 |
| `SUB_DISASTER` | 容灾机场 Surge 远程订阅链接 |
| `SUB_FALLBACK` | 兜底机场 Surge 远程订阅链接（**注意必须是 Surge 格式，例如 `&surge`，不能填 `&clash`**） |
| `CA_PASSPHRASE` | `[MITM]` CA 根证书口令 |
| `CA_P12` | `[MITM]` CA 根证书 PKCS#12 Base64 字符串（需在 5 KB 以内） |

### 命令行维护 Secrets（可选）

```bash
cd Surge/Worker

# 首次登录 Cloudflare（浏览器点 Allow）
npx wrangler login

# 修改单个 Secret（例如更换主力机场订阅，输入时不回显）
npx wrangler secret put SUB_PRIMARY

# 批量更新（临时 JSON 放 /tmp，切勿放仓库，传完立刻删除）
npx wrangler secret bulk /tmp/surge-secrets.json
rm -f /tmp/surge-secrets.json
```

---

## 五、如何查看与找回托管链接

### 1. 托管链接标准格式

```text
https://<你的Worker域名或自定义域名>/Surge-Family.conf?token=<ACCESS_TOKEN>
```

- 兼容路径：`/Surge-Family.conf`、`/surge.conf`、`/` 均可访问，推荐使用 `/Surge-Family.conf`（Surge 导入后会自动命名为 `Surge-Family`）。

### 2. 在已导入的 Surge Mac 中查看托管链接

1. **方式一（查看文件首行）**：打开 Surge Mac 主窗口 → 左侧点 **配置** → 找到 `Surge-Family` → 右键选择 **在 Finder 中显示** 或 **在文本编辑器中打开**，文件**第 1 行**即完整托管链接：
   ```ini
   #!MANAGED-CONFIG https://<你的域名>/Surge-Family.conf?token=<ACCESS_TOKEN> interval=86400 strict=false
   ```
2. **方式二（托管配置详情）**：在 Surge Mac 配置列表选中该配置，点击托管配置信息/设置图标，即可查看当前绑定的托管 URL 与上次更新时间。

### 3. 在已导入的 Surge iOS 中查看托管链接

1. 打开 Surge iOS → 点击顶部当前配置名称进入配置列表；
2. 点击该托管配置右侧的 **更多 / 详情（`i` 或 `...`）** → **编辑** 或 **查看文本**；
3. 首行 `#!MANAGED-CONFIG` 后面的地址即为完整托管链接。

### 4. 如果忘记了 `ACCESS_TOKEN` 怎么办？

- **域名**可在 Cloudflare Dashboard → **Workers & Pages -> surge-family-config -> Settings -> Domains & Routes** 中随时查看；
- **`ACCESS_TOKEN`** 属于 Cloudflare 加密 Secret，**后台无法明文回看**。如果所有设备都未保留旧链接：
  1. 在终端重新生成一个随机令牌：`openssl rand -hex 24`；
  2. 在 Cloudflare Dashboard（或 `npx wrangler secret put ACCESS_TOKEN`）覆盖写入新的 `ACCESS_TOKEN`；
  3. 用新 token 拼出新链接，重新导入各设备即可（旧链接会自动失效返回 `404`）。

---

## 六、Surge 客户端导入与日常更新

### 首次导入步骤

- **Surge Mac**：菜单栏 Surge 图标 → **切换配置** → **从 URL 下载配置...** → 粘贴托管链接 → 下载。
- **Surge iOS**：点击顶部配置名 → 右上角 **+** → **从 URL 下载配置** → 粘贴托管链接 → 完成。

### 弹窗「托管配置范围」怎么选？

- 推荐直接点击左下角 **「完全托管模式」**（无需手动勾上面的复选框）。
- 这样 `General`、`Proxy`、`Proxy Group`、`Rule`、`URL Rewrite`、`MITM`（含共享 CA 证书）会全部随 GitHub 自动同步，所有家庭设备保持一致，且不影响你在界面里正常切换节点。
- 仅当某台设备需要本地临时改监听端口或单独抓包时，才保留默认只勾 `Proxy`、`Proxy Group`、`Rule`。

### 日常修改配置流程

1. 修改本地仓库中的 `Surge/Configs/Surge-Family.conf`（切勿填入真实密码/订阅）；
2. `git add` → `git commit` → `git push origin main`；
3. 等待 GitHub Actions（约 20~30 秒）自动构建并部署完成；
4. 在 Surge 中点击该托管配置的 **立即更新**（或等待 24 小时自动同步）。

---

## 七、常见排查速查

| 现象 | 原因与解决方法 |
| :--- | :--- |
| 访问托管链接返回 `404` | `token` 错误、缺失，或请求路径不在允许列表内（检查 `?token=` 与路径 `/Surge-Family.conf`） |
| 访问返回 `500 Missing Cloudflare Secrets: ...` | 对应名称的 Secret 尚未在 Cloudflare 配置，或刚上传仍在几秒内的全球传播期，稍等刷新即可 |
| GitHub Actions 构建失败 | 查看 Actions 日志：常见原因是模板中误填了明文密钥触发防泄密检查，或修改文件名未同步更新 `build.mjs` |
| Surge 报错循环引用（Policy group loop） | 两个策略组互相包含（例如 `Proxy` 包含某空白国家组，而该国家组又回退到 `Proxy`）；空白国家组应回退到 `主力机场, REJECT` 而不是 `Proxy` |
| 兜底订阅节点无法加载 | 确认 `SUB_FALLBACK` 返回的是 Surge 原生格式（如 `&surge`），而非 Clash YAML（`&clash`） |
| 国内直连更新 `*.workers.dev` 偶发超时 | 在 Cloudflare Worker 的 **Settings -> Domains & Routes** 绑定自己的自定义域名，替换托管链接中的域名即可 |
