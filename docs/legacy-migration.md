# 从 8391 上的旧 Bridge 迁移

本页仅用于旧的 8391 独立容器迁移。已运行 8392 正式版的站点直接使用[统一部署手册](../deploy/README.md)。先在 root Bash 中设置 `root=/data/web/olgitbridge` 和 `state="$root/state"`，并创建空状态目录（容器需以 UID/GID 1000 写入）。若服务器仍运行旧容器 `olgitbridge`（原端口 8391），先通知用户暂停 Git 写入，等正在进行的 push 结束，并核对最后一次 push 的文件已出现在网页。下面的命令针对旧目录含 `docker-compose.yml`、`config.js`、`patches/` 和 `data/` 的部署。先核对实际数据挂载。

```bash
docker inspect olgitbridge --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}'
docker stop olgitbridge
install -d -m 0700 "$root/backups"
backup="$root/backups/legacy-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -C "$root" -czf "$backup" docker-compose.yml config.js patches data
gzip -t "$backup"
```

需要让原有克隆继续 pull/push 时，在新服务第一次访问项目**之前**导入旧裸仓库的 `master` 历史。以下命令适用于旧数据挂在 `$root/data` 且新 `state/repos` 尚未创建的情况。它从原仓库独立复制可达对象，并逐个比较提交 ID。原部署里的空占位仓库会跳过。若已有正式状态或仍有待恢复事务，请先备份整个状态目录，再按[部署手册](../deploy/README.md)核对恢复方案。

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
