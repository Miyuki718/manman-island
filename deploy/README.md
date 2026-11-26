# 慢慢岛双人空间 · 阿里云 ECS 部署

本包适用于 Ubuntu ECS。网页和游戏由 Node.js 提供，留言和账号保存在 SQLite，Nginx 负责对外提供 HTTPS。不用另外安装数据库，也不用运行 `npm install`。

## 发布之前

如果使用中国大陆 ECS，先按实际功能确认备案与游戏上线手续。提交给接入商的说明可以这样写：“访客无需注册即可玩 14 款浏览器小游戏、阅读公开留言；只有两名固定账号可发表留言，并可选择只给两人看。”等对应手续和域名准备好后，再打开公网入口。游戏代码的开源许可见 `play/credits.html` 和 `play/licenses/`。

## 部署到服务器

1. 在本机打开网站首页，设置两组自己的昵称和不同密码。停止本机服务，再单独复制 `data/room.sqlite`。这个文件含账号和私密留言，不放进部署包，不放进公开 Web 目录。
2. 在 ECS 上安装 Node.js 24 LTS 和 Nginx。解压程序到 `/opt/slow-island`，确保 `server.mjs` 位于该目录。程序文件由 root 管理；服务账号只需读取。运行 `command -v node` 确认 Node 的路径，如果和模板的 `/usr/bin/node` 不同，修改模板中的 `ExecStart`。
3. 创建服务账号，安装数据与配置。以下命令在程序已解压后执行；把 `/安全上传目录/room.sqlite` 换成实际文件路径。已有库的服务器更新程序时保留原库，不运行数据库安装这一行。

   ```sh
   sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin slow-island
   sudo install -d -m 0700 -o slow-island -g slow-island /var/lib/slow-island
   sudo install -m 0600 -o slow-island -g slow-island /安全上传目录/room.sqlite /var/lib/slow-island/room.sqlite
   sudo install -m 0600 /opt/slow-island/deploy/slow-island.env.example /etc/slow-island.env
   sudoedit /etc/slow-island.env
   sudo install -m 0644 /opt/slow-island/deploy/slow-island.service /etc/systemd/system/slow-island.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now slow-island
   curl --fail http://127.0.0.1:8793/api/session
   ```

   把 `ROOM_PUBLIC_ORIGIN` 改为正式域名，例如 `https://island.example.com`，不带路径或末尾斜杠。检查返回的 `setupRequired` 为 `false`。服务在本机端口 8793 监听；安全组不需要开放这个端口。
4. 正式域名解析到 ECS 后，安装该域名的有效 TLS 证书。把 `slow-island.nginx.conf` 放在 Ubuntu 的 `/etc/nginx/sites-available/` 并启用。模板的域名和重定向域名要换成实际域名；证书路径改为实际的证书链和私钥路径。用 `sudo nginx -t` 验证，再用 `sudo systemctl reload nginx` 应用。公网访问使用 443，80 仅作 HTTPS 跳转。代理保持真实域名，且不缓存留言、账号等 API。
5. 用手机和电脑的无痕窗口打开正式网址。点「访客浏览」，确认游戏能打开、只出现公开留言。再在两台设备分别登录，发两条可删除的测试留言（一条私密、一条公开），返回无痕窗口验证可见范围后删除测试内容。

日常备份使用 SQLite 一致备份，或先 `sudo systemctl stop slow-island`，私下复制 `/var/lib/slow-island/room.sqlite` 后立即启动服务。备份保存在非公开位置。
