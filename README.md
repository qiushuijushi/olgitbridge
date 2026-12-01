# olgitbridge

为 Overleaf Community Edition 6.1.2 提供 HTTPS Git 访问。使用 Overleaf 邮箱和密码，可以从网页项目 clone、pull，也可以把本地的提交 push 回网页。[用户操作手册](docs/user-guide.md)

## 部署

使用[统一部署手册](deploy/README.md)。本地离线包固定在 `dist/olgitbridge/`，服务器配置固定在 `/data/web/olgitbridge/deploy/`，镜像名固定为 `olgitbridge:production`。Bridge、Overleaf 和对外 Nginx 的配置随同一目录发放。之后覆盖此目录更新，原 Git 数据继续保存在 `/data/web/olgitbridge/state/`。仍在运行 8391 旧容器的站点可参考[旧仓库迁移说明](docs/legacy-migration.md)。

在有 Docker 的 WSL/Linux 源码目录重新构建离线包：

```bash
bash scripts/package-offline.sh
```

脚本为 Linux amd64 构建镜像，执行镜像内测试，导出 `bridge-image.tar.gz`、配置和校验清单。服务器可离线加载。发布前已构建同一源码的本地镜像时，也可运行 `bash scripts/package-offline.sh --use-local-image` 复核镜像内容并打包。

## 同步和容量

- Git 地址为 `https://overleaf.ci-lab.net/olgit/项目ID`。每次读写都向 Overleaf 核验访问权限，Owner 和 Editor 可以推送，Viewer 和 Reviewer 可以读取。读者也能访问已提交的历史。
- 单文件 **64 MiB**，当前项目 **256 MiB**。ZIP 最多 4096 个条目，一次 push 最多引入 128 个提交。Git 请求和响应分别最多 **320 MiB**，包含历史和协议开销。网页修改在 Git 访问时形成快照。clone、pull、push 均校验项目文件，推送的每个新提交也要符合上限。
- 推送使用 `master` 的一次快进更新，支持普通文件、二进制附件、多层目录。过期的克隆应先拉取并合并。CE 的上传和删除接口没有版本条件，多人同时工作时应错开在网页与 Git 修改同一文件的时间。
- 同时最多处理两个 Git 请求，额外请求返回 503。遇到 429 应等待上游限流窗口结束，再重试。Git 请求总时限为 15 分钟。磁盘占用随项目数、Git 历史、事务和备份累积。

## 项目返回 409 或持续返回 503

1. 保存该项目的网页 ZIP 和本地克隆。在状态目录中检查 `transactions/<id>.pending/transaction.json`。`before` 为原公开提交，`after` 为待确认提交。单个项目的部分写入不会阻塞其他项目。
2. 暂存仓库通过 Git alternates 引用公开仓库的对象。离线检查备份时，将完整状态仍挂在容器的 `/var/olgitbridge/data`，用只读挂载比较 `before`、`after` 和当前网页。需要独立保存待提交历史时，从暂存仓库执行 `git bundle create`，将 bundle 写到单独的备份位置。
3. 若要完成原 push，由有权限的用户将网页内容核对到 `after`，然后再次执行 `git push origin master`。Bridge 确认内容吻合后会发布原目标提交并清理事务。
4. 若网页上有需要保留的并发修改，先备份整个卷和 bundle。管理员停止 Bridge，将该项目的 `.pending` 目录移至状态目录内单独的恢复位置并保留。确认采用网页内容作为基准后再启动，在独立克隆中合并待提交变更并正常推送。

[CE 6.1.2 权限及恢复验收记录](docs/ce612-acceptance.md) · [上游项目](https://github.com/chazeon/olgitbridge) · [AGPL-3.0-only 许可](LICENSE)
