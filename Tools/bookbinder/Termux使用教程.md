# Termux 使用教程：在安卓手机上跑「Book工坊」

不用电脑，直接在安卓手机里用 Termux 运行 Book工坊：手机浏览器打开 `http://127.0.0.1:8080`，填书名、传封面和章节、点生成，IPA 直接下载到手机。

> 适用：Android 7.0 及以上、能装 Termux 的手机；手机剩余空间建议 500MB 以上。
> 前提：手里有 `换书网站.zip`（内含网站专用底包 `base.ipa`，约 7.2 MB；也可单独放 `换书底包_网站专用.ipa` 改名为 `base.ipa`）。

## 先看结论（最短流程）

先把 `换书网站.zip` 放进手机「下载」目录（内含专用底包 `base.ipa`）。然后打开 Termux 依次执行：

```bash
pkg update -y
pkg install -y python
termux-setup-storage
python -c "import zipfile,pathlib; zipfile.ZipFile(str(pathlib.Path.home()/'storage/downloads/换书网站.zip')).extractall(pathlib.Path.home())"
mv ~/换书网站 ~/bookweb && cd ~/bookweb
bash termux_setup.sh
bash termux_start.sh
```

看到「Book工坊启动中…」后，打开手机浏览器访问 **http://127.0.0.1:8080**。下面每一步展开说明。

---

## 1. 安装 Termux

官方渠道二选一：

- **F-Droid（推荐）**：<https://f-droid.org/packages/com.termux/>，下载并安装。
- **GitHub Releases**：<https://github.com/termux/termux-app/releases>，选文件名以 `termux-app_v` 开头、带 `universal` 的 `.apk`。

注意：

- **不要装 Google Play 里的 Termux**，那个版本早已停止更新，软件源会报错。
- 第一次打开会先解压基础环境（等十几秒到一两分钟），看到 `~ $` 提示符就算初始化完成。
- 国内访问 F-Droid / GitHub 慢的话，可以换网络或让电脑下载 APK 后传到手机安装；装完能正常打开即可。`Termux:API`、`Termux:Boot` 等插件本教程用不到，可以不装。

安装后先跑一遍更新（若卡住看第 2 步换源）：

```bash
pkg update -y
```

## 2. 首次设置

### 2.1 换国内软件源（可选，但很建议）

Termux 默认源在海外，下载依赖可能很慢或超时。在 Termux 里输入：

```bash
termux-change-repo
```

在列表里用方向键移动、**空格**勾选、**回车**确认。不同版本菜单略有差别：先选 `Mirror group`（镜像组）或 `Single mirror`，再选中国科学技术大学（USTC）或北京外国语大学（BFSU）。完成后执行 `pkg update -y` 应能很快完成。

不想用菜单的话，可以手动：

```bash
sed -i 's#https://packages.termux.dev/apt/termux-main#https://mirrors.ustc.edu.cn/termux/apt/termux-main#g' $PREFIX/etc/apt/sources.list
pkg update -y
```

如果执行后 `pkg update` 仍连海外站，说明你的源地址不是上面这个，直接用 `termux-change-repo` 最省事。

### 2.2 给 Termux 读取手机文件的权限

```bash
termux-setup-storage
```

手机会弹出权限询问，点「允许」。成功后家目录里会多出 `storage` 文件夹：

```bash
ls ~/storage/downloads    # 看到手机「下载」目录里的文件就对了
```

### 2.3 手机键盘小贴士

- 长按屏幕可以复制粘贴；双指捏合可以放大/缩小字号（终端字小的时候很有用）。
- 按 **音量下 + Q** 弹出快捷键栏，有 Esc、Ctrl、方向键、Tab 等。
- `Ctrl + C` 停止当前程序，`Ctrl + D` 退出当前会话。

## 3. 把两个文件放进手机「下载」目录

需要两样东西：

| 文件 | 说明 | 存放位置 |
|---|---|---|
| `换书网站.zip` | Book工坊网站整包（约 124KB） | 手机「下载」目录 |
| `base.ipa` | 网站专用底包（由 `换书底包_网站专用.ipa` 改名而来，约 7.2 MB；旧版 `乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa` 也兼容） | 随 `换书网站.zip` 附带，或放手机「下载」目录 |

解压 `换书网站.zip` 后目录里已经有 `base.ipa`，无需额外准备；如果单独下载了 `换书底包_网站专用.ipa`，把它改名为 `base.ipa` 放进 `换书网站/` 即可。

传文件到手机的方式，任选一种：

1. **数据线**：手机连电脑，拖到「内部存储 > Download」。
2. **微信 / QQ**：发到「文件传输助手」→ 手机上点开文件 → 右上角菜单「保存到手机」。微信保存的位置可能不是「下载」根目录，去系统「文件管理」里找到它们，**移动到 Download 根目录**（或复制一份过去），否则 Termux 不一定看得到。
3. **电脑局域网传**：电脑上进入放文件的目录，运行 `python -m http.server 8000`，手机浏览器访问 `http://电脑的IP:8000` 下载两个文件。电脑和手机要连同一个 Wi-Fi。

传完后在 Termux 里确认：

```bash
ls -lh ~/storage/downloads
```

应该能看到 `换书网站.zip`（解压后内含 `base.ipa`，约 7.2 MB）。

## 4. 安装并运行 Book工坊

### 4.1 解压网站

```bash
pkg install -y python
python -c "import zipfile,pathlib; zipfile.ZipFile(str(pathlib.Path.home()/'storage/downloads/换书网站.zip')).extractall(pathlib.Path.home())"
mv ~/换书网站 ~/bookweb && cd ~/bookweb
ls
```

这里用 Python 的 `zipfile` 解压，是为了避开 `unzip` 有时把中文文件名解成乱码的问题。`ls` 能看到 `app.py`、`make_book.py`、`termux_setup.sh`、`termux_start.sh`、`templates`、`static` 就对了。

如果之前用 `unzip` 解压过、目录名乱码了，把乱码目录删掉重新执行上面这条 Python 命令即可；目录改名为 `bookweb` 是为了后面命令不用输入中文。

### 4.2 一键安装依赖

```bash
bash termux_setup.sh
```

脚本依次完成：

1. `pkg update` 更新软件源；
2. 安装 `python`、`python-pip`、`python-pillow`（图片处理）、`python-cryptography`（AES 加密，用系统包，不需要自己编译）；
3. 安装中文字体包 `otf-noto-sans-cjk`（约 23MB，用来画封面上的中文书名；没装上会先用手机系统字体）；
4. 通过清华 PyPI 镜像安装 Flask；
5. 自检，并自动从「下载」目录找底包复制为 `~/bookweb/base.ipa`。

首次执行大约 1–5 分钟，取决于网速。最后看到「安装完成」和「底包就绪」就行。

如果脚本提示没找到底包（比如文件不在下载目录或名字不对），手动指定：

```bash
cp ~/storage/downloads/base.ipa ~/bookweb/base.ipa
```

底包必须是 **1.7 版**（专用 `base.ipa` 已加固相册/词表路径，闪退风险最低）；拿 1.2 或 1.3–1.6 版会被网站以「需要 1.7 版报刊杂志 IPA」拒绝。

### 4.3 启动并打开网页

```bash
bash termux_start.sh
```

Termux 会显示启动地址。切到手机浏览器（Chrome、系统浏览器、Edge 都行），打开：

```
http://127.0.0.1:8080
```

页面和电脑版完全一样（haonp.top 风格：首页流光标题、日间 / 夜间主题、右下角返回顶部与主题切换按钮）：

1. 点首页的「载入示例素材」可以先体验一遍；或填书名、作者、包名，上传封面、图标和章节（`.md` / `.txt` 每章一个，或者直接拖入一个 `.epub` 整本导入）。
2. 点「生成新书 IPA」，等十几秒到一两分钟。
3. 成功后点「下载 IPA」，成品保存在手机浏览器的下载目录（一般是「下载」文件夹）。

**停止服务**：回到 Termux，按 `Ctrl + C`；之后可执行 `termux-wake-unlock` 释放唤醒锁。
**下次启动**：打开 Termux，执行 `cd ~/bookweb && bash termux_start.sh`。

### 4.4 加一个短命令

每次输入一长串太麻烦，加个别名：

```bash
echo 'alias bookweb="cd ~/bookweb && bash termux_start.sh"' >> ~/.bashrc
source ~/.bashrc
```

以后打开 Termux，直接输入 `bookweb` 回车就启动。

## 5. 让服务在后台更稳

启动脚本已经调用 `termux-wake-lock`，Termux 通知栏会出现唤醒锁提示。再配合下面几点，切到浏览器生成时不容易被系统杀掉：

- 系统设置 → 应用 → Termux → 电池 → 选「无限制」/「允许后台活动」。
- 小米、华为、OPPO、vivo 等系统：再到「自启动管理」里允许 Termux 自启动，并在多任务界面把 Termux 卡片锁定。
- 不要手动清理 Termux 的通知；生成过程中尽量别锁屏太久。
- 如果还是被系统杀了：重新打开 Termux，输入 `bookweb` 即可，已经下载到手机的 IPA 不受影响。
- 可选进阶：`pkg install tmux`，用 `tmux new -s book` 启动服务，`Ctrl+B` 再按 `D` 退出会话，`tmux attach -t book` 回来。想开机自启可装 F-Droid 上的 `Termux:Boot` 插件并把启动命令写进 `~/.termux/boot/`。

## 6. 常见问题

| 现象 | 处理办法 |
|---|---|
| `pkg update` 卡住或连接失败 | 先 `termux-change-repo` 换 USTC / BFSU 镜像，再 `pkg update -y` |
| 找不到 `python-pillow` 等包 | 没执行 `pkg update`，更新源后重装；或换镜像 |
| `pip install flask` 超时 | 换镜像重跑安装脚本：`PIP_MIRROR=https://mirrors.aliyun.com/pypi/simple/ bash termux_setup.sh` |
| 安装时报编译错误 | 脚本会自动补装 `clang` 再试；仍失败就手动 `pkg install -y clang` 后重跑 |
| 页面提示「找不到中文字体」 | 执行 `pkg install -y otf-noto-sans-cjk` 后重试；网站在没有宋体时会自动用黑体顶替 |
| 浏览器打不开 `127.0.0.1:8080` | 回 Termux 看服务是否还在运行；被占用就换端口：`PORT=8081 bash termux_start.sh`，浏览器改开 `:8081` |
| 页面提示底包不对 / 没找到 | `ls -lh ~/bookweb/base.ipa`；确认是 1.7 版（专用底包约 7.2M），复制到 `~/bookweb/base.ipa` 后重启 |
| 想改页脚文字 / 链接 / 站点名称 | 打开 `~/bookweb/templates/index.html`，最下方 `<footer>` 区块直接改（复制自 haonp.top）；页脚计时器的起始日期在 `~/bookweb/static/site.js` 的 `START_DATE`。改完重启服务并刷新浏览器 |
| 页面样式 / 主题 / 导航 | 颜色与明暗主题在 `~/bookweb/static/style.css` 顶部的 `:root` 与 `[theme="night"]`；右下角按钮可切换日间 / 夜间 |
| 上传章节没反应 | 刷新页面重试；确认扩展名是 `.md` / `.txt` / `.epub`，单个文件不要超过 200MB |
| EPUB 导入失败或章节不对 | 确认是标准 EPUB（不是带 DRM 的加密书）；EPUB 需单独上传，不能和其他章节混用；缺图或 SVG 会跳过并在生成日志里提示 |
| 解压后目录名乱码 | 删掉乱码目录，按 4.1 的 Python 解压命令重来 |
| IPA 装到 iPhone 上失败 | 底包二进制已用 `ldid -S` 标准签名（v7），越狱机可直接装；若装不上，用电脑签名工具（爱思助手 / AltStore / Sideloadly 等）重签后再装；仅支持 32 位设备 iOS 4–10 |
| 怎么用「关于」按钮 | 阅读界面书签右侧的**蓝色 i 图标**按钮：点一下弹出「关于」弹窗，正文显示官网地址 apple.haonp.top，点「好」关闭。该按钮复用原账号按钮槽位，不再提供语音朗读 |
| 点按钮没反应 / 闪退 | 请确认最新底包 v10（约 7.2M，关于弹窗代码 463 字节）：v3–v9 的听书代码已全部删除，旧底包在 iOS 7 上点击会闪退，请重新复制最新 `base.ipa` 并换新包名生成安装 |
| 安装成功后一打开就闪退（尤其 iOS 7） | 请换用 v8 底包（约 7.2M）：根因是底包 `-[FontManager loadFontURL:]` 把字体数据交给 CGDataProvider 后不持存，iOS 7 的 CoreText 用 libCGFreetype 惰性读字体表时数据已释放 → 启动解析章节时 SIGSEGV；v8 已复制一份持存字体数据。① 换新书请换新的应用包名并先卸载旧 App；② 仍闪退时用电脑签名工具（爱思助手等）重签一次；③ 再不行就从 `/var/mobile/Library/Logs/CrashReporter/`（越狱机可用 Filza）取最新 `.ips`/`.plist` 日志发出来，重点看 `Exception Type` 与 `Triggered by Thread` 的 Backtrace |
| Termux 提示版本过旧或无法更新 | 卸载后从 F-Droid / GitHub 重新安装；Play 商店旧版只能重装 |

## 7. Termux 命令小抄

| 命令 | 作用 |
|---|---|
| `pkg update` / `pkg upgrade` | 更新软件源 / 升级已装软件 |
| `pkg install 包名` | 装软件，例如 `pkg install -y python` |
| `pkg uninstall 包名` | 卸载软件 |
| `pkg search 关键字` / `pkg list-installed` | 搜索 / 查看已装软件 |
| `termux-change-repo` | 换软件源镜像 |
| `termux-setup-storage` | 申请存储权限，生成 `~/storage/...` |
| `termux-wake-lock` / `termux-wake-unlock` | 申请 / 释放唤醒锁 |
| `ls -lh`、`cd 目录`、`pwd`、`cat 文件` | 看文件、切目录、看路径、看内容 |
| `cp 源 目标`、`mv 源 目标`、`mkdir 目录` | 复制、移动/改名、建目录 |
| `rm -rf 目录` | 删除目录（**不可恢复，看清路径再用**） |
| `nano 文件` | 简单文本编辑器（`pkg install -y nano`），`Ctrl+O` 保存、`Ctrl+X` 退出 |
| `pkill -f app.py` | 结束残留的Book工坊进程 |
| `df -h`、`du -sh 目录` | 看剩余空间、看目录大小 |
| `exit` | 退出 Termux |

## 8. 文件都在哪

| 内容 | 路径 |
|---|---|
| 网站源码 | `~/bookweb`（家目录 `/data/data/com.termux/files/home`） |
| 底包 | `~/bookweb/base.ipa` |
| 手机「下载」目录 | `~/storage/downloads`（即 `/storage/emulated/0/Download`） |
| 构建临时文件 | `$PREFIX/tmp/bookweb_downloads`（只保留最近 12 个，成品请及时从浏览器下载） |
| Termux 软件目录 | `$PREFIX`（`/data/data/com.termux/files/usr`） |

想在 Termux 里彻底重来：删除 `~/bookweb` 后按第 4 步重新解压安装即可；卸载 Termux 则在手机系统设置里清除应用数据或卸载应用。

## 9. 常见疑问

**手机上跑得动吗？**
网站只是调 Python 拼图、压缩 ZIP、做 AES 加密，不跑重型计算。底包约 7.2MB，生成一次通常占几十 MB 内存，近几年主流手机都没问题。

**一定要 Termux 吗？**
不是。电脑上同样能跑网站，手机浏览器只负责访问；或者在电脑上直接用命令行版 `换书工具/make_book.py`。Termux 的好处是完全脱离电脑，随时改书。

**能在同一 Wi-Fi 下用电脑浏览器操作手机上的网站吗？**
可以。启动时用 `HOST=0.0.0.0 bash termux_start.sh`，然后在电脑浏览器打开 `http://手机IP:8080`（手机 IP 在系统 Wi-Fi 详情里看）。这样同一网络下其他人也能打开页面，用完记得改回默认的 `127.0.0.1`。

---

说明：配套的 Android 适配已内置——优先用 Termux 的 `otf-noto-sans-cjk` 字体、没有宋体时自动用黑体顶替、`cryptography` 系统包作为 AES 后端（不依赖编译）、自带 `base.ipa` 并自动在手机下载目录找底包。教程命令与脚本已做语法检查与逻辑验证，个别手机 ROM 的权限弹窗或后台策略可能略有差异，按第 5、6 节处理即可。
