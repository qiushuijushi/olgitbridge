# Overleaf Git 正式部署

从本地编译好的 `dist/olgitbridge/` 上传整个文件夹。下面按已经上线的 8392 端口 Bridge 编写，也支持首次安装。服务器使用 Linux amd64、Overleaf CE 6.1.2 和 Docker Compose v2。

| 内容 | 固定位置 |
|---|---|
| 服务器配置、离线镜像、本文 | `/data/web/olgitbridge/deploy/` |
| Git 仓库与同步事务 | 原有状态目录，默认 `/data/web/olgitbridge/state/` |
| 备份 | `/data/web/olgitbridge/backups/` |
| 镜像与 Compose 项目 | `olgitbridge:production`、`olgitbridge-prod` |
| Git 地址 | `https://overleaf.ci-lab.net/olgit/项目ID` |

单文件按 **64 MiB**（67,108,864 字节）、项目按当前文件展开合计 **256 MiB**（268,435,456 字节）校验。Bridge 在 clone、pull、push 时都检查内容。Git 请求、响应和 ZIP 下载分别允许 320 MiB，为完整项目及协议开销留出空间。历史特别大的项目可先试 `git clone --depth 1 项目Git地址`。CE 的网页普通上传也限制单文件大小。网页持续编辑产生的项目总量在下一次 Git 同步时校验。

## 1. 上传并安装 Bridge

在 WSL 的 fork 根目录运行：

```bash
scp -r dist/olgitbridge jinghongbin@ci-lab-srv:~/
```

在服务器确认当前挂载和磁盘，选维护时段，等当前 push 和编译结束再切换。全新安装可以跳过现有容器查询。

```bash
c=olgitbridge-prod-olgitbridge-1
docker inspect -f '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' "$c"
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c"
docker exec "$c" node -p 'require("./config").olServer'
df -h /data /
```

备份整个 Bridge 状态目录时先停止 Bridge。若路径与表中默认值不同，使用实际挂载的宿主机路径。已有项目的 CE 文件、MongoDB 等仍按站点原有方案备份。

```bash
cd ~/olgitbridge
sha256sum -c SHA256SUMS
sudo bash install.sh
```

安装器校验镜像和配置，用固定名称覆盖部署文件，并重建 Bridge。旧目录中的 `.env` 和 `docker-compose.override.yml` 会在首次迁移时带入，以后更新保留这两个站点文件。在替换前会核对数据挂载和 Overleaf 地址。若提示不一致，将原实例的 `BRIDGE_STATE_DIR` 和 `OVERLEAF_URL` 写入 `/data/web/olgitbridge/deploy/.env` 后重试。有自定义网络或私有 CA 时，把相应配置保存在 `deploy/docker-compose.override.yml`，自定义挂载使用绝对路径。旧的发行目录可以在新服务验收后归档。以后上传到同一目录并重跑安装命令即可。

## 2. 让 Overleaf 接收 64 MiB 文件

先确认创建 **sharelatex** 的 Compose 文件和当前应用配置路径：

```bash
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' sharelatex
docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}{{range .Mounts}}{{println}}{{.Source}} -> {{.Destination}}{{end}}' sharelatex
docker exec -w /overleaf/services/web sharelatex node -p "require('@overleaf/settings').maxUploadSize"
```

确认 `/var/lib/overleaf` 已持久化。标准 CE 首次接入时输出 `Using settings from /etc/overleaf/settings.js`，随包的 `overleaf/settings-upload.js` 会继承它。升级后显示 `/etc/overleaf/settings-upload.js` 是预期结果。如果首次接入时使用其他自定义文件，保留原挂载，将包装文件的 `require(...)` 指向该文件，并将这项定制保存到你的部署源配置中。

- **Overleaf Toolkit**：在 Toolkit 根目录，若没有 `config/docker-compose.override.yml`，执行下列命令建立固定链接。如果已有该文件，备份后把 `overleaf/compose.override.yml` 中的两个环境变量、两个挂载合并到原有 `sharelatex` 服务中。
- **普通 Compose**：在原 Overleaf 项目的 Compose 命令末组 `-f` 参数中追加 `-f /data/web/olgitbridge/deploy/overleaf/compose.override.yml`，沿用原项目名、所有原配置文件以及环境设置。服务名与 `sharelatex` 不同时先适配服务名。

```bash
# 仅适用于 Toolkit 尚无 override 的首次接入
sudo ln -s /data/web/olgitbridge/deploy/overleaf/compose.override.yml config/docker-compose.override.yml
```

安装器会将配置目录设为 root 所有、权限 0750。普通账号可能看得到上面的软链接，却读不到目标；Toolkit 会跳过它，即使 `config --quiet` 成功也可能用回原配置。使用标准 rootful Docker 并采用软链接时，以同一身份（下面用 sudo）检查和更新，后续重建也使用相同方式。普通 Compose 使用原项目名、原部署命令和全部配置文件，额外加载上述 override。

```bash
sudo bin/docker-compose ps -q sharelatex
sudo bin/docker-compose config | grep -E 'OVERLEAF_CONFIG:|MAX_FILE_UPLOAD_SIZE:|settings-upload\.js|upload-size\.conf'
```

确认第一条对应当前 `docker inspect -f '{{.Id}}' sharelatex` 的容器，第二条中有 `/etc/overleaf/settings-upload.js`、`67108864` 和两个只读挂载的目标路径。若缺项，先检查 Toolkit 根目录和 `config/docker-compose.override.yml`。已有自定义 override 时，保留原内容并合并包中对应的设置。确认后在维护窗口执行以下命令，网页会短暂断开，MongoDB 和 Redis 可以继续运行。

```bash
sudo bin/docker-compose up -d --no-deps --no-build --pull never --force-recreate sharelatex
```

配置同时覆盖网页应用、CE 内部 Nginx 和 **history-v1**。网页的 multipart 解析器在“等于限值”时触发拒绝，故应用设为 **67108865**；历史服务 `MAX_FILE_UPLOAD_SIZE` 设为 **67108864**；CE 内部 Nginx 对单文件表单请求放行 **80m**。

## 3. 让外层 Nginx 代理 Git 和网页上传

在现有 `overleaf.ci-lab.net` 的 HTTPS **server 块内部**放一行：

```nginx
include /data/web/olgitbridge/deploy/nginx/git.conf;
```

用这行替换旧的 `location ^~ /olgit/` 和同一 server 块里的 `client_max_body_size`，保留现有网页代理、证书、WebSocket 配置。若网页的 `location /` 或上传路径单独设置了更小的请求体上限，应删去该指令以继承 **80m**。随包的 Git location 使用 **320m** 并保留 `proxy_pass` 末尾的斜杠。此示例对应 Nginx 运行在 Bridge 宿主机上；代理在其他主机或容器时，需让它读到该配置、并将后端改为它能访问的私有地址。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## 4. 核对并验收

```bash
docker exec olgitbridge-prod-olgitbridge-1 node -p 'require("./src/files").limits'
docker exec -w /overleaf/services/web sharelatex node -p "require('@overleaf/settings').maxUploadSize"
docker exec -w /overleaf/services/history-v1 sharelatex node -p "require('config').get('maxFileUploadSize')"
docker exec sharelatex sh -c "nginx -T 2>&1 | grep -E 'upload-size.conf|client_max_body_size'"
curl -sS -D - -o /dev/null 'https://overleaf.ci-lab.net/olgit/000000000000000000000000/info/refs?service=git-upload-pack'
```

Bridge 应显示 `file: 67108864`、`total: 268435456`、`rpc: 335544320`。后两项应用配置应分别输出 `67108865` 和 `67108864`。内部 Nginx 可以同时显示全局 `50m` 和网页站点的 `80m`。未带凭据的 Git 探测应返回 401 和 `Basic realm="olgitbridge"`。实际验收用专用项目：克隆两个工作副本，从一份提交并推送大于 50 MiB、至多 64 MiB 的附件，再从另一份 pull，并从网页下载确认内容。

## 后续覆盖、空间和回退

本地已使用真实 CE 6.1.2、history-v1 和 HTTPS 代理验证：普通用户一次 push 256 MiB 项目成功，第二份工作副本 pull、重新 clone 和网页 ZIP 的逐文件 SHA-256 均一致。网页上传 64 MiB 附件后也能用 Git pull 取回；单文件或 Git 项目总量多 1 字节时，超限写入被拒绝。

- **更新**：每次复用第 1 步的上传、校验和安装命令。若更新了 CE 文件或环境变量，再执行第 2 步的 CE 重建；更新了外层 Nginx 文件则检查并重载。第一次配置好的固定路径可以沿用。
- **空间**：项目大小是当前快照的上限。Git 保留历史版本，大附件反复替换及保存备份都可能让磁盘占用增长。`sudo du -xh --max-depth=1 /data/web/olgitbridge/state` 可查看仓库和事务占用，`sudo df -hT "$(docker info -f '{{.DockerRootDir}}')"` 可查看镜像与日志所在盘。大项目同时同步也会占用内存，可用 `docker stats olgitbridge-prod-olgitbridge-1` 观察。
- **配置回退**：替换在用 Bridge 时，安装器将原镜像标记为 `olgitbridge:previous`，上一份 Compose 及其相关配置保存在 `backups/config-previous.tar.gz`。若新版尚未接收写入，可在维护窗口停止 Bridge，将备份解包到固定部署目录，把 `olgitbridge:previous` 重新标记为 `olgitbridge:production`，用恢复的 Compose 和原项目名重建。旧 Compose 若引用原镜像标签，请保留该标签。恢复首次迁移前的 CE 和外层 Nginx 时，同时恢复这两个服务各自备份的站点配置。
- **数据恢复**：若已接收新写入，先保存整个现有状态并对照网页、Git 提交和 `transactions/`，再决定是否恢复备份。CE 的网页 ZIP 和 Git 最近一次公开提交可能处于一次未完成写入的两侧。
