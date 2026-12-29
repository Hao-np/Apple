# SHSH 查询上传修补工具（爱思 / Cydia / TSS Saver / SHSH 上传 / SHSH 修补）

多个 SHSH 相关站点功能合并页，界面沿用 haonp.top 的样式与页脚。已去除首页 Hero，打开即进入查询工具。

## 文件

| 文件 | 说明 |
| --- | --- |
| `index.html` | 页面结构 |
| `style.css` | 页面专属样式（工具面板 / 上传 / 修补等，公共主题来自 jsDelivr 的 theme.css） |
| `app.js` | 前端交互脚本（查询、下载、SHSH 解析与上传、修补、进制转换、主题与导航） |
| `shsh_buid.json` | 从 jjr.one 爬取并本地化的 BUID 清单（22 个型号 / 6 组），SHSH 修补直接读取此文件 |
| `api.php` | 同源接口网关：转发爱思 SHSH2 查询 / 上传、Cydia SHSH 与 TSS Saver 查询请求 |

## 功能

- **爱思 SHSH2**：输入 ECID（十进制 / 十六进制）并选择设备型号，查询已保存的版本与 `generator`；支持单文件 `.plist` 下载、批量 ZIP 下载、分页。
- **Cydia SHSH**：查询 Cydia 记录的设备型号、iOS 版本、编译号，并从爱思 / TSS Saver 回源下载。
- **TSS Saver**：生成存档地址、检测已保存的 iOS 版本、复制地址、下载 ZIP。
- **ECID 转换**：十进制与十六进制互转（BigInt 精确换算）。
- **SHSH上传**（独立卡片，导航「SHSH上传」）：选择 `.shsh` / `.shsh2` / `.plist` 文件后，页面在本地解析 `ApImg4Ticket` / `APTicket`，尝试识别 ECID、型号（含板型、SoC）、iOS 版本与 Build，并展示 SHA1 摘要与 IM4M 组件等解析详情；核对或手动补全信息后，通过 `api.php?act=shsh_upload` 转发到爱思服务器（`uploadSHSH.xhtml`）。上传完成后会回查爱思列表确认，并提供「去查询」直达查询工具。解析 SHSH 在浏览器本地完成，只有点击上传后文件与设备信息才会提交到爱思服务器。
- **SHSH修补**（独立卡片，导航「SHSH修补」）：填写十六进制 ECID、选择设备型号并上传 `.shsh` / `.shsh2` / `.plist` 文件；页面从本地 `shsh_buid.json` 匹配该型号的 BUID，删除多余条目后把 BUID 追加到前两个 `Blob` 节点的 `data` 末尾，自动下载 `patched_原文件名`。清单覆盖 22 个 A4–A6 型号（iPhone 4 / 4S / 5、iPad 2 / 3、iPod touch 5 等），其它型号会提示失败。**整个过程不向 jjr.one 或其它服务器发起请求，上传的文件也不会离开浏览器。**

## 部署

把 `index.html`、`style.css`、`app.js`、`shsh_buid.json` 放在同一目录，再上传 `api.php` 并启用 PHP（7.4+，需 `curl`、`openssl` 扩展）：

```bash
php -S 127.0.0.1:8090 -t .
# 访问 http://127.0.0.1:8090/index.html
```

浏览器存在跨域限制，爱思 / Cydia 查询、爱思 SHSH 上传与 TSS 存档检测必须经 `api.php` 转发，因此完整功能需要 PHP 环境。若只静态托管 `index.html`、`style.css`、`app.js`、`shsh_buid.json`（无需 PHP），页面会提示网关不可用，但 SHSH 修补、TSS 存档地址生成与 ECID 转换仍可正常使用（SHSH 上传在静态托管下不可用）。

> `shsh_buid.json` 由 jjr.one 的型号清单 `shsh.php` 逐个型号爬取得到；实测 BUID 只与设备型号有关，与 ECID 无关。若后续需要更新清单，可按同样方式重新抓取覆盖该文件即可。
