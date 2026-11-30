# olgitbridge

这个 fork 为 Overleaf Community Edition 6.1.2 提供标准 Git smart HTTP 服务。Bridge 使用访问者自己的 Overleaf 账号登录，通过 Web API 和 Socket.IO 同步项目。Git 客户端只需项目 ID、邮箱和密码。源自 [chazeon/olgitbridge](https://github.com/chazeon/olgitbridge)，保留上游 AGPL-3.0-only 许可。

## 隔离部署与使用

在 WSL 本地构建，再将测试目录只读挂入镜像。镜像提供 Node.js 22 和 Git，测试数据在容器临时目录内。运行时以 UID 1000 写入数据卷。

```sh
docker build --platform linux/amd64 -t olgitbridge:ce612-rc2 .
docker run --rm --network none -e HOME=/tmp \
  -v "$PWD/test:/var/olgitbridge/test:ro" \
  --entrypoint npm olgitbridge:ce612-rc2 test
```

服务器使用单独的部署目录和本仓库的 `docker-compose.yml`。默认将 8392 绑定到回环地址，使用项目专属的命名卷。镜像包含兼容性修改和 Git hook。原部署的 `patches/*.js` 挂载会覆盖新代码，需使用新版 Compose。旧实例及其独立数据卷可同时保留，首次验证使用新卷。Bridge 使用 `OVERLEAF_URL` 选取上游，默认值为实验室的 HTTPS 域名。

```sh
# 在放置新版 Compose、镜像包和校验文件的服务器测试目录内执行
sha256sum -c olgitbridge-ce612-rc2.tar.gz.sha256
docker load -i olgitbridge-ce612-rc2.tar.gz
docker-compose -p olgitbridge-ce612-test up -d
docker-compose -p olgitbridge-ce612-test logs --tail=30
```

可在服务器本机使用下列命令，远程使用时可通过 SSH 转发回环端口。把 `PROJECT_ID` 替换为测试项目的 24 位小写十六进制 ID，按 Git 提示输入凭据。

```sh
git clone http://127.0.0.1:8392/PROJECT_ID paper
cd paper
git pull --ff-only
git push origin master
```

WSL 中本轮的测试容器加入了本地 `overleaf_default` 网络，`OVERLEAF_URL=http://sharelatex`。容器内的 `localhost` 指向 Bridge 自身。普通部署通过 HTTPS 访问实验室域名，无需加入 Overleaf 网络。单机手工启动使用 `./run-bridge`，它会锁住数据目录，防止两个 Bridge 进程同时写入。自定义目录可设 `BRIDGE_DATA_DIR`。测试结束时使用 `docker-compose -p olgitbridge-ce612-test stop`。旧实例继续使用原 Compose、镜像和卷。回滚前先导出需要保留的测试提交，保留新版卷以便核对。

## 同步与权限

每次 Git 请求都用该账号下载当前项目 ZIP 来验证读取权限。每次写请求再检查实时项目返回的权限，只允许 `owner` 和 `readAndWrite`。有读取权限的账号可以读取该 Bridge 仓库的历史，包括历史中已删除的文件。缓存、事务和备份按项目数据保管。

Bridge 只发布 `refs/heads/master`，接收该分支的一次普通快进更新。每次 push 新引入的所有提交都经过 hook。支持普通文件、二进制文件和多层目录，拒绝其他分支、标签、非快进更新、删除引用、子模块和符号链接。每次最多新增 128 个提交；每个项目最多 4096 个 ZIP 条目，单文件 32 MiB，展开总量和单次 Git RPC 上限均为 128 MiB。可执行位保存在 Git 历史中。Git 无法表示单独的空文件夹。

下载的 ZIP 在内存中检查路径、条目类型、大小和 CRC，再将内容写为 Git 对象。上游时间戳不会产生提交。写入时 Git 先在专用暂存仓库接收数据。Bridge 记录旧提交和目标提交，只处理两者之间的文件变更。网页回读与目标一致后才发布 Git 引用，最后返回 Git 自己生成的 push 结果。网页编辑器可能提示文件被外部修改。

Bridge 在动网页内容前校验本次变更的路径。CE 6.1.2 的上传接口允许文件名最长 150 个 UTF-16 代码单元，新建目录名最长 149 个，含开头斜杠的完整路径最长 1024 个。普通重命名会先上传新文件，回读确认后再删除旧文件。文件和目录互换时需要先腾出同名路径。

CE 6.1.2 的项目 ZIP 下载带有限流。Bridge 对 ZIP 下载和项目列表页的 HTTP 429遵循 `Retry-After`，缺少该头时等待 61 秒。多文件 push 可能跨多个限流窗口，写请求总时限为 15 分钟。登出复用本次登录会话的 CSRF 令牌。登录提交等其他入口返回 429 时由客户端稍后重试。首次网页写入之前的校验失败允许直接重试。写请求已发出且结果不确定时保留事务。

## 中断、冲突与恢复

CE 的文件上传、删除和 Git 引用更新跨越两个系统。Bridge 在覆盖、删除前重新读取网页，并在完成后回读整个项目。CE 6.1.2 的普通上传和删除接口没有按内容版本写入的条件参数，网页修改恰好落在最后一次检查与实际写入之间时仍可能被覆盖。试部署时应协调同一文件的网页编辑与 Git push 时段，尤其是删除目录期间。旧部署的 pad、blue 和 hash 目录不再作为同步依据。从旧卷切换前应备份旧卷并核对尚未同步的提交。

1. 某个项目持续返回 HTTP 409 或 503 时，先保存网页 ZIP 和本地 Git 克隆，记录项目 ID。检查数据卷下的 `transactions/<id>.pending/transaction.json`，其中 `before` 是原公开提交，`after` 是待确认提交。其他项目继续运行。429 表示上游限流。
2. 在可信主机用只读挂载检查 `repos/<id>` 和 `transactions/<id>.pending/repo`。暂存仓库通过 Git alternates 引用了公开仓库的对象，备份时保留整个卷。也可以从暂存仓库执行 `git --git-dir=<pending>/repo bundle create /安全目录/pending.bundle refs/heads/master` 保存完整历史。确认备份可读，再比较两个提交与当前网页内容。
3. 如果确认要完成原 push，使用有写权限的账号在网页中将内容核对到 `after` 对应的版本。再次执行正常的 `git push origin master` 会触发权限和内容复核，吻合后发布并清理事务。网页已经写完、Bridge 在确认或发布阶段重启的情况也使用这条路径。
4. 如果网页有必须保留的并发编辑，先保留网页 ZIP、Git bundle 和卷备份。由管理员停止该测试 Bridge，将整个 `<id>.pending` 移至卷内独立的恢复目录并保留。在确认采用网页版本作为基准后启动 Bridge，先 pull，再在独立克隆中合并待提交内容、审阅差异并正常 push。不要清空项目仓库或用旧 ZIP 整体覆盖在线项目。

## 本地回归

本地 CE 的角色、并发、故障恢复和离线包检查结果见[本次验收记录](docs/ce612-acceptance.md)。

`npm test` 使用临时仓库、模拟 Overleaf 操作和真实 Git CLI，覆盖授权与撤权、首次并发、分支和文件类型限制、部分上传失败、重新打开持久状态以及网页并发新增。真实 CE 联调应另建普通账号和专用空白项目。依赖可用 `npm audit --omit=dev` 检查；该审计仅覆盖 npm 顾问库记录的依赖，vendored Socket.IO 的协议兼容性通过真实 CE 联调验证。
