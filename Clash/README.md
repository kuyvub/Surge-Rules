# KUYVUB Clash 自部署与 GitHub Actions 自动发布

**KUYVUB 订阅链接格式**

```text
https://profiles4kuyvub.kuyvub.workers.dev/s/<订阅ID>
```

这份笔记记录 `kuyvub/Surge-Rules` 的 KUYVUB Clash/Mihomo 生产订阅。日常在本地修改 `Clash/Config/Profiles4KUYVUB.yaml`，推送到 `main`，GitHub Actions 会把配置发布到 `profiles4kuyvub` Worker。旧域名 `mihomo-2yaml.kuyvub.workers.dev` 通过 service binding 转发到同一个 Worker，FLClash 和 Clash Verge 已有的订阅可以继续刷新。

## 1. 发布链路和文件位置

| 位置 | 用途 |
| --- | --- |
| `/Users/kuyvub/Documents/Project/Surge-Rules` | 本地 Git 仓库 |
| `Clash/Config/Profiles4KUYVUB.yaml` | KUYVUB 生产配置。维护策略组、顺序、规则、DNS、代理提供者和图标引用 |
| `Clash/Config/Profiles.template.yaml` | 通用模板。生产工作流读取上面的 KUYVUB 文件 |
| `Clash/Icons/*.png` | 策略组用的公开 PNG。YAML 通过 GitHub Raw 引用 |
| `.github/workflows/deploy-clash.yml` | 工作流 `Deploy KUYVUB Clash config` |
| `clash-production` | GitHub 生产环境，仅从 `main` 发布 |
| `profiles4kuyvub` | Cloudflare Workers & Pages 里的生产 Worker |
| `mihomo-2yaml` | 旧域名的转发 Worker，通过 `KUYVUB_WORKER` 绑定访问生产 Worker |
| `SUBS` | Worker 的 Workers KV 绑定变量，指向保存托管记录的 KV 命名空间 |

仓库和工作流入口见 [Surge-Rules](https://github.com/kuyvub/Surge-Rules) · [KUYVUB YAML](https://github.com/kuyvub/Surge-Rules/blob/main/Clash/Config/Profiles4KUYVUB.yaml) · [发布工作流](https://github.com/kuyvub/Surge-Rules/blob/main/.github/workflows/deploy-clash.yml) · [运行记录](https://github.com/kuyvub/Surge-Rules/actions/workflows/deploy-clash.yml)。

GitHub Actions 先校验 YAML 和凭证占位符，再调用 Worker 的 `PUT /ci/kuyvub/publish`。Worker 校验发布令牌和订阅 ID，通过 `SUBS` 更新同一个 KV 键。客户端访问 `GET /s/<订阅ID>` 时，Worker 才从自己的变量填入凭证并返回完整 YAML。

## 2. 第一次配置或恢复生产 Worker

1. 打开 Cloudflare → **Workers & Pages** → **profiles4kuyvub**，核对生产域名为 `profiles4kuyvub.kuyvub.workers.dev`。
2. 在 Worker 的 **Bindings** 核对类型为 **KV Namespace**、变量名为 `SUBS`。恢复原链接时，选回原来的 KV 命名空间。KV 里原订阅 ID 对应的记录应含 `managedProfile: "kuyvub-v1"` 和 `baseYaml`。
3. 在 **Settings → Variables and Secrets** 设置下表中的绑定。修改后确认保存到了生产 Worker。
4. 需要重建时，按 [Worker 重建指南](Worker/README.md) 部署仓库中的源码。它提供 `/s/<订阅ID>` 和 `/ci/kuyvub/publish`。部署时填入原订阅 ID 的 SHA-256 绑定 `KUYVUB_PROFILE_HASH`，并设置 `SUBSCRIPTION_ALLOWED_HOSTS`，让 Worker 能安全拉取备用源。
5. 回到客户端确认原订阅能更新，再从 GitHub 手动运行一次发布。

Cloudflare 入口和文档见 [Workers & Pages](https://dash.cloudflare.com/) · [Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Workers KV](https://developers.cloudflare.com/kv/)。

| Cloudflare 绑定名 | 值 |
| --- | --- |
| `MAIN_SUBSCRIPTION_URL` | 主力机场的 Mihomo/Clash 订阅 URL |
| `BACKUP_SUBSCRIPTION_URL` | 备用机场的 Mihomo/Clash 订阅 URL |
| `RESIDENTIAL_IP` | 住宅 SOCKS5 的 IP |
| `RESIDENTIAL_PORT` | 端口，十进制数字，范围 1–65535 |
| `RESIDENTIAL_USERNAME` | 住宅 SOCKS5 用户名 |
| `RESIDENTIAL_PASSWORD` | 住宅 SOCKS5 密码 |
| `KUYVUB_CI_PUBLISH_TOKEN` | 与 GitHub 的 `CLOUDFLARE_PUBLISH_TOKEN` 相同的发布令牌，64 位小写十六进制 |

需要重新设置发布令牌时，可用 `openssl rand -hex 32` 生成新值，然后同时更新 Cloudflare 和 GitHub 的 Secret。两端任意一处保存了不同的值，发布请求都会鉴权失败。

## 3. 第一次配置或恢复 GitHub Actions

1. 登录 GitHub 主号 **kuyvub**，进入 **Surge-Rules → Settings → Environments → clash-production**。
2. 在环境的 **Deployment branches and tags** 核对允许发布的分支包含 `main`。在 **Environment secrets** 添加或核对下面两项。
3. 打开仓库 **Actions → Deploy KUYVUB Clash config → Run workflow**，选 `main`，运行一次并检查两步均为绿色。

| GitHub Secret | 值 |
| --- | --- |
| `CLOUDFLARE_PUBLISH_TOKEN` | Cloudflare 里 `KUYVUB_CI_PUBLISH_TOKEN` 的同一个值。这个令牌由 Worker 校验 |
| `KUYVUB_SUBSCRIPTION_ID` | 原订阅链接里 `/s/` 后面的 32 位小写十六进制 ID |

工作流使用 GitHub 环境里的两个 Secret 调用已部署的 Worker。Cloudflare 的 **构建 → Git 存储库** 和 **外部 CI/CD 的 API 令牌** 可以留空。真实订阅 URL、住宅凭证、发布令牌和完整原订阅链接只存私有位置。公开提交中保留 `@@KUYVUB_...@@` 占位符。[GitHub Environments 文档](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

## 4. 日常修改和自动发布

从本地仓库维护 KUYVUB。先检查工作区，避免把其他改动一并提交。

```bash
cd /Users/kuyvub/Documents/Project/Surge-Rules
git switch main
git status --short
git pull --ff-only origin main
# 修改 Clash/Config/Profiles4KUYVUB.yaml
git diff --check
git diff -- Clash/Config/Profiles4KUYVUB.yaml
git add -- Clash/Config/Profiles4KUYVUB.yaml
git commit -m "Update KUYVUB Clash profile"
git push origin main
```

- 直接提交或合并到 `main`，并改动生产 YAML 或工作流文件，GitHub 就会自动运行发布。只改通用模板或图标文件时，若需要刷新生产配置，可在同次提交更新生产 YAML 中对应的图标引用，或手动运行工作流。
- 配置里 `主力订阅`、`备用订阅`、`住宅落地节点` 是提供者名称。改提供者、策略组或规则集的名字时，全局查找旧名字，核对 `use`、`proxies`、默认选项、拨号前置、DNS 策略和路由规则里的引用。提供者名称还需要与工作流校验及 Worker 用到的键一致。
- 更换机场订阅或住宅凭证时，直接在生产 Worker 的 **Variables and Secrets** 改对应值。Worker 在响应订阅请求时读取新值。同一个 `/s/` 链接可以继续用。
- 有需要可以手动重发当前 `main`。命令是 `gh workflow run deploy-clash.yml --repo kuyvub/Surge-Rules --ref main`。网页版本在 [Actions 运行记录](https://github.com/kuyvub/Surge-Rules/actions/workflows/deploy-clash.yml)。

## 5. 到哪里看订阅链接

新订阅入口为 `https://profiles4kuyvub.kuyvub.workers.dev/s/<原订阅ID>`。订阅 ID 沿用现有记录。完整链接从 FLClash 或 Clash Verge 的现有订阅记录复制，也可在 Obsidian 的 个人 Obsidian 笔记《Limbopro2Yaml Mihomo 内核订阅转换》 找 KUYVUB 那条私有记录。

在工作流里看到成功后，保留客户端里的原 URL，点击订阅的 **更新**。生成或导入新 URL 会建立另一条客户端记录。日常发布是更新原 KV 记录，所以无需为新配置重新创建订阅。

## 6. 发布后验证

1. 打开本次 commit 对应的 [Actions 运行记录](https://github.com/kuyvub/Surge-Rules/actions/workflows/deploy-clash.yml)。确认 `Validate template and prepare KV record` 和 `Publish KUYVUB subscription through Cloudflare Worker` 成功。
2. 在 FLClash 或 Clash Verge 刷新原订阅。先看本次改动的策略组、图标或规则，再到代理提供者页面检查 `主力订阅`、`备用订阅` 能加载，并打开「备用机场」确认有实际节点可选。
3. 可以用 Mihomo 验证从原链接下载的 YAML。用 Bash 运行以下命令，输入的完整 URL 和拿到的 YAML 都不会打印到屏幕，临时文件会在命令退出后清理。

```bash
(
  umask 077
  tmp_dir=$(mktemp -d)
  trap 'rm -rf "$tmp_dir"' EXIT
  read -rsp '粘贴原订阅链接：' sub_url
  printf '\n'
  [[ "$sub_url" =~ ^https://(profiles4kuyvub|mihomo-2yaml)\.kuyvub\.workers\.dev/s/[0-9a-f]{32}$ ]] || exit 1
  printf 'url = "%s"\n' "$sub_url" |
    curl -q --config - --fail --silent --show-error --max-time 20 \
      --user-agent 'Mihomo' --output "$tmp_dir/live.yaml" || exit 1
  unset sub_url
  if mihomo -t -d "$tmp_dir" -f "$tmp_dir/live.yaml" >"$tmp_dir/test.log" 2>&1; then
    printf 'Mihomo 配置校验通过\n'
  else
    printf 'Mihomo 配置校验失败，请在本机检查规则或 Geo 数据文件\n' >&2
    exit 1
  fi
)
```

## 7. 出错时怎么查

| 现象 | 检查 |
| --- | --- |
| 推送后 Actions 没运行 | 核对是否推到 `main`，以及 commit 是否改到生产 YAML 或工作流路径 |
| YAML 校验失败 | 看报错的占位符或提供者名。6 个占位符都应保留，各出现一次。核对工作流校验与 YAML 的提供者名称 |
| 发布接口返回 `401` | 对照两端的发布令牌，以及 GitHub Secret 是否存进 `clash-production` |
| 发布接口返回 `404` | 核对生产 Worker 地址、GitHub Secret 里的订阅 ID、Worker 的 ID 校验和原 KV 记录 |
| 客户端原订阅返回 `404`，Worker 根地址能打开 | 按原 ID 在 `SUBS` 绑定的命名空间查找 KV 记录。记录缺失时见第 8 节的恢复步骤 |
| 发布接口返回 `422`，或原链接返回 `503` | 核对六项 Worker 凭证配置、住宅端口类型、YAML 占位值和模板大小 |
| Actions 成功，客户端仍显示旧配置 | 先确认客户端刷新的是原 `/s/` 地址，再检查是不是另一个订阅。KV 更新后可以稍等再刷新 |
| 备用机场或某个备用地区只显示 `REJECT` | 先看 `备用订阅` 的下载状态和节点总数，再检查地区筛选是否匹配。旧 Worker 的启动缓存曾按旧提供者名写入，改名后要核对实际下发的 `备用订阅` 是否包含 `payload`。缺少快照时，客户端首启依赖备用源能直接下载 |
| 图标显示成旧版 | 核对原订阅里的图标 URL。复用同一张图的路径时可更新查询参数，让客户端重新下载 |

需要恢复已发布的 YAML 时，可在 Git 中撤回对应配置提交并推送 `main`，再看最新 Actions 和原订阅。若只是 Worker 的绑定或代码改错，在 Cloudflare 恢复正确生产绑定或选用此前可用的 Worker 版本，然后核对原链接。

## 8. 2026-12-10 原订阅 404 的排查与恢复

### 404 原因

Worker 根地址返回 HTTP 200，但用 Mihomo、FLClash 和 Clash Verge 的客户端标识访问原订阅都返回 HTTP 404，响应正文为 `Subscription expired or does not exist`。Cloudflare 生产 Worker 的 `SUBS` 绑定仍指向 `CONFIG_KV`。在该命名空间按原订阅 ID 搜索，确实查不到对应记录。缺失的 KV 记录是这次 404 的直接原因。

2yaml 删除历史记录时会根据记录的订阅 URL 对对应的 Worker 发出 `DELETE /delete/<订阅ID>`。当时 Worker 的删除入口会直接删除相应的 KV 条目。这个行为可以解释事故现象，现有记录无法确认触发删除的具体操作。

### 按原 ID 恢复订阅

1. 从客户端保存的原链接或 Obsidian 私有记录取出 `/s/` 后的原 ID。保留客户端的原 URL。
2. 到 Cloudflare → **Workers & Pages** → **profiles4kuyvub** → **Settings → Bindings**，顺着 `SUBS` 的绑定进入 `CONFIG_KV`，用完整原 ID 搜索。只有记录确实缺失时才添加。
3. 用 GitHub `main` 上的生产 YAML 生成 KV 值。以下命令在 `Surge-Rules` 仓库根目录执行，将结果写到本机临时文件：

   ```bash
   git fetch origin main
   tmp_record=$(mktemp)
   git show origin/main:Clash/Config/Profiles4KUYVUB.yaml |
     ruby -rjson -e 'puts JSON.generate(managedProfile: "kuyvub-v1", baseYaml: STDIN.read)' > "$tmp_record"
   printf 'KV 值文件：%s\n' "$tmp_record"
   ```

   JSON 中的 `baseYaml` 使用带占位符的仓库 YAML。机场和住宅凭证由 Worker 在客户端拉取时填写。

4. 在 `CONFIG_KV` 的 **KV 对 → 添加条目** 中，键填原 ID，值粘贴上一步生成的完整 JSON。保存为无过期时间的记录。粘贴完成后可以删除临时文件。
5. GitHub → **Actions → Deploy KUYVUB Clash config → Run workflow**，选 `main` 并运行。工作流要求原 ID 下已有 `managedProfile: "kuyvub-v1"` 的记录，补回记录后才能按原 ID 发布。
6. 用 FLClash 或 Clash Verge 刷新原订阅，并核对新配置和备用机场。在这次恢复中，原链接重新返回 HTTP 200，规则和分组与 `main` 一致，备用机场源返回了 28 个节点。[恢复后发布记录](https://github.com/kuyvub/Surge-Rules/actions/runs/48565378220)

### 生产 Worker 的 2yaml 防误删

在 `DELETE /delete/<订阅ID>` 的处理逻辑中，先计算请求 ID 的 SHA-256，与 Worker 已用于订阅读取和 CI 发布鉴权的 `KUYVUB_PROFILE_HASH` 比较。命中 KUYVUB 时直接返回 HTTP `409`，在调用 `env.SUBS.delete(id)` 之前结束请求。其它 2yaml 托管记录继续走原删除逻辑。

```js
const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
const hash = Array.from(new Uint8Array(digest), byte =>
  byte.toString(16).padStart(2, "0")).join("");
if (hash === KUYVUB_PROFILE_HASH) {
  return jsonError("KUYVUB managed subscription cannot be deleted from 2yaml", 409, corsHeaders);
}
```

2yaml 页面可能仍会移除浏览器里的历史项。云端删除是否成功以 Worker 响应和原链接能否下载为准。这项保护覆盖 2yaml 的 Worker 删除入口，Cloudflare 控制台直接管理 KV 的权限仍然有效。

Cloudflare 生产版本 `75cf8e7f` 已接管全部流量。模拟测试验证受保护 ID 的请求返回 `409` 且未执行 KV 删除。上线后重新运行 GitHub Actions 成功，使用三种客户端标识拉取原链接都返回 HTTP 200。[防误删上线后发布记录](https://github.com/kuyvub/Surge-Rules/actions/runs/48570922672)
