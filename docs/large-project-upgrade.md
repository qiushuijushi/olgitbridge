# 已上线的 Bridge 升级到单文件 128 MiB、项目 1 GiB

本次只更新 Bridge。新镜像为 `olgitbridge:ce612-f412764`，沿用原 Compose 项目 `olgitbridge-prod`、8392 端口和原数据目录。服务器无需联网拉取镜像。

## 1. 在服务器上查实际挂载和剩余空间

```bash
c=olgitbridge-prod-olgitbridge-1
docker inspect --format '{{range .Mounts}}{{println .Type .Source "->" .Destination}}{{end}}' "$c"
state=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/olgitbridge/data"}}{{.Source}}{{end}}{{end}}' "$c")
if [ -n "$state" ]; then
  sudo findmnt -T "$state" -o SOURCE,TARGET,FSTYPE
  sudo df -hT "$state"
  sudo du -xh --max-depth=1 "$state" | sort -h
fi
docker_root=$(docker info --format '{{.DockerRootDir}}')
sudo df -hT "$docker_root"
free -h
```

按默认部署，宿主机的 `/data/web/olgitbridge/state` 映射到容器的 `/var/olgitbridge/data`。其中 `repos/` 是 Git 仓库和历史，`transactions/` 是同步事务。Docker 镜像和容器日志占用 Docker 数据目录所在的盘。要看 Overleaf 本身的数据位置，可以运行 `docker inspect --format '{{.Name}}{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' sharelatex mongo`。

项目上限按当前版本的文件内容计算。启用时不会预分配 1 GiB，旧版 PPT、其他 Git 历史、暂存事务和备份都可能继续增加磁盘占用。用 `sudo du -sh /data/web/olgitbridge/backups` 单独查看已有备份。

## 2. 上传和校验离线包

在本地 WSL 的 fork 根目录执行，将 SSH 地址换成平时使用的登录地址。

```bash
scp -r dist/ce612-f412764 jinghongbin@ci-lab-srv:~/
```

在服务器上用接收文件的账号执行：

```bash
cd ~/ce612-f412764
sha256sum -c SHA256SUMS
new=/data/web/olgitbridge/releases/ce612-f412764
sudo install -d -m 0750 "$new"
sudo install -m 0640 SHA256SUMS docker-compose.yml UPGRADE.md olgitbridge-ce612-f412764.tar.gz "$new/"
```

## 3. 核对配置，再切换容器

以下命令在同一个 root Bash 会话中运行。先导入镜像、核对挂载，并从旧发行目录带入已有的 `.env`。如果旧版定制过网络、证书挂载或端口，也应将这些配置合并到新版 Compose 后再切换。

```bash
sudo -i
set -euo pipefail
c=olgitbridge-prod-olgitbridge-1
new=/data/web/olgitbridge/releases/ce612-f412764
old=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")
state=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/olgitbridge/data"}}{{.Source}}{{end}}{{end}}' "$c")
url=$(docker exec "$c" node -p 'require("./config").olServer')
cd "$new"
sha256sum -c SHA256SUMS
docker load -i olgitbridge-ce612-f412764.tar.gz
if [ -f "$old/.env" ] && [ ! -e .env ]; then install -m 0600 "$old/.env" .env; fi

docker-compose -p olgitbridge-prod config --format json | python3 -c '
import json, sys
svc = json.load(sys.stdin)["services"]["olgitbridge"]
vol = next(v for v in svc["volumes"] if v["target"] == "/var/olgitbridge/data")
if vol["type"] != "bind" or vol["source"] != sys.argv[1] or svc["environment"]["OVERLEAF_URL"] != sys.argv[2]:
    sys.exit("Mount or upstream differs: check BRIDGE_STATE_DIR and OVERLEAF_URL in .env")
print("Verified state mount and Overleaf URL")
' "$state" "$url"
```

如果核对失败，在新发行目录的 `.env` 修正 `BRIDGE_STATE_DIR`、`OVERLEAF_URL` 后重新核对。确认有足够空间存放备份，暂停新的 Git 操作，等当前 push 结束。下面会停止 Bridge、备份状态，再启动新版。

```bash
test -d "$state/repos"
test -f "$old/docker-compose.yml"
docker stop -t 960 "$c"
umask 077
install -d -m 0700 /data/web/olgitbridge/backups
backup=/data/web/olgitbridge/backups/pre-f412764-$(date +%Y%m%d-%H%M%S).tar.gz
tar -C "$(dirname "$state")" -czf "$backup" "$(basename "$state")"
gzip -t "$backup"
docker-compose -p olgitbridge-prod up -d --no-build --pull never olgitbridge
docker exec "$c" node -p 'require("./src/files").limits'
docker inspect -f '{{.Config.Image}}{{range .Mounts}}{{println " " .Source "->" .Destination}}{{end}}' "$c"
```

默认应看到 `file: 134217728`、`total: 1073741824`，以及升级前相同的宿主机目录。用有项目权限的账号重新克隆之前含大文件的项目。维护期间可用 `docker stats "$c"` 与 `free -h` 观察内存，`df -h "$state"` 查看磁盘。

## 4. 以后怎样调大小

在新版发行目录的 `.env` 中设置以下两项，单位是 MiB。新镜像和 Compose 已采用下列默认值，首次安装可省略。

```dotenv
BRIDGE_MAX_FILE_MIB=128
BRIDGE_MAX_PROJECT_MIB=1024
```

修改后，在该目录重新运行 `docker-compose -p olgitbridge-prod up -d --no-build --pull never olgitbridge` 并检查容器中的 `limits`。两个值应为正整数，单文件上限应小于等于项目上限。

- **克隆**会读取 Overleaf 导出的 ZIP。默认允许展开 1024 MiB，ZIP 下载和 Git 下载响应各留 64 MiB 余量。完整历史若超过 1088 MiB，可先用 `git clone --depth 1 项目Git地址` 获取当前版本。
- **推送**时 Bridge 的请求体上限取 128 MiB 与“单文件上限 + 32 MiB”中的较大值，默认 **160 MiB**。若需接收超过 128 MiB 的 Git 请求，将对外 Nginx 的 `location ^~ /olgit/` 中的 `client_max_body_size` 改为 `160m`，执行 `sudo nginx -t && sudo systemctl reload nginx`。仅克隆时可保留原设置。
- **推送中的单文件上传**还要通过 Overleaf 自己的网页上传接口。用下面两条命令分别查看 CE 内部 Nginx 的请求体限制和应用的单文件限制（字节）。本地同版 CE 分别为 `50m` 和 `52428800`。若要从 Git 写回 128 MiB 新文件，需让 Overleaf 的上传路径也能接收这个大小及 multipart 开销。应在 CE 的持久化部署配置中调整 `settings.maxUploadSize`、内部 Nginx 模板及通往 CE 上传接口的反代，再用普通项目验证。这些设置也会影响网页上传。

  ```bash
  docker exec sharelatex sh -c 'nginx -T 2>&1 | grep client_max_body_size'
  docker exec -w /overleaf/services/web sharelatex node -p "require('@overleaf/settings').maxUploadSize"
  ```
- **内存和并发**：Bridge 在内存中处理 ZIP 和 Git 数据。本版本同时处理最多两个 Git 请求，额外请求返回 503，可稍后重试。机器上还运行其他服务时，应以大项目操作期间的可用内存和交换空间判断余量。

本地边界测试使用原生 Git 和模拟 CE 接口克隆 8 个各 128 MiB 的二进制文件，全部 SHA-256 一致。一次完整克隆时，包含客户端、Bridge、模拟上游和文件缓存的整组测试进程峰值约 6.55 GiB。此数值供观察资源时参考，不能作为生产容器的固定内存配额。

### 回退

若备份或切换失败，旧容器仍存在且尚未被替换时，可用 `docker start olgitbridge-prod-olgitbridge-1` 恢复。若新版已替换旧容器，在旧发行目录执行 `docker-compose -p olgitbridge-prod up -d --no-build --pull never olgitbridge` 可切回旧镜像。旧镜像仍受 32 MiB / 128 MiB 限制。若已接受新写入，先保留当前状态并核对 Overleaf 内容、Git 提交和事务，再决定是否恢复维护前的备份。
