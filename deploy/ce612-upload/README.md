# Overleaf CE 6.1.2 接收 128 MiB 文件

适用于把本地新增或修改的 PPT 通过 Git 推回 Overleaf。下载网页已有的 PPT 只需升级 Bridge。

## 1. 把配置传到服务器

在本地 WSL 的 olgitbridge 仓库根目录执行：

```bash
scp -r deploy/ce612-upload jinghongbin@ci-lab-srv:~/
```

在服务器执行：

```bash
sudo install -d -m 0755 /data/web/ce612-upload
sudo install -m 0644 ~/ce612-upload/{settings-upload.js,upload-size.conf} /data/web/ce612-upload/
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' sharelatex
docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}{{range .Mounts}}{{println}}{{.Source}} -> {{.Destination}}{{end}}' sharelatex
docker exec -w /overleaf/services/web sharelatex node -p "require('@overleaf/settings').maxUploadSize"
```

记下 Compose 文件、现有数据挂载及上一步输出的 `Using settings from ...`。配置文件 `settings-upload.js` 会加载现有 `/etc/overleaf/settings.js` 的全部设置；如果服务器实际使用另一个自定义文件，请先把 `require(...)` 改成其原有容器路径，并保留原挂载。确认 `/var/lib/overleaf` 已持久化再重建容器。

## 2. 在 Overleaf 的 Compose 中增加两个只读挂载

如果上一步列出了 `overleaf-toolkit/lib/docker-compose.base.yml` 等文件，在对应 Toolkit 根目录编辑 `config/docker-compose.override.yml`。普通 Compose 部署则编辑创建 `sharelatex` 的项目。备份现有配置，合并下面三项，保留已有的环境变量、端口和数据卷。示例中的服务名以 `docker inspect` 的结果为准。

```yaml
services:
  sharelatex:
    environment:
      OVERLEAF_CONFIG: /etc/overleaf/settings-upload.js
    volumes:
      - /data/web/ce612-upload/settings-upload.js:/etc/overleaf/settings-upload.js:ro
      - /data/web/ce612-upload/upload-size.conf:/etc/nginx/vhost-extras/overleaf/upload-size.conf:ro
```

内部 Nginx 的网页站点会自动包含这个 `.conf`。它在站点级将请求体上限设为 `160m`。应用的 multipart 解析器在文件长度恰好等于配置值时触发限额，因此 `settings-upload.js` 将 `maxUploadSize` 设为 `134217729` 字节，允许恰好 128 MiB 的文件通过。

## 3. 调整外层 Nginx，应用配置

在对外提供 `overleaf.ci-lab.net` 的 HTTPS `server` 块里设置 `client_max_body_size 160m;`。检查匹配 `/olgit/` 和 `/project/<项目ID>/upload` 的 `location`：若其中已有较小的同名指令，例如旧的 `128m` 或 `50m`，将该行改为 `160m` 或删除该行以继承站点值。同一配置块只保留一条该指令。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

选维护窗口，等当前编译和上传结束。更换 CE 容器时网页会短暂断开。**在 Toolkit 根目录**运行：

```bash
bin/docker-compose config --quiet
bin/docker-compose up -d --no-deps --no-build --pull never sharelatex
```

普通 Compose 部署使用原项目目录、原来相同的 `-f` 文件和项目名，将以上 `bin/docker-compose` 换成原部署使用的 `docker-compose` 命令。只重建 CE 的 `sharelatex` 服务。

## 4. 验证与回退

```bash
docker exec -w /overleaf/services/web sharelatex node -p "require('@overleaf/settings').maxUploadSize"
docker exec sharelatex sh -c "nginx -T 2>&1 | grep -E 'upload-size.conf|client_max_body_size'"
```

应用应输出 `134217729`。Nginx 可以同时显示全局 `50m` 和网页站点的 `160m`，后者对该站点生效。等网页恢复后，在测试项目上传一个 50–128 MiB 的 PPT，再从 Git 提交并推送另一个文件名的同类文件，在网页确认两个文件都能下载。若收到 HTTP 413，按请求路径查看外层 Nginx 错误日志和 CE 内部 Nginx 错误日志，确认拒绝发生在哪一层。

如需回退，在原部署配置中恢复先前的 `OVERLEAF_CONFIG`、移除本次两个挂载，再执行第 3 步的 Compose 命令。若也要恢复外层 Nginx 限额，改回原值后检查并重载。

本地已在同版隔离镜像中用原装 Nginx、CE 设置加载器和镜像自带的 multipart 中间件验证。通过测试路由上传 134217728 字节返回 HTTP 200，再多 1 字节触发文件大小限制。实际项目的登录、写入与下载按上一步在服务器核验。配置机制见 [Overleaf Toolkit 配置文档](https://github.com/overleaf/toolkit/blob/master/doc/configuration.md)和 [Nginx 请求体大小说明](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size)。
