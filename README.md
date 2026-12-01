# olgitbridge

项目克隆方法和使用注意见[《用 Git 克隆 Overleaf 项目》](docs/user-guide.md)。

olgitbridge 为 Overleaf Community Edition 6.1.2 提供 Git smart HTTP 服务。用户用自己的 Overleaf 邮箱和密码执行 `git clone`、`git pull` 和 `git push`。Bridge 通过 Overleaf 的 Web API 和 Socket.IO 同步文件。项目基于 [chazeon/olgitbridge](https://github.com/chazeon/olgitbridge)，使用 [AGPL-3.0-only](LICENSE) 许可。

## 正式部署

已上线的 8392 端口实例请按[升级与磁盘检查步骤](docs/large-project-upgrade.md)操作。全新安装按下文执行。

需要将大文件从 Git 推回网页时，参照[CE 6.1.2 的 128 MiB 上传配置](deploy/ce612-upload/README.md)调整 Overleaf 上传接口。

本版镜像为 `olgitbridge:ce612-f412764`（Linux amd64）。默认支持单文件 128 MiB、项目展开后 1 GiB，镜像 ID 为 `sha256:71ecb7cc9938a1c22f6a9e7dadf743eeab1a5775b62c79cebb345a0b82a8a65e`。下表是本文命令使用的布局。

| 用途 | 位置 |
|---|---|
| 用户访问的 Git 地址 | `https://overleaf.ci-lab.net/olgit/<项目ID>` |
| Bridge 访问的 Overleaf 地址 | `https://overleaf.ci-lab.net`，可通过 `OVERLEAF_URL` 配置 |
| 宿主机监听 | `127.0.0.1:8392`，容器内监听 `5000` |
| 版本文件 | `/data/web/olgitbridge/releases/ce612-f412764/` |
| 持久化仓库与事务 | `/data/web/olgitbridge/state/`，容器内为 `/var/olgitbridge/data` |
| Compose 项目名 | `olgitbridge-prod` |

### 1. 准备离线部署包

本地已生成的部署包位于 `dist/ce612-f412764/`。请一起传输镜像包、`docker-compose.yml`、离线升级说明 `UPGRADE.md` 和 `SHA256SUMS`。已生成镜像包的 SHA-256 为 `fa6dfde700e33bfa29a803ac067869cb62d150e3699629129c70e73433397c2c`。有此目录时直接执行本节的上传命令。仅从 Git 克隆源码时，可在有网络、装有 Docker 的 WSL 中从仓库根目录执行以下构建命令。

```bash
set -euo pipefail
release=ce612-f412764
image="olgitbridge:$release"
out="dist/$release"
mkdir -p "$out"
git archive f412764 | docker build --platform linux/amd64 -t "$image" -
docker run --rm --network none -e HOME=/tmp \
  -v "$PWD/test:/var/olgitbridge/test:ro" --entrypoint npm "$image" test
docker save "$image" | gzip -1 > "$out/olgitbridge-$release.tar.gz.partial"
mv "$out/olgitbridge-$release.tar.gz.partial" "$out/olgitbridge-$release.tar.gz"
cp docker-compose.yml "$out/"
cp docs/large-project-upgrade.md "$out/UPGRADE.md"
(cd "$out" && sha256sum "olgitbridge-$release.tar.gz" docker-compose.yml UPGRADE.md > SHA256SUMS)
docker image inspect --format '{{.Id}}' "$image"
```

自行构建时记下最后输出的镜像 ID，供服务器导入后核对。重新构建可能产生不同的 ID。上传示例中的 `SSH_TARGET` 换成实际的 SSH 用户和服务器地址。

```bash
cd dist/ce612-f412764
sha256sum -c SHA256SUMS
SSH_TARGET='用户名@服务器地址'
ssh "$SSH_TARGET" 'mkdir -p ~/olgitbridge-upload/ce612-f412764'
scp SHA256SUMS docker-compose.yml UPGRADE.md olgitbridge-ce612-f412764.tar.gz \
  "${SSH_TARGET}:olgitbridge-upload/ce612-f412764/"
```

### 2. 在服务器安装并导入镜像

先以接收文件的 SSH 用户执行下列命令。实验室服务器使用独立的 `docker-compose` 命令。

```bash
cd ~/olgitbridge-upload/ce612-f412764
sha256sum -c SHA256SUMS
dest=/data/web/olgitbridge/releases/ce612-f412764
sudo install -d -m 0750 "$dest"
sudo install -m 0640 SHA256SUMS docker-compose.yml UPGRADE.md olgitbridge-ce612-f412764.tar.gz "$dest/"
```

以下服务器管理命令在同一个 root Bash 会话中执行。

```bash
sudo -i
set -euo pipefail
umask 077
root=/data/web/olgitbridge
release="$root/releases/ce612-f412764"
state="$root/state"
cd "$release"
sha256sum -c SHA256SUMS
docker load -i olgitbridge-ce612-f412764.tar.gz
docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' olgitbridge:ce612-f412764
docker-compose version
```

核对平台为 `linux/amd64`，镜像 ID 与本地一致。首次安装时创建状态目录；后续升级沿用同一目录。本文使用普通 rootful Docker，Bridge 进程在容器内以 UID/GID `1000:1000` 写入状态。

```bash
if [ ! -e "$state" ]; then install -d -m 0700 -o 1000 -g 1000 "$state"; fi
docker run --rm --network none --read-only --entrypoint sh \
  -v "$state:/var/olgitbridge/data" olgitbridge:ce612-f412764 \
  -ec 'test -r /var/olgitbridge/data && test -w /var/olgitbridge/data'
```

### 3. 从旧 Bridge 切换

全新安装可直接进入第 4 步。若服务器仍运行旧容器 `olgitbridge`（原端口 8391），先通知用户暂停 Git 写入，等正在进行的 push 结束，并核对最后一次 push 的文件已出现在网页。下面的命令针对旧目录含 `docker-compose.yml`、`config.js`、`patches/` 和 `data/` 的部署。先核对实际数据挂载。

```bash
docker inspect olgitbridge --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}'
docker stop olgitbridge
install -d -m 0700 "$root/backups"
backup="$root/backups/legacy-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -C "$root" -czf "$backup" docker-compose.yml config.js patches data
gzip -t "$backup"
```

需要让原有克隆继续 pull/push 时，在新服务第一次访问项目**之前**导入旧裸仓库的 `master` 历史。以下命令适用于旧数据挂在 `$root/data` 且新 `state/repos` 尚未创建的情况。它从原仓库独立复制可达对象，并逐个比较提交 ID。原部署里的空占位仓库会跳过。若已有正式状态或仍有待恢复事务，请使用下文的整目录备份与恢复流程。

```bash
(
  set -e
  test -d "$root/data/repos"
  test ! -e "$state/repos"
  incoming=$(mktemp -d "$state/.import-XXXXXX")
  for src in "$root"/data/repos/*; do
    [ -d "$src" ] || continue
    id=${src##*/}
    [[ $id =~ ^[0-9a-f]{24}$ ]] || { echo "无法识别的仓库目录 $id" >&2; exit 1; }
    test "$(git --git-dir="$src" rev-parse --is-bare-repository)" = true
    refs=$(git --git-dir="$src" for-each-ref --format='%(refname)')
    if [ -z "$refs" ]; then continue; fi
    old=$(git --git-dir="$src" rev-parse --verify refs/heads/master)
    git clone --bare --no-local --single-branch --no-tags --branch master "$src" "$incoming/$id"
    test "$(git --git-dir="$incoming/$id" rev-parse refs/heads/master)" = "$old"
    git --git-dir="$incoming/$id" fsck --connectivity-only
  done
  chown -R 1000:1000 "$incoming"
  mv -T "$incoming" "$state/repos"
)
```

旧版本的工作副本及其他引用保存在旧目录和备份中。新镜像已包含适配代码和 hook，使用部署包内的 Compose 即可。

### 4. 启动服务

```bash
cd "$release"
docker-compose -p olgitbridge-prod config --quiet
docker-compose -p olgitbridge-prod up -d --no-build --pull never
docker-compose -p olgitbridge-prod ps
docker-compose -p olgitbridge-prod logs --tail=30
curl -sS -D - -o /dev/null \
  'http://127.0.0.1:8392/000000000000000000000000/info/refs?service=git-upload-pack'
```

未带凭据的探测应返回 **401** 和 `WWW-Authenticate: Basic realm="olgitbridge"`。它验证 Bridge 已就绪；第 5 步的已认证 Git 请求再验证 Overleaf 登录和项目访问。Compose 已配置 `restart: unless-stopped`、只读根文件系统、日志轮转以及 16 分钟的优雅停止时间。容器应能解析上游域名并信任其 HTTPS 证书。

### 5. 接入 HTTPS 并核验

以下配置使用现有 Overleaf 域名和证书，假定 Nginx 能通过宿主机回环地址访问 Bridge。在该域名现有的 HTTPS `server` 块内添加独立路径，先核对 `/olgit/` 未被其他应用使用。若 TLS 代理在容器或另一台主机上，`127.0.0.1` 指向代理自身，需要按实际拓扑连接 Bridge 的私有入口。

```nginx
location ^~ /olgit/ {
    proxy_pass http://127.0.0.1:8392/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Connection "";
    client_max_body_size 160m;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 960s;
    proxy_send_timeout 960s;
}
```

`proxy_pass` 末尾的斜杠会去掉对外的 `/olgit/` 前缀。仅将 HTTPS 入口提供给用户，防火墙应限制外部直接访问 8392，尤其是使用 Docker 20.10 的主机。有关路径替换和宿主机端口发布行为，可查阅 [Nginx 代理模块](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass)和 [Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)。

在运行 Nginx 的主机上检查并加载配置，然后从客户端用**自己有权限的项目**核验。把 `PROJECT_ID` 换成 Overleaf 网页地址中的 24 位小写十六进制 ID，按 Git 提示输入邮箱和密码。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

```bash
git ls-remote https://overleaf.ci-lab.net/olgit/PROJECT_ID refs/heads/master
git clone https://overleaf.ci-lab.net/olgit/PROJECT_ID paper
cd paper
git pull --ff-only
# 完成正常编辑并提交后
git push origin master
```

已有克隆可用 `git remote set-url origin https://overleaf.ci-lab.net/olgit/PROJECT_ID` 切换入口。迁移项目时先比较远端 `master`、本地历史和网页内容，再恢复团队写入。

## 同步规则

- 读取权限每次请求都向 Overleaf 核验。Owner 和 Editor 可以 push，Viewer 和 Reviewer 可以读取。能读取仓库的用户也能读取已提交的历史，包括后来删除的文件。
- 每次 push 只接受 `master` 的一次快进更新。支持普通文件、二进制文件和多层目录。其他引用、标签、强推、子模块和符号链接会被拒绝。单次最多引入 128 个提交，项目最多 4096 个 ZIP 条目，默认单文件上限 128 MiB、项目展开总量 1024 MiB。默认单次 Git 请求上限 160 MiB，ZIP 下载和 Git 克隆响应上限 1088 MiB。完整 Git 历史也占用传输额度。
- Bridge 回读网页、确认目标内容后才发布 Git 提交。CE 6.1.2 的普通上传和删除接口没有版本条件。如果网页编辑恰好落在最后一次检查与实际写入之间，仍可能被覆盖。团队应错开同一文件的网页编辑与 Git 推送，删除目录前尤其需要协调。
- 过期的 push 应先 fetch/pull 并在本地合并。HTTP 429 表示上游限流，待窗口结束后重试。多文件操作可能跨多个限流窗口，每个 Git 请求总时限为 15 分钟。同时最多处理两个请求，额外请求会返回 503。

## 备份、升级与回滚

维护前暂停新 push 并等待进行中的写入完成。使用当前发行目录的 Compose 停止 Bridge，再备份**整个状态目录**。备份包含项目内容、Git 历史和未完成事务，应限制访问。Overleaf 本身使用其原有备份流程。

```bash
cd /data/web/olgitbridge/releases/ce612-f412764
docker-compose -p olgitbridge-prod stop
umask 077
install -d -m 0700 /data/web/olgitbridge/backups
backup="/data/web/olgitbridge/backups/state-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -C /data/web/olgitbridge -czf "$backup" state
gzip -t "$backup"
# 仅做例行备份时重新启动当前版本
docker-compose -p olgitbridge-prod start
```

升级时，保留原发行目录和镜像，在新发行目录校验、导入镜像，并沿用 `olgitbridge-prod` 及同一状态目录启动。切换后尚未接受新写入时，可停止新版、切回原发行目录和兼容状态重启。如果要返回 8391 上的旧容器，停止新版后执行 `docker start olgitbridge`，恢复切换前的反代配置，再用已有克隆执行 `git ls-remote origin refs/heads/master` 核对提交。已有新写入时，先保存当前状态，并核对网页、Git 提交及未完成事务后再决定恢复哪一版。

需要恢复正式版的整目录备份时，先停止 Bridge。以 root 将已核对的 `state-*.tar.gz` 解包到同一文件系统的空目录，保留其中的 `state/`、原所有者和权限。把当前的 `/data/web/olgitbridge/state` 改名留存，再将解包所得的 `state/` 移到这个路径。用生成该备份时的镜像和 Compose 启动，核对已有克隆的提交及网页内容后再开放写入。恢复 Bridge 备份只影响本机状态，网页上的数据由 Overleaf 保存。

### 项目返回 409 或持续返回 503

1. 保存该项目的网页 ZIP 和本地克隆。在状态目录中检查 `transactions/<id>.pending/transaction.json`。`before` 为原公开提交，`after` 为待确认提交。单个项目的部分写入不会阻塞其他项目。
2. 暂存仓库通过 Git alternates 引用公开仓库的对象。离线检查备份时，将完整状态仍挂在容器的 `/var/olgitbridge/data`，用只读挂载比较 `before`、`after` 和当前网页。需要独立保存待提交历史时，从暂存仓库执行 `git bundle create`，将 bundle 写到单独的备份位置。
3. 若要完成原 push，由有权限的用户将网页内容核对到 `after`，然后再次执行 `git push origin master`。Bridge 确认内容吻合后会发布原目标提交并清理事务。
4. 若网页上有需要保留的并发修改，先备份整个卷和 bundle。管理员停止 Bridge，将该项目的 `.pending` 目录移至状态目录内单独的恢复位置并保留。确认采用网页内容作为基准后再启动，在独立克隆中合并待提交变更并正常推送。

本版已验证角色权限、并发推送、重启、断线、撤权和事务恢复。详见[本地验收记录](docs/ce612-acceptance.md)。
