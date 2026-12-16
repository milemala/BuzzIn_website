# 把另一个网页项目放到官网的 sim 文件夹

这份说明写给**另一个项目里的 Agent**。用户会把本文件交给你。按这里做。

打开地址是 **https://nowmap.cn/sim/** 。`www.nowmap.cn` 会自动跳到 `nowmap.cn`，所以不要另做 www。

不要新建子域名，不要改域名解析，不要改 nginx，不要重启任何服务。官网目录里已经有一个 `event` 文件夹，那是活动页，不要用它，也不要往里面传文件。新项目只放新建的 `sim`。

## 服务器

在这台 Mac 上登录：`ssh root@47.95.5.77`。只接受钥匙 `~/.ssh/id_ed25519`，不接受密码。私钥不要复制到新项目里。

官网文件在 `/data/www/buzzin-home`。nginx 已经把这个目录挂在 `nowmap.cn` 上。你只要把页面放进它下面的 `sim` 文件夹，外网就能打开。

## 不要动这些

- `/data/www/buzzin-home` 里除 `sim` 以外的文件，尤其是首页、`event`，以及这两个校验文件：
  - `MP_verify_9u35pQWZa7aCn4aF.txt`
  - `verify_2f524bbb3a8b1c14de5389cdca33d341.html`
- nginx 配置、后台、接口、审核台
- 同步时不要加 `--delete`。那会删掉服务器上多出来的文件

## 上传

先在新项目里构建好。上传构建结果（有 `dist` 就传 `dist` 里面的内容），不要传 `.git`、`node_modules`、`.env`、压缩包。

页面里的链接和图片路径必须落在 `/sim/` 下面。用相对路径（如 `css/style.css`）可以。不要写成网站根目录的 `/css/style.css`，那会指到官网首页的文件。用了 Vite、Vue、React 时，把公共路径设成 `/sim/` 再构建。

在构建结果所在的目录执行。最后的斜杠要保留：

```bash
rsync -av \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude '.env' \
  --exclude '*.zip' \
  --exclude '*副本*' \
  ./ root@47.95.5.77:/data/www/buzzin-home/sim/
```

目录不存在时，这条会自己建好。不用登录服务器改配置。

## 确认

浏览器打开 https://nowmap.cn/sim/ ，页面能打开，图片和样式也在。再打开 https://nowmap.cn/ ，官网首页仍是原来的。

然后告诉用户：新页面在 https://nowmap.cn/sim/ ，只上传了 `sim` 文件夹。

以后改页面，在电脑上改完，再执行一次上面同一条 rsync。不要在服务器上直接改文件。
