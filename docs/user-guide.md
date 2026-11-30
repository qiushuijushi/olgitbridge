# 用 Git 克隆 Overleaf 项目

1. 在浏览器中打开项目，复制地址，把 `/project/` 换成 `/olgit/`，保留后面的项目 ID，然后执行 `git clone`。

    ```sh
    git clone https://overleaf.ci-lab.net/olgit/项目ID
    ```

2. 提示登录时，用户名填 **Overleaf 邮箱**，密码填 **Overleaf 密码**。克隆完成后，项目就在当前目录下以项目 ID 命名的文件夹里。

## 让 Git 记住密码

### Windows　

安装 Git for Windows 时保留默认的 Git Credential Manager，首次登录成功后会自动保存。如果仍反复提示，按 `Win + R`，输入 `control /name Microsoft.CredentialManager` 并回车。选择 **Windows 凭据 → 添加普通凭据**，按下表填写。已有同名条目时点 **编辑**。

| 字段 | 填写内容 |
|---|---|
| Internet 地址或网络地址 | `git:https://overleaf.ci-lab.net` |
| 用户名 | Overleaf 邮箱 |
| 密码 | Overleaf 密码 |

### WSL

在 WSL 终端运行一次，让 Git 使用 Windows 已保存的凭据。如果 Windows 的 Git 安装目录中是 `ucrt64`，将命令里的 `mingw64` 换成 `ucrt64`。[WSL 配置说明](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/wsl.md)

```sh
git config --global credential.https://overleaf.ci-lab.net.helper '/mnt/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe'
```

### macOS　

在终端运行一次。下次登录成功后，密码会保存在系统钥匙串中。[Git 凭据说明](https://git-scm.com/book/en/v2/Git-Tools-Credential-Storage)

```sh
git config --global credential.https://overleaf.ci-lab.net.helper osxkeychain
```

### Linux

在终端运行一次。下次登录后，Git 会在内存中记住密码 8 小时，重启电脑后需重新输入。[Git 缓存说明](https://git-scm.com/docs/git-credential-cache)

```sh
git config --global credential.https://overleaf.ci-lab.net.helper 'cache --timeout=28800'
```

## 使用注意

- 开始编辑前先在项目文件夹里运行 `git pull`。本地修改提交后，运行 `git push` 同步到网页。
- 项目所有者和编辑者可以推送到 `master`。只读和审阅成员可以克隆、拉取。
- 尽量错开网页端和本地对同一文件的编辑，避免覆盖彼此的修改。
