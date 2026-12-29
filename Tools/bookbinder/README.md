# Book工坊 —— 用专用底包装订一本新书

一个本地运行的 Flask 网站：填书名 / 上传封面、图标和章节原稿，右侧实时预览装订效果，点一下「生成新书 IPA」就能下载成品。章节既支持 Markdown / XHTML，也可以直接拖入一本 **EPUB** 整本导入（按书脊与目录拆章，自动提取文字、脚注、内嵌图片和封面，并自动填入空白的书名 / 作者）。
默认使用随包附带的 `base.ipa`（网站专用底包，7.2 MB）：基于《乔布斯传》1.7 已适配二进制，保留 iPhone 5 / iPad 适配、报刊杂志（Newsstand）、去登录与按钮居中，另打三处通用补丁（跳过相册/警告分支、禁用专有词表解析、恢复书签旁账号槽位按钮的 tag 0x71），并在书签旁注入「关于」按钮（蓝色 i 图标，点击弹出官网地址 apple.haonp.top）；清空原书章节、照片、摄影集封面与书名图，改用网站同一套生成器产出中性模板。章节按新书 UUID 重新做 AES-256-CBC 加密。

## 运行

```bash
cd 换书网站
pip3 install flask pillow pycryptodome   # 也可只装 cryptography 代替 pycryptodome
# 本目录已自带 base.ipa（网站专用底包）；也可通过 SJ_BASE_IPA 指定其他底包
python3 app.py
# 打开 http://127.0.0.1:8080
```

底包查找顺序：`SJ_BASE_IPA` → 本目录 `base.ipa` → 上级目录 / `/workspace/` 的 `换书底包_网站专用.ipa` → 旧版 `乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa` → 手机「下载」目录的 `base.ipa` / `换书底包_网站专用.ipa`（Termux 用）。`/api/status` 与页面顶栏会显示是否使用「专用底包」。
默认端口 8080，可用 `PORT=9000 python3 app.py` 修改。

### 在安卓手机上跑（Termux）

完整步骤见 [`Termux使用教程.md`](Termux使用教程.md)。最短流程：把 `换书网站.zip` 放进手机「下载」目录，在 Termux 里解压后执行 `bash termux_setup.sh`，再 `bash termux_start.sh`，手机浏览器打开 `http://127.0.0.1:8080`。`termux_setup.sh` 用 Termux 的 `python-pillow`、`python-cryptography`、`otf-noto-sans-cjk` 包并安装 Flask；字体找不到宋体时会自动用黑体顶替。

## 页面怎么用

1. **书籍信息**：书名（必填）、作者、桌面显示名（默认同书名）、应用包名（必填，类似 `com.example.mybook`）、版本号、强调色（未上传封面时用于自动生成的占位封面）。
2. **封面、图标与刊物**：拖拽或点击上传封面、应用图标、封面底部 Logo（都可选；不传封面会用自动生成的渐变封面，不传图标会裁切封面，不传 Logo 会去掉原「唐茶」标记）。**报刊杂志封面（Newsstand）是纯图片**：直接把封面图居中裁切成 90×135、180×270、126×189、252×378，不叠加书名、作者、书脊、分割线或刊脚文字。
3. **章节原稿**：三种方式任选其一——
   - **EPUB 整本导入**：拖入一个 `.epub`。按书脊顺序与目录（NCX / EPUB3 nav）拆章，自动跳过封面页与导航页，保留标题层级、段落、加粗/斜体、引文、列表、表格、脚注锚点与图注，内嵌图片自动提取（JPG/PNG 原样，GIF/WebP 转 PNG）；空白书名、作者、封面自动用 EPUB 元数据补上（已手填的不会被覆盖）。EPUB 需**单独使用**，不能与其他章节文件混用。
   - **Markdown / 纯文本**：每章一个 `.md` / `.txt`，按文件名自然排序；右侧「添加插图」把图片放进 `images/`，正文用 `![图注](images/文件名.jpg)` 引用。
   - **XHTML 高级模式**：上传 `.xhtml` + 可选 `toc.ncx`，直接使用现成的唐茶格式原稿。
4. **高级选项**：版权文字、UUID（留空自动生成）、URL Scheme。
5. 点 **生成新书 IPA**，成功后出现文件名、页数、大小、下载按钮和构建日志。
6. 首页 **载入示例素材** 按钮会填好一套可直接生成的示例书，方便先体验一遍。
7. 页面右下角两个悬浮按钮分别用于**返回顶部**和**切换日间 / 夜间主题**（主题偏好保存在浏览器本地，刷新不丢）。

右侧预览随输入实时刷新：手机封面、主屏幕图标、报刊杂志封面都按正式打包时的同一套绘制函数生成。

### 界面风格与页脚

- 整站风格参考 [haonp.top](https://haonp.top)：蓝色强调色（`#3498db`）、点阵星空背景、毛玻璃固定导航、流光渐变 Hero、打字机关键词、波浪页脚与悬浮按钮，支持日间 / 夜间主题。
- 页脚 HTML 直接复制自 haonp.top，位于 `templates/index.html` 的 `<footer>` 区块（站点名 `Haonp · Top`、`Copyright © 2027 Hao.`、萌 ICP 备案号、GitHub 支持链接），按需直接改文字或链接即可。
- 页脚「站点运行时间」的起始日期在 `static/site.js` 的 `START_DATE`（默认 `new Date(2025, 8, 20, 0, 0, 0)`，月份从 0 开始）。
- 主题切换、导航高亮、打字机、计时器逻辑都在 `static/site.js`；表单、上传、预览与构建逻辑仍在 `static/app.js`，两者互不依赖。

### 章节 Markdown 写法

| 写法 | 效果 |
|---|---|
| `# 标题` | 章标题（放在文件开头，同时作为目录标题）；文件里后续的 `#` 作为小节标题 |
| `## 小节` | 二级标题 |
| 普通一行文字 | 正文段落，段落之间空行；段内换行自动拼接 |
| `**加粗**` / `*斜体*` | 加粗（`tc-bold`）/ 斜体 |
| `> 引文` | 引文段落 |
| `![图注](images/xx.jpg)` | 插图（图片需上传到「添加插图」） |
| `- 列表` / `1. 列表` | 无序 / 有序列表 |
| 以 `<` 开头的行 | 原样保留为 HTML |
| `@front` / `@colophon` | 卷首页 / 版权页样式 |
| `---` | 忽略（作视觉分隔） |

示例章节可参考 `static/sample/chapters/` 或上一版 `换书工具/示例书/chapters/`。

## 目录结构

```
换书网站/
├── app.py                   Flask 服务（页面、预览接口、生成接口、下载）
├── make_book.py             核心生成逻辑（与命令行版同一份）
├── termux_setup.sh          Termux 一键安装依赖 + 找底包
├── termux_start.sh          Termux 启动（唤醒锁 + 仅本机访问）
├── Termux使用教程.md        安卓手机 Termux 上手教程
├── requirements.txt
├── templates/index.html     页面（含从 haonp.top 复制的页脚，可自行修改）
├── static/style.css         样式（haonp.top 风格：双主题、点阵背景、毛玻璃、响应式）
├── static/site.js           站点交互（导航高亮、打字机、页脚计时器、主题与 FAB）
├── static/app.js            工坊交互（拖拽上传、实时预览、进度、结果）
└── static/sample/           示例素材（封面、图标、示例章节与插图）
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 页面 |
| GET | `/api/status` | 底包是否就绪，校验 1.7 版报刊杂志特征与网站专用加固补丁（`web_base`） |
| POST | `/api/epub_info` | 上传一个 `.epub`，返回书名、作者、语言、章节数、图片数、提示与封面预览 data URL |
| POST | `/api/preview` | 表单 + 可选 cover / icon / logo，返回封面合成、图标、报刊封面的 data URL |
| POST | `/api/build` | 表单 + 文件，生成 IPA，返回 token、下载地址、页数、大小、日志 |
| GET | `/api/download/<token>` | 下载生成的 IPA |

`/api/build` 的表单字段：`title` `author` `display_name` `bundle_id` `version` `accent` `copyright` `uuid` `url_scheme`（旧的 `tagline` 已不再使用，传入会被忽略）；文件字段：`cover` `icon` `logo` 各一个，`chapters` 多个（`.md` `.txt` `.markdown` `.xhtml` `.ncx` `.epub`；`.epub` 必须单独上传），`images` 多个。
生成结果暂存在系统临时目录，服务只保留最近 12 个构建。

## 验证记录

- 示例书：3 章 Markdown + 插图，生成 4 页，`我的新书_1.0_报刊杂志.ipa`，14.2 MB，自检通过。
- XHTML 高级模式：原书 47 章解密后连同 `toc.ncx`、图片一起上传，重新加密出的 47 个 `.xhtml.enc` 与 1.7 底包逐字节一致，目录 47 条一致，二进制沿用底包（含加固补丁）。
- 错误校验：空书名、非法包名、不支持的文件类型、章节引用图片缺失，均返回中文错误信息并显示在页面。
- 无头 Chromium 实测桌面 1440 和手机 390 两个宽度：无 JS 报错、无横向滚动条，载入示例 → 生成 → 下载全流程通过。
- EPUB 导入（合成样本）：含 EPUB3 nav、嵌套 NCX、`guide` 封面/目录、百分号编码与带空格路径、子目录 OPF、无目录等结构；标题、加粗/斜体、引文、列表、表格、脚注（`tc-footnote-link` + `tc-footnote`）、图注、缺图 / SVG 跳过均按预期输出。用样本经页面生成 4 页 IPA：3 章 + 内封面、提取 2 张图（`ep001.jpg` / `ep002.png`）并写入 OPF，二进制沿用底包（含加固补丁）。
- EPUB 导入（真实样本）：Project Gutenberg 的 Alice's Adventures in Wonderland（EPUB3，15 个书脊页）→ 自动识别书名/作者/封面、跳过封面页；导入 13 页（Gutenberg 版权头页 + 12 章正文）+ 内封面共 14 页 IPA 通过自检。
- EPUB 页面交互（Playwright）：拖入后自动填入书名/作者/封面，手填书名不被覆盖；EPUB + MD / 两个 EPUB 混用返回中文错误；损坏或空 EPUB 在读取与生成阶段都有中文提示。
- 报刊杂志封面纯图片：`/api/preview` 返回的封面与 `fill_crop(封面, 180, 270)` 逐像素一致；生成的 `NewsstandIcon.png` / `@2x` / `~ipad` / `@2x~ipad` 四张图与对应尺寸裁切逐像素一致，无任何叠加文字或线条；页面已移除失效的「报刊封面底部小字」输入项。
- Termux 适配：字体候选覆盖 Termux / Android 系统路径（`otf-noto-sans-cjk` 实测 TTC 内选中 `Noto Sans CJK SC`），没有 Serif 时自动回退 Sans 并模拟渲染书名图成功；AES 用 `cryptography` 后端在无 pycryptodome 时同样可用。
- 听书按钮（书签旁蓝色喇叭）：在 `CRReaderViewController` 书签按钮右侧复用原账号按钮槽位，图标换成蓝色喇叭（RGB 20,132,255），恢复 `addTarget:action:forControlEvents:` 绑定（并恢复按钮 tag `0x71`，避免 1.7 去登录补丁把它改成 0），把 `openAccount` 入口改为跳转至注入的 Thumb-2 朗读代码（借 `CRAccountViewController viewDidLoad` 已禁用函数体，**2190 字节**；全局合成器指针放 `__DATA` 段末未占用零填充页 `0xc0f00`；**不再向 Mach-O 追加任何 dylib 加载命令**，运行到需要时再用 `NSBundle` 加载 `AVFoundation.framework`）。点一下用 iOS 系统 `AVSpeechSynthesizer` 朗读当前页文字，再点一下 `stopSpeakingAtBoundary:0` 停止；翻页后再点朗读新页。语速 0.35，离线可用、无需联网或密钥；取不到文字或系统语音类不存在时弹 `UIAlertView`（标题「听书」）提示原因。iOS 7+ 生效（iPhone 5 / iPad 均支持），armv6 老设备无此 API 时会弹提示不崩溃。**注意：这是苹果系统语音，不是微软 Edge 的「大声朗读」**（后者无本地 SDK 可嵌入）。
- 听书无声 / 无反应修复（v4）：① 初版底包只链接了 18 个系统框架、没有 `AVFoundation.framework`，`NSClassFromString(@"AVSpeechSynthesizer")` 静默返回 nil；② 注入代码误对 `AVSpeechSynthesizer` 实例调用了仅属于 `AVSpeechUtterance` 的 `setRate:`；③ `CFStringCreateWithBytes` 的栈参数只留了 4 字节，第 6 个参数 allocator 未置 NULL；④ 用 `r9` 长期保存全局指针但 `r9` 非 callee-saved，跨 `objc_msgSend` 会被破坏；⑤ 部分 `CFRelease` 使用了调用后被破坏的 `r2/r1`；⑥ v3 误把 `centerTextView` 当成 `CRReaderViewController` 的方法（实际属于 `CRBookScrollView`），每次点击都取不到文本且没有弹窗，表现为「完全没反应」。v4 已改为：取文本优先 `[[self book] attributedStringForBookmark:[self currentBookmark]]`，失败再遍历 `textView1/2/3` → `pageAttributedString`，全部失败弹标题为「听书」的提示框；首次朗读前补 `AVAudioSession setActive:YES error:`；恢复按钮 tag `0x71`；追加 `LC_LOAD_DYLIB`（AVFoundation）；`make_cfstr` 分配 8 字节并清零两个栈参数；全局指针改用 `r10`；全部 CFString 句柄改存 `callee-saved` 寄存器再释放；按正文是否含汉字自动选择 `zh-CN` / `en-US` 语音。
- 听书闪退修复（v5）：v4 已能进入注入代码，但两处 ARM ABI 细节会让点击后直接闪退：① 对 `rangeOfString:`（返回 8 字节 `NSRange`）用了普通 `objc_msgSend`，ARMv7 上结构体返回值必须走 `objc_msgSend_stret`（隐藏返回缓冲区占 `r0`），实参整体错位；② `setRate:` 的 `float` 参数按 AAPCS 应放 VFP `s0`，却写进了 `r2`。v5 改为用 `UTF8String` 扫描 UTF-8 首字节（`0xE4`–`0xE9`）判断是否含汉字，完全不再调用 `rangeOfString:`；`setRate:` 前用 `vmov s0, r2` 写入 `0.35f`。取文本顺序调整为：`self->_bookScrollView(0x98)` → `centerTextView` → `pageAttributedString.string`（当前页，最直接）→ `book/currentBookmark/attributedStringForBookmark:` → `textView1/2/3`；都失败才弹「未取到当前页文字」。全局合成器指针移到 `__DATA` 段末未占用零填充页 `0xc0f00`。底包与 Alice 验证包重新生成，1958 字节逐字节核对一致。
- iOS 7 启动闪退修复（v6）：v5 底包在 armv7 切片的 load commands 末尾追加了一条 `LC_LOAD_DYLIB /System/Library/Frameworks/AVFoundation.framework/AVFoundation`（ncmds 33→34、sizeofcmds 4072→4160，插入点紧挨 `LC_CODE_SIGNATURE` 且跨 0x1000 页边界），iOS 6 可正常加载，iOS 7 打开即崩。v6 不再改动机器头：恢复 33 条 load commands 原样，听书代码改为首次点击时 `[[NSBundle bundleWithPath:@"/System/Library/Frameworks/AVFoundation.framework"] load]` 运行时载入框架再重查 `NSClassFromString(@"AVSpeechSynthesizer")`（iOS 6 载入后仍无该类 → 照旧弹「系统语音不可用」）；同时给 armv7 切片做与 `ldid -S` 等价的 ad-hoc 重签（CodeDirectory `flags |= CS_ADHOC`、清零 5 个特殊槽位、去掉 CMS 块、按最终文件重算全部 201 页 SHA-1、回写 `LC_CODE_SIGNATURE.datasize`；签名块体积 0x2800 → 0x1470，原 `_CodeSignature` 目录仍删除），armv6 切片原始签名为悬空数据保持不动。底包 7.2 MB，armv7 校验：load commands 33/4072、无 AVFoundation 字符串、注入 2190 字节逐字节一致、201/201 页签名哈希一致；Alice 示例包二进制与底包逐字节一致。
- iOS 7 启动闪退二次排查（v7，非根因）：v6 把 dylib 去掉并手写了一套 ad-hoc 签名（`flags|=CS_ADHOC`、`nSpecialSlots=0`、删 CMS、把 `LC_CODE_SIGNATURE.datasize` 缩到 0x1470），iOS 7 设备打开仍闪退，当时怀疑 iOS 7 对签名块结构比 iOS 6 严格、非标准 CodeDirectory 会被 amfi 拒绝执行（**后经 v8 崩溃日志证明签名并非根因**）。v7 改用真正的 `ldid -S`（ldid 2.1.4）对 armv7 切片重签：CodeDirectory v20400（SHA-1 主目录 + SHA-256 alternate CD）、`nSpecialSlots=2`、identifier=`SteveJobs`、签名区 0x2ab0，`__LINKEDIT` 的 filesize/vsize 与 fat 头的切片 size 由 ldid 同步扩为 0xc3d0/0x10000 与 0xcb3d0（其他内容不动）；armv6 切片仍保持 1.7 原样（只有 3 处补丁，5 个字节）。校验：load commands 33/4072、armv7 201/201 页 SHA-1 一致、无 AVFoundation、注入 2190 字节逐字节一致、armv6 与原包 diff 仅 `0x5d54/0x15240/0x1b79a`。
- 网站改版为 haonp.top 风格并更名「Book工坊」：重写 `templates/index.html`、`static/style.css`，新增 `static/site.js`；保留 `app.js` 依赖的全部 id 与 `[data-preview]`；页脚逐字复制 haonp.top（波浪、站点名、计时器、萌 ICP 备案、GitHub 链接）放在 `index.html` 的 `<footer>`，可自行修改。首页「开始装订」「载入示例素材」改为药丸按钮；Playwright 验证桌面 1440（日间 / 夜间主题切换并写入 `localStorage`）与手机 390 两个宽度：无 JS 报错、无横向滚动、表单 / 上传 / 预览正常；`/api/build` 端到端重新生成一本测试书，输出名仍为 `书名_版本_报刊杂志.ipa`，自检通过。
- 重写网站专用底包：在 1.7 全部 15 项补丁基础上新增 2 处通用加固——`-[CRReaderViewController updateHeaderFooterInfoForChapter:]` 中 `hasPhotoGallery` 的相册/警告分支直接跳到函数尾声（避免换书后相册为空时走入 1.7 从未验证过的 `showWarningMessageDirectly:` 路径），`-[LSBook parseVocabulary]` 入口直接返回（彻底不依赖专有词表）；用 `make_book.build_epub` / `apply_assets` / `update_plists` 同一套生成器把底包内容重写为 3 章中性模板（无 `vocabulary.xml`、`gallery.plist` 空、图标/启动图/报刊封面中性），移除原书内容照片与摄影集封面，包体 25 MB → 7.2 MB。网站与命令行默认识别该底包，EPUB 导入与章节原稿两种模式回归通过。
- iOS 7 启动闪退真正根因（v8，依用户提供的崩溃日志）：设备 iPad3,1 / iOS 7.0.3 (11B511)，`EXC_BAD_ACCESS (SIGSEGV) KERN_INVALID_ADDRESS at 0x0408ca4c`，崩溃线程栈为 `-[LSChapter loadFromHTML:]` → 通知 → `-[CRBook onChapterParseComplete:]` → `CTFramesetterCreateWithAttributedString` → … → `CGFontGetGlyphAdvancesForStyle` → `libCGFreetype.A.dylib FT_Stream_ReadUShort`（+0x40）。即 iOS 7 的 CoreText 改用 libCGFreetype 惰性读取字体表，而底包的 `-[FontManager loadFontURL:]` 把字体文件的 `NSData.bytes + 0x400`（XinGothic.otf / XinGothic-Bold.otf 前 0x400 字节是私有头，之后是标准 OTTO，fontTools 可正常解析 17040 / 9895 glyphs）用 `CGDataProviderCreateWithData(NULL, ptr, len, NULL)` 交给 CGFont 后并不持存这份 data，data 释放后字体内存悬空，首次中文字体度量时 FreeType 读到已释放区域而崩。iOS 6 的 CoreText 不走 FreeType，故 iOS 6 正常、iOS 7 必崩——与听书代码、dylib、签名都无关（v5–v7 的归因均不成立）。v8 在 armv7 切片 VA `0x3c77c`（文件 0x3b77c，原 `blx CGDataProviderCreateWithData`）改成 `bl font_provider_wrap`（注入区 VA 0x6b5ce，文件 0x6a5ce，`push {r4,r5,r6,lr}` 起 0x3c 字节）：先 `malloc(len)` + `memcpy` 复制一份永不释放的字体数据，再把新指针交给原来的 `CGDataProviderCreateWithData`。听书代码 2190 → **2250 字节**，其余（load commands 33/4072、ldid 签名 201/201 页、armv6 切片）不变；崩溃日志中的 `CPU type ARM (Native)` 与包内 armv7 切片一致。
- 听书点击闪退修复（v9，依用户提供的崩溃日志）：iPad3,1 / iOS 7.0.3，点喇叭后 `EXC_BAD_ACCESS (SIGSEGV) KERN_INVALID_ADDRESS at 0xb7ba4366`，崩溃线程 `lr=0x6b05d` 正对应注入代码 VA `0x6b058` 的 `bl msgsend`，`r1=0x8f083` 指向 __objc_methname 里的 `centerTextView`，`r6=r0=0x10403832` 即 `[self+0x98]`。说明 v5 起的「方案一」`self->_bookScrollView(0x98)` 在 iOS 7 上并非 CRBookScrollView，`[sv centerTextView]` 在 objc_msgSend 内崩溃；iOS 6 上该偏移恰为 0，跳过方案一走方案二才只弹提示。v9 删掉方案一，直接走 iOS 6 已验证可用的 `[[self book] attributedStringForBookmark:[self currentBookmark]].string`；兜底改为对 `textView1/2/3`（实际是 `TCTextContainerView`，不是 `TCTextView`）调用它自己的 `accessibilityPageContent`（内部取文本 ivar 发 `string`），不再对容器误发 `pageAttributedString`。注入代码 2250 → **2111 字节**，`font_provider_wrap` 随之前移到 VA `0x6b54e`；听书入口、字体补丁、ldid 签名 201/201 页、armv6 切片均不变。
- 移除听书、改为关于按钮（v10，按用户要求）：iOS 7 点击听书仍崩溃后放弃朗读功能。删除 v3–v9 全部听书注入代码（AVSpeechSynthesizer / AVFoundation 运行时加载 / 音频会话 / 取文本逻辑等），改为 463 字节的 `about_info` 注入到同一死代码区 VA `0x6aff4`：入口仍借原账号按钮事件（`0x118a0` `b.w`，`0x1b7da` 恢复 `addTarget:action:forControlEvents:`），点击后用 `UIAlertView` 弹出标题「关于」、正文「官网：apple.haonp.top」、确认按钮「好」。按钮图标由喇叭换成蓝色圆圈 i（`btn_account.png` 20×19 / `@2x` 40×38）。v8 的字体持存补丁保留（`font_provider_wrap` 随代码前移到 VA `0x6b108`，`bl` 已重算）；ldid 签名 201/201 页、其余补丁、armv6 切片不变。
- 闪退修复（EPUB 导入）：1.7 底包每章正文首块固定是 `<h1>` 章节标题，标题内不含 `<br/>`，且底包的专有词表只含短词。旧版 EPUB 导入会输出 `<h1>…<br/>…</h1>`、以 `<h2>` 开头的章节（如 Project Gutenberg 版权页，此时章节 `content` 长度为 0）、并把整本书名当词条写入 `META-INF/vocabulary.xml`——这三处都是 1.7 底包从未走过的解析路径。现已：标题内换行折成空格；每章保证首个块为 `<h1>`（原 h1 在后方时前移，没有则补标题）；不再生成 `META-INF/vocabulary.xml`（`LSBook parseVocabulary` 对该文件不存在有保护）；IPA 内文件/目录权限对齐底包（0666 / 0777 并补目录条目）；`CFBundleName` 固定为 `SteveJobs`，长书名只写 `CFBundleDisplayName`。重建 Alice EPUB 包：14 页，所有非空章节以 `<h1>` 开头、标题内无 `<br/>`、无 `vocabulary.xml`、自检通过；章节原稿 md 模式回归通过。

## 注意

- 底包二进制**已用 `ldid -S` 标准签名**（见 v7），越狱设备（AppSync）可直接安装；网站构建若在环境里找到 `ldid` 且传入 `--sign` 会再签一次（Termux 可先 `pkg install -y ldid`）；用爱思助手 / 开发者证书重签也可。若手动替换底包或改动二进制，请重新执行 `ldid -S Payload/SteveJobs.app/SteveJobs`。
- 仅支持 32 位设备（armv6 / armv7）的 iOS 4–10；必须先有 **1.7 版**底包，1.2 原版会被拒绝。
- 新书请用不同的 `bundle_id`，这样可与旧书 / 旧阅读进度隔离；相同包名会覆盖安装。
- 专用底包已移除原书 25 张摄影照片、16 张摄影集封面与书名/logo 文字图；二进制里仍残留少量只读的唐茶文案（纠错邮箱、网址），登录入口已禁用，不影响使用。
- 单次上传上限 200 MB；封面建议 ≥ 1200×1800，图标建议 1024×1024 正方形。
- EPUB 导入只取正文内容并统一转成唐茶的章节版式，不保留原 EPUB 的 CSS / 字体排版；外部链接只留文字，文内锚点（脚注）保留；SVG 图片会跳过并给出提示；带 DRM / 加密的 EPUB 不支持（会提示没有可导入的章节）。
- 这是给自己用的本地工具，Flask 开发服务器足够；如果放到公网，请加登录鉴权并换 gunicorn 等 WSGI 服务器（同时注意底包版权，不要公开托管）。
