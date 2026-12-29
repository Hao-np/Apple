#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Book工坊一键换书脚本
================================================
默认以「换书网站/base.ipa」网站专用底包为模板（源自《乔布斯传》1.7 已适配二进制，
保留 iPhone 5 / iPad 适配、报刊杂志、去登录等全部补丁，并加固相册/词表路径、
清空原书内容与图片），把书名、作者、封面、图标、章节文字全部替换成新书，重新生成 IPA。
也兼容原始「乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa」作为 --base。

用法：
    python3 make_book.py init  ./新书素材            # 生成一套可直接试跑的示例书
    python3 make_book.py build ./新书素材 -o 新书.ipa  # 生成新书 IPA
    python3 make_book.py build ./新书素材 --base /path/to/1.7.ipa --sign

依赖：Python 3.8+、Pillow、pycryptodome（或 cryptography）
    pip3 install pillow pycryptodome
"""

import argparse
import base64
import hashlib
import html
import io
import json
import os
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
except ImportError:
    sys.exit("缺少 Pillow，请先执行：pip3 install pillow")

try:
    from Crypto.Cipher import AES as _AES
    from Crypto.Util.Padding import pad as _pad
except ImportError:
    _AES = None
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher as _Cipher, algorithms as _algo, modes as _modes
        from cryptography.hazmat.primitives import padding as _sympad
    except ImportError:
        _Cipher = None


APP_NAME_IN_IPA = "SteveJobs.app"
BIN_NAME = "SteveJobs"
BASE_VERSION = "1.7"

# 1.7 底包的二进制特征（两个架构切片内同步校验）
BIN_PROBES = [
    (0x3bf16, b"\xf4", "iPhone 5 页高 488 已生效"),
]

# 旧版 1.7 底包特征（登录按钮事件已移除）
LEGACY_BASE_PROBES = [
    (0x108a0, b"\x70\x47", "openAccount 已禁用"),
    (0x1b7da, b"\x00\xbf\x00\xbf", "登录按钮事件已移除"),
]

# 网站专用底包特征：通用加固 + 关于按钮（官网弹窗）
WEB_BASE_PROBES = [
    (0x15240, b"\xee\xe0", "相册/警告分支已跳过"),
    (0x5d54, b"\x70\x47", "专有词表解析已禁用"),
    (0x108a0, b"\x59\xf0\xa8\xbb", "关于按钮入口已绑定"),
    (0x1b7da, b"\x8a\xf0\xa0\xeb", "关于按钮事件已绑定"),
    (0x1b79a, b"\x71\x22", "账号按钮 tag 已恢复"),
    (0x69ff4, b"\xf0\xb5\x83\xb0", "关于弹窗代码已注入"),
]


def _probe_ok(data, slices, probes, slice_index=None):
    for i, (_, _, off, size, _) in enumerate(slices):
        if slice_index is not None and i != slice_index:
            continue
        for p, expected, _ in probes:
            if off + p + len(expected) > off + size or data[off + p : off + p + len(expected)] != expected:
                return False
    return True


def is_web_base(data, slices):
    return _probe_ok(data, slices, WEB_BASE_PROBES, slice_index=0) and _probe_ok(
        data, slices, WEB_BASE_PROBES[:2]
    )

# 图标尺寸
ICON_SIZES = {
    "Icon.png": 57,
    "Icon@2x.png": 114,
    "Icon-Small.png": 29,
    "Icon-Small@2x.png": 58,
    "Icon-Small-50.png": 50,
    "Icon-Small-50@2x.png": 100,
    "Icon-iPad.png": 72,
    "Icon-iPad@2x.png": 144,
}
ITUNES_ART = {"iTunesArtwork": 512, "iTunesArtwork@2x": 1024}

# 启动图（Default@2x 与 Default-568h@2x 同时是第一页封面背景）
LAUNCH_IMAGES = [
    ("Default.png", (320, 480)),
    ("Default@2x.png", (640, 1136)),
    ("Default-568h@2x.png", (640, 1136)),
    ("Default-Portrait~ipad.png", (768, 1024)),
    ("Default-Portrait@2x~ipad.png", (1536, 2048)),
    ("Default-Landscape~ipad.png", (1024, 768)),
    ("Default-Landscape@2x~ipad.png", (2048, 1536)),
]

# 封面顶部的「书名 | 作者」文字图
TITLE_IMAGES = {
    "title.png": (255, 16),
    "title@2x.png": (510, 32),
    "title~ipad.png": (509, 31),
    "title@2x~ipad.png": (1018, 62),
    "title_land~ipad.png": (431, 31),
    "title_land@2x~ipad.png": (862, 62),
}

# 封面底部 logo 图（默认置为透明，去掉“唐茶”）
LOGO_IMAGES = {
    "logo.png": (196, 22),
    "logo@2x.png": (392, 44),
    "logo~ipad.png": (225, 25),
    "logo@2x~ipad.png": (450, 50),
}

# 报刊杂志（Newsstand）封面图标
NEWSSTAND_IMAGES = {
    "NewsstandIcon.png": (90, 135),
    "NewsstandIcon@2x.png": (180, 270),
    "NewsstandIcon~ipad.png": (126, 189),
    "NewsstandIcon@2x~ipad.png": (252, 378),
}

FONT_CANDIDATES = {
    "serif": [
        "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
        "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "C:/Windows/Fonts/simsun.ttc",
        # Android：Termux 安装的 Noto Sans CJK（没有 Serif 时先顶用）
        "/data/data/com.termux/files/usr/share/fonts/OTC/NotoSansCJK-Bold.ttc",
        "/data/data/com.termux/files/usr/share/fonts/OTC/NotoSansCJK-Regular.ttc",
        # Android：系统自带的中文字体
        "/system/fonts/NotoSerifCJK-Regular.ttc",
        "/system/fonts/NotoSerifCJK-Bold.ttc",
        "/system/fonts/NotoSerifSC-Regular.otf",
    ],
    "sans": [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "C:/Windows/Fonts/msyh.ttc",
        "/data/data/com.termux/files/usr/share/fonts/OTC/NotoSansCJK-Regular.ttc",
        "/data/data/com.termux/files/usr/share/fonts/OTC/NotoSansCJK-Bold.ttc",
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/NotoSansCJK-Bold.ttc",
        "/system/fonts/NotoSansSC-Regular.otf",
    ],
}

_font_cache = {}


def log(msg):
    print("  " + msg)


def warn(msg):
    print("  [警告] " + msg)


# ----------------------------------------------------------------------------
# 加解密
# ----------------------------------------------------------------------------
def normalize_urn(u):
    u = (u or "").strip()
    if not u:
        return ""
    return u if u.lower().startswith("urn:uuid:") else "urn:uuid:" + u


def book_key(urn):
    """密钥 = md5(dc:identifier) 十六进制前 8 位大写 + 24 个 0x00"""
    h = hashlib.md5(urn.encode("utf-8")).hexdigest()[:8].upper()
    return h.encode("ascii").ljust(32, b"\x00")


def aes_encrypt(data, key):
    if _AES is not None:
        return _AES.new(key, _AES.MODE_CBC, b"\x00" * 16).encrypt(_pad(data, 16))
    if _Cipher is not None:
        padder = _sympad.PKCS7(128).padder()
        padded = padder.update(data) + padder.finalize()
        enc = _Cipher(_algo.AES(key), _modes.CBC(b"\x00" * 16)).encryptor()
        return enc.update(padded) + enc.finalize()
    raise RuntimeError("需要 pycryptodome 或 cryptography：pip3 install pycryptodome")


def aes_decrypt(data, key):
    if _AES is not None:
        return _AES.new(key, _AES.MODE_CBC, b"\x00" * 16).decrypt(data)
    if _Cipher is not None:
        dec = _Cipher(_algo.AES(key), _modes.CBC(b"\x00" * 16)).decryptor()
        padded = dec.update(data) + dec.finalize()
        unpadder = _sympad.PKCS7(128).unpadder()
        return unpadder.update(padded) + unpadder.finalize()
    raise RuntimeError("需要 pycryptodome 或 cryptography：pip3 install pycryptodome")


# ----------------------------------------------------------------------------
# 字体与图片工具
# ----------------------------------------------------------------------------
def find_font_file(kind):
    env = os.environ.get("BOOK_FONT_" + kind.upper(), "").strip()
    for p in ([env] if env else []) + FONT_CANDIDATES[kind]:
        if p and os.path.isfile(p):
            try:
                with open(p, "rb") as f:
                    if f.read(4):
                        return p
            except OSError:
                continue
    # 手机 / Termux 上可能没有宋体（Serif），用黑体（Sans）顶替，避免生成失败
    if kind == "serif":
        return find_font_file("sans")
    return None


def get_font(kind, size):
    size = max(4, int(size))
    key = (kind, size)
    if key in _font_cache:
        return _font_cache[key]
    path = find_font_file(kind)
    if not path:
        raise RuntimeError(
            "找不到中文字体：Termux 请执行 pkg install otf-noto-sans-cjk；"
            "Linux 安装 fonts-noto-cjk；也可用环境变量 BOOK_FONT_SERIF / BOOK_FONT_SANS 指定字体文件"
        )
    font = None
    if path.lower().endswith(".ttc"):
        for i in range(12):
            try:
                f = ImageFont.truetype(path, size, index=i)
            except Exception:
                break
            name = " ".join(f.getname() or [])
            if " SC" in name or "Simplified" in name:
                font = f
                break
        if font is None:
            font = ImageFont.truetype(path, size)
    else:
        font = ImageFont.truetype(path, size)
    _font_cache[key] = font
    return font


def parse_color(s, default=(52, 152, 219, 255)):
    if not s:
        return default
    s = s.strip()
    if s.startswith("#"):
        h = s[1:]
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        if len(h) == 6:
            return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)
        if len(h) == 8:
            return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(h[6:8], 16))
    return default


def fill_crop(im, w, h):
    """等比缩放铺满 w×h 后居中裁切。"""
    im = im.convert("RGB")
    ratio = max(w / im.width, h / im.height)
    nw, nh = max(w, int(round(im.width * ratio))), max(h, int(round(im.height * ratio)))
    big = im.resize((nw, nh), Image.Resampling.LANCZOS)
    x = (nw - w) // 2
    y = (nh - h) // 2
    return big.crop((x, y, x + w, y + h))


def save_png(im, path, mode=None):
    if mode:
        im = im.convert(mode)
    im.save(path, "PNG", optimize=True)


def make_placeholder_cover(w, h, title, author, accent):
    """没有封面图时生成一张简洁的渐变封面。"""
    top = (28, 36, 48)
    bottom = (10, 13, 18)
    im = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(im)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    # 竖向色带
    d.rectangle([0, 0, int(w * 0.018), h], fill=accent[:3])
    # 书名
    size = int(w * 0.115)
    while size > 16:
        f = get_font("serif", size)
        if f.getlength(title) <= w * 0.82:
            break
        size -= 2
    f = get_font("serif", size)
    tw = f.getlength(title)
    d.text(((w - tw) / 2 + w * 0.012, h * 0.36), title, font=f, fill=(255, 255, 255))
    if author:
        fa = get_font("sans", max(16, int(w * 0.045)))
        aw = fa.getlength(author)
        d.text(((w - aw) / 2 + w * 0.012, h * 0.36 + size * 1.5), author, font=fa, fill=(215, 205, 190))
    d.rectangle([int(w * 0.2), int(h * 0.62), int(w * 0.8), int(h * 0.62) + max(2, int(h * 0.003))], fill=accent[:3])
    ft = get_font("sans", max(14, int(w * 0.035)))
    tag = "电 子 书"
    tw = ft.getlength(tag)
    d.text(((w - tw) / 2 + w * 0.012, h * 0.64), tag, font=ft, fill=(235, 225, 215))
    return im


def make_placeholder_icon(im_cover, title, accent):
    """没有图标时：用封面中心裁切；封面是占位图则用首字做图标。"""
    side = min(im_cover.size)
    x = (im_cover.width - side) // 2
    y = (im_cover.height - side) // 2
    return im_cover.crop((x, y, x + side, y + side))


# ----------------------------------------------------------------------------
# 文字图（title*.png / logo*.png）
# ----------------------------------------------------------------------------
def render_title_image(w, h, title, author, light_bg=False):
    """1:1 生成「书名 | 作者」带阴影的透明文字图。light_bg=True（封面顶部较亮）时用深色字。"""
    ss = 2
    W, H = w * ss, h * ss
    title = title or ""
    author = author or ""
    sep = " ｜ " if author else ""

    if light_bg:
        c_title, c_sep, c_author, c_shadow = (55, 55, 55, 248), (90, 90, 90, 160), (68, 68, 68, 225), (255, 255, 255, 220)
    else:
        c_title, c_sep, c_author, c_shadow = (250, 250, 250, 248), (255, 255, 255, 140), (228, 228, 228, 220), (0, 0, 0, 215)

    def measure(size):
        ft = get_font("sans", size * 0.78)
        fs = get_font("sans", size * 0.62)
        fa = get_font("sans", size * 0.68)
        total = ft.getlength(title) + (fs.getlength(sep) + fa.getlength(author) if author else 0)
        return ft, fs, fa, total

    size = int(H * 0.86)
    while size > 6:
        ft, fs, fa, total = measure(size)
        if total <= W * 0.985:
            break
        size -= 1
    ft, fs, fa, total = measure(size)

    segs = [(title, ft, c_title)]
    if author:
        segs.append((sep, fs, c_sep))
        segs.append((author, fa, c_author))

    # 阴影层（柔和投影）
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ds = ImageDraw.Draw(shadow)
    x = 0.0
    y = H / 2
    off = max(1, int(H * 0.055))
    for text, f, _ in segs:
        ds.text((x, y + off), text, font=f, fill=c_shadow, anchor="lm")
        x += f.getlength(text)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=max(0.8, H * 0.045)))

    base = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    base = Image.alpha_composite(base, shadow)
    d = ImageDraw.Draw(base)
    x = 0.0
    for text, f, color in segs:
        d.text((x, y), text, font=f, fill=color, anchor="lm")
        x += f.getlength(text)
    return base.resize((w, h), Image.Resampling.LANCZOS)


def render_logo_image(w, h, logo_im):
    """将自定义 logo 等比缩放入原 logo 画布；没有则返回全透明图。"""
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    if logo_im is None:
        return canvas
    lw, lh = logo_im.size
    ratio = min(w / lw, h / lh)
    nw, nh = max(1, int(round(lw * ratio))), max(1, int(round(lh * ratio)))
    resized = logo_im.convert("RGBA").resize((nw, nh), Image.Resampling.LANCZOS)
    canvas.alpha_composite(resized, ((w - nw) // 2, (h - nh) // 2))
    return canvas


def render_newsstand(cover_im, w, h):
    """报刊杂志（Newsstand）封面图标：只用封面原图居中裁切铺满，不叠加文字、书脊、线条或刊脚。"""
    return fill_crop(cover_im.convert("RGB"), w, h)

# ----------------------------------------------------------------------------
# 章节解析
# ----------------------------------------------------------------------------
IMAGE_RE = re.compile(r"^!\[(.*?)\]\((.*?)\)\s*$")
CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]")


def smart_join(lines):
    out = ""
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        if not out:
            out = ln
        elif CJK_RE.search(out[-1]) or CJK_RE.search(ln[0]):
            out += ln
        else:
            out += " " + ln
    return out


def inline_md(s):
    s = html.escape(s, quote=False)
    s = re.sub(r"\*\*(.+?)\*\*", r'<span class="tc-bold">\1</span>', s)
    s = re.sub(r"(?<!\*)\*(?!\*)(.+?)\*(?!\*)", r"<em>\1</em>", s)
    return s


def wrap_xhtml(title, body_html, body_class=""):
    cls = f' class="{body_class}"' if body_class else ""
    return (
        '<html xmlns="http://www.w3.org/1999/xhtml">\n'
        "<head>\n"
        f"  <title>{html.escape(title, quote=False)}</title>\n"
        "</head>\n\n"
        f"<body{cls}>\n"
        f"{body_html.rstrip()}\n"
        "</body>\n"
        "</html>\n"
    )


class Chapter:
    def __init__(self, stem, title, xhtml):
        self.stem = stem
        self.title = title
        self.xhtml = xhtml


def parse_markdown_chapter(text, default_title, book_dir, copy_image):
    """把一篇 .md/.txt 转成唐茶阅读器可解析的 XHTML。"""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    title = None
    body_class = ""
    body_parts = []
    para_buf = []
    list_tag = None
    list_re = re.compile(r"^([-*+]|\d+[.)])\s+(.*)$")

    def flush_para():
        if para_buf:
            body_parts.append("  <p>" + inline_md(smart_join(para_buf)) + "</p>")
            para_buf.clear()

    def close_list():
        nonlocal list_tag
        if list_tag:
            body_parts.append(f"  </{list_tag}>")
            list_tag = None

    for raw in lines:
        line = raw.rstrip()
        stripped = line.strip()

        if not stripped:
            flush_para()
            close_list()
            continue

        if stripped.startswith("@"):
            flush_para()
            close_list()
            cmd = stripped[1:].strip().lower()
            if cmd == "front":
                body_class = "tc-front-page"
            elif cmd == "colophon":
                body_class = "tc-front-page tc-colophon"
            # 其它 @ 指令直接忽略，方便写注释
            continue

        m_list = list_re.match(stripped)
        if m_list and not stripped.startswith("**"):
            flush_para()
            tag = "ul" if m_list.group(1) in "-*+" else "ol"
            if list_tag != tag:
                close_list()
                body_parts.append(f"  <{tag}>")
                list_tag = tag
            body_parts.append(f"    <li>{inline_md(m_list.group(2).strip())}</li>")
            continue

        if stripped.startswith("# "):
            flush_para()
            close_list()
            heading = stripped[2:].strip()
            if title is None:
                title = heading
                body_parts.append(f"  <h1>{html.escape(heading, quote=False)}</h1>")
            else:
                body_parts.append(f"  <h2>{html.escape(heading, quote=False)}</h2>")
            continue

        if stripped.startswith("## "):
            flush_para()
            close_list()
            body_parts.append(f"  <h2>{html.escape(stripped[3:].strip(), quote=False)}</h2>")
            continue

        if stripped.startswith(">"):
            flush_para()
            close_list()
            quote_text = stripped[1:].strip()
            body_parts.append(f'  <p class="tc-single-page-quote">{inline_md(quote_text)}</p>')
            continue

        if stripped in ("---", "***", "___"):
            flush_para()
            close_list()
            continue

        m = IMAGE_RE.match(stripped)
        if m:
            flush_para()
            close_list()
            caption, src = m.group(1).strip(), m.group(2).strip()
            name = copy_image(src)
            cap = html.escape(caption, quote=False)
            cap_attr = html.escape(caption, quote=True)
            fig = f'  <p class="tc-figure">\n<img alt="{cap_attr}" src="../images/{name}"/>'
            if caption:
                fig += f'\n<caption>{cap}</caption>'
            fig += "\n</p>"
            body_parts.append(fig)
            continue

        if stripped.startswith("<"):
            flush_para()
            close_list()
            body_parts.append(line)
            continue

        close_list()
        para_buf.append(line)

    flush_para()
    close_list()
    if title is None:
        title = default_title
    return wrap_xhtml(title, "\n\n".join(body_parts), body_class), title


def natural_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def strip_tags(s):
    return html.unescape(re.sub(r"<[^>]+>", "", s)).strip()


# ----------------------------------------------------------------------------
# EPUB 导入：把一本 EPUB 按书脊/目录拆成唐茶章节，抽取文字、图片与脚注
# ----------------------------------------------------------------------------
_EPUB_BLOCK_TAGS = {
    "p", "div", "section", "article", "main", "header", "footer", "aside",
    "blockquote", "figure", "figcaption", "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tfoot", "tr", "td", "th", "pre", "hr",
    "h1", "h2", "h3", "h4", "h5", "h6", "nav", "center", "address", "hgroup",
    "details",
}
_EPUB_SKIP_TAGS = {
    "script", "style", "head", "title", "meta", "link", "noscript", "template",
    "iframe", "object", "embed", "audio", "video", "source", "canvas", "svg",
    "rt", "rp", "nav", "footer",
}
_EPUB_VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
}
_TITLE_PUNCT_RE = re.compile(
    r"[\s\u3000:：·•、,，.。!！?？\-—–_~～'\"“”‘’《》〈〉()（）\[\]【】]+"
)


def _norm_ws(s):
    return re.sub(r"\s+", " ", s or "").strip()


def _title_key(s):
    return _TITLE_PUNCT_RE.sub("", (s or "")).lower()


def _local_name(tag):
    return (tag or "").rsplit("}", 1)[-1].split(":")[-1].lower()


def _zip_resolve(base_file, href):
    """把 href 解析成 ZIP 内路径：去 #/查询串、URL 解码、处理 .. 与 ./。"""
    href = (href or "").strip().split("#", 1)[0].split("?", 1)[0]
    if not href:
        return ""
    href = unquote(href).replace("\\", "/")
    parts = base_file.split("/")[:-1] if base_file else []
    out = []
    for seg in parts + href.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if out:
                out.pop()
        else:
            out.append(seg)
    return "/".join(out)


class _BookNode:
    __slots__ = ("tag", "attrs", "children")

    def __init__(self, tag, attrs=None):
        self.tag = tag
        self.attrs = attrs or {}
        self.children = []


class _BookHTMLParser(HTMLParser):
    """宽松的 HTML/XHTML 解析器：容忍未闭合标签，生成简单节点树。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _BookNode("#root")
        self._stack = [self.root]

    @staticmethod
    def _tag(tag):
        tag = (tag or "").lower()
        return tag.split(":", 1)[1] if ":" in tag else tag

    def handle_starttag(self, tag, attrs):
        tag = self._tag(tag)
        node = _BookNode(tag, {k.lower(): (v or "") for k, v in attrs})
        self._stack[-1].children.append(node)
        if tag not in _EPUB_VOID_TAGS:
            self._stack.append(node)

    def handle_startendtag(self, tag, attrs):
        tag = self._tag(tag)
        node = _BookNode(tag, {k.lower(): (v or "") for k, v in attrs})
        self._stack[-1].children.append(node)

    def handle_endtag(self, tag):
        tag = self._tag(tag)
        for i in range(len(self._stack) - 1, 0, -1):
            if self._stack[i].tag == tag:
                del self._stack[i:]
                return

    def handle_data(self, data):
        if data:
            self._stack[-1].children.append(data)

    def handle_entityref(self, name):
        # 未知实体按字面量保留，转义后仍是合法 XHTML
        self._stack[-1].children.append(f"&amp;{name};")

    def handle_charref(self, name):
        self._stack[-1].children.append(f"&amp;#{name};")

    def handle_comment(self, data):
        pass

    def handle_decl(self, decl):
        pass

    def unknown_decl(self, data):
        pass


def _parse_html_tree(text):
    parser = _BookHTMLParser()
    try:
        parser.feed(text or "")
        parser.close()
    except Exception:
        pass
    return parser.root


def _decode_doc(data):
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig", errors="replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    m = re.search(rb'encoding=["\']([A-Za-z0-9._-]+)["\']', data[:400])
    encs = ([m.group(1).decode("ascii", "ignore")] if m else []) + ["utf-8", "gb18030", "big5"]
    for enc in encs:
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def _find_first(node, tag):
    for c in node.children:
        if isinstance(c, _BookNode):
            if c.tag == tag:
                return c
            r = _find_first(c, tag)
            if r is not None:
                return r
    return None


def _iter_nodes(node, tags=None):
    for c in node.children:
        if isinstance(c, _BookNode):
            if tags is None or c.tag in tags:
                yield c
            yield from _iter_nodes(c, tags)


def _is_hidden(node):
    a = node.attrs
    if "hidden" in a:
        return True
    if (a.get("aria-hidden") or "").lower() == "true":
        return True
    style = (a.get("style") or "").replace(" ", "").lower()
    return "display:none" in style or "visibility:hidden" in style


def _is_pagebreak(node):
    etype = (node.attrs.get("epub:type") or "").lower().split()
    if "pagebreak" in etype or "page-break" in etype:
        return True
    cls = (node.attrs.get("class") or "").lower()
    return cls in ("pagebreak", "page-break", "page-break-before", "page-break-after")


def _plain_text(node):
    if isinstance(node, str):
        return node
    if node.tag in _EPUB_SKIP_TAGS or _is_hidden(node):
        return ""
    return "".join(_plain_text(c) for c in node.children)


def _raw_text(node):
    if isinstance(node, str):
        return node
    if node.tag in ("script", "style", "head", "title", "rt", "rp"):
        return ""
    if node.tag == "br":
        return "\n"
    sep = "\n" if node.tag in ("p", "div", "li", "tr") else ""
    inner = "".join(_raw_text(c) for c in node.children)
    return inner + sep


class _InlineWriter:
    """内联序列化：折叠空白，中文与英文/数字之间不额外插空格，保留标签。"""

    def __init__(self):
        self.parts = []
        self.pending = False
        self.pending_nl = False
        self.last = ""
        self.visible = False

    def _flush_pending(self):
        pass

    def text(self, s):
        for tok in re.split(r"(\s+)", s):
            if not tok:
                continue
            if tok[0].isspace():
                if self.visible:
                    self.pending = True
                    if "\n" in tok or "\t" in tok:
                        self.pending_nl = True
                continue
            if self.pending:
                # 仅丢弃「换行/缩进」造成的 CJK–CJK 空白；原文里手打的空格保留
                drop = (
                    self.pending_nl and self.last
                    and CJK_RE.match(self.last) and CJK_RE.match(tok[0])
                )
                if self.last and not drop:
                    self.parts.append(" ")
                self.pending = False
                self.pending_nl = False
            self.parts.append(html.escape(tok, quote=False))
            self.last = tok[-1]
            self.visible = True

    def tag(self, s):
        # 空白留到下一个可见文字再决定，避免「中文 <em>English</em>」丢空格
        self.parts.append(s)

    def br(self):
        self.pending = False
        self.pending_nl = False
        self.parts.append("<br/>")
        self.last = ""
        self.visible = True

    def html(self):
        return "".join(self.parts).strip()


def _inline_node(node, w, ctx, in_sup=False):
    if isinstance(node, str):
        w.text(node)
        return
    tag = node.tag
    if tag in _EPUB_SKIP_TAGS or _is_hidden(node) or _is_pagebreak(node):
        return
    if tag == "br":
        w.br()
        return
    if tag == "img":
        return
    if tag in ("strong", "b"):
        w.tag('<span class="tc-bold">')
        for c in node.children:
            _inline_node(c, w, ctx)
        w.tag("</span>")
        return
    if tag in ("em", "i"):
        w.tag("<em>")
        for c in node.children:
            _inline_node(c, w, ctx)
        w.tag("</em>")
        return
    if tag in ("sup", "sub"):
        w.tag(f"<{tag}>")
        for c in node.children:
            _inline_node(c, w, ctx, in_sup=(tag == "sup"))
        w.tag(f"</{tag}>")
        return
    if tag in ("ruby", "rb"):
        for c in node.children:
            if isinstance(c, _BookNode) and c.tag in ("rt", "rp"):
                continue
            _inline_node(c, w, ctx)
        return
    if tag in ("rt", "rp"):
        return
    if tag == "a":
        href = (node.attrs.get("href") or "").strip()
        if href.startswith("#"):
            cls = (node.attrs.get("class") or "").lower()
            etype = (node.attrs.get("epub:type") or node.attrs.get("role") or "").lower()
            is_note = in_sup or any(
                k in cls or k in etype
                for k in ("footnote", "noteref", "endnote", "rearnote", "doc-noteref")
            )
            attr = ' class="tc-footnote-link"' if is_note else ""
            w.tag(f'<a{attr} href="{html.escape(href, quote=True)}">')
            for c in node.children:
                _inline_node(c, w, ctx)
            w.tag("</a>")
            return
        # 外链在重新分章后无法保留，只留下文字
    for c in node.children:
        _inline_node(c, w, ctx)


def _render_inline(nodes, ctx):
    w = _InlineWriter()
    for n in nodes:
        _inline_node(n, w, ctx)
    return w.html()


def _has_image(node):
    return any(True for _ in _iter_nodes(node, {"img"}))


def _emit_figure(img, out, ctx, caption=None):
    src = (img.attrs.get("src") or img.attrs.get("data-src") or "").strip()
    if not src:
        return
    name = ctx["register"](src)
    if not name:
        return
    cap = _norm_ws(caption) if caption else ""
    if not cap:
        cap = _norm_ws(img.attrs.get("alt") or "")
    alt_attr = html.escape(cap, quote=True)
    cap_html = html.escape(cap, quote=False)
    fig = f'  <p class="tc-figure">\n<img alt="{alt_attr}" src="../images/{name}"/>'
    if cap:
        fig += f"\n<caption>{cap_html}</caption>"
    fig += "\n</p>"
    out.append(fig)


def _emit_flow(children, out, ctx, caption=None):
    """把一串混合内容输出为段落；遇到图片切成 tc-figure。"""
    buf = []

    def flush():
        if buf:
            txt = _render_inline(buf, ctx).strip()
            if txt and txt.replace("<br/>", "").strip():
                out.append(f"  <p>{txt}</p>")
            buf.clear()

    for c in children:
        if isinstance(c, _BookNode):
            if c.tag == "img":
                flush()
                _emit_figure(c, out, ctx, caption=caption)
                continue
            if c.tag in _EPUB_BLOCK_TAGS:
                flush()
                if c.tag == "figcaption":
                    continue
                _emit_block(c, out, ctx)
                continue
            if c.tag in _EPUB_SKIP_TAGS or _is_hidden(c) or _is_pagebreak(c):
                continue
            if _has_image(c):
                flush()
                _emit_flow(c.children, out, ctx, caption=caption)
                continue
        buf.append(c)
    flush()


def _emit_paragraph(node, out, ctx):
    before = len(out)
    _emit_flow(node.children, out, ctx)
    pid = node.attrs.get("id")
    if pid and len(out) > before and out[before].startswith("  <p>"):
        out[before] = f'  <p id="{html.escape(pid, quote=True)}">' + out[before][5:]


def _list_is_footnote(node):
    cls = (node.attrs.get("class") or "").lower()
    etype = (node.attrs.get("epub:type") or "").lower()
    if any(k in cls or k in etype for k in ("footnote", "endnote", "rearnote", "tc-footnote")):
        return True
    for li in _iter_nodes(node, {"li"}):
        lid = (li.attrs.get("id") or "").lower()
        if lid.startswith(("footnote", "fn", "note", "endnote")):
            return True
    return False


def _emit_list_items(node, out, ctx):
    for li in node.children:
        if not (isinstance(li, _BookNode) and li.tag == "li"):
            continue
        parts = [c for c in li.children if not (isinstance(c, _BookNode) and c.tag in ("ul", "ol"))]
        nested = [c for c in li.children if isinstance(c, _BookNode) and c.tag in ("ul", "ol")]
        inner = _render_inline(parts, ctx).strip()
        lid = li.attrs.get("id") or ""
        idattr = f' id="{html.escape(lid, quote=True)}"' if lid else ""
        if inner:
            out.append(f"    <li{idattr}>{inner}")
            for nl in nested:
                _emit_list(nl, out, ctx)
            out.append("    </li>")
        else:
            for nl in nested:
                _emit_list(nl, out, ctx)


def _emit_list(node, out, ctx):
    tag = "ol" if node.tag == "ol" else "ul"
    cls = ' class="tc-footnote"' if _list_is_footnote(node) else ""
    lines = [f"  <{tag}{cls}>"]
    _emit_list_items(node, lines, ctx)
    lines.append(f"  </{tag}>")
    out.append("\n".join(lines))


def _emit_table(node, out, ctx):
    for tr in _iter_nodes(node, {"tr"}):
        cells = [
            c for c in tr.children
            if isinstance(c, _BookNode) and c.tag in ("td", "th")
        ]
        row = []
        for c in cells:
            t = _render_inline(c.children, ctx).strip()
            if t:
                row.append(t)
        if row:
            out.append("  <p>" + " ｜ ".join(row) + "</p>")


def _emit_pre(node, out, ctx):
    lines = _raw_text(node).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    lines = [ln.rstrip() for ln in lines]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    if lines:
        out.append("  <p>" + "<br/>".join(html.escape(ln, quote=False) for ln in lines) + "</p>")


def _emit_figure_block(node, out, ctx):
    cap = ""
    rest = []
    for c in node.children:
        if isinstance(c, _BookNode) and c.tag == "figcaption":
            if not cap:
                cap = _plain_text(c)
        else:
            rest.append(c)
    _emit_flow(rest, out, ctx, caption=cap)


def _emit_block(node, out, ctx):
    tag = node.tag
    if _is_hidden(node) or _is_pagebreak(node) or tag in _EPUB_SKIP_TAGS:
        return
    if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
        txt = _render_inline(node.children, ctx).strip()
        if not txt:
            return
        # 底包所有标题内都没有 <br/>。标题里的换行统一折成空格，
        # 避免生成「<h1>…<br/>…</h1>」这种底包从未出现过、解析器未验证过的结构。
        txt = re.sub(r"\s*<br\s*/?>\s*", " ", txt).strip()
        if not txt:
            return
        hid = node.attrs.get("id") or ""
        idattr = f' id="{html.escape(hid, quote=True)}"' if hid else ""
        st = ctx["state"]
        if not st["title_emitted"] and _title_key(_plain_text(node)) == _title_key(st["title"]):
            out.append(f"  <h1{idattr}>{txt}</h1>")
            st["title_emitted"] = True
        else:
            out.append(f"  <h2{idattr}>{txt}</h2>")
        return
    if tag == "p":
        _emit_paragraph(node, out, ctx)
        return
    if tag in ("div", "section", "article", "main", "header", "aside", "center", "address", "hgroup", "details"):
        _walk_blocks(node.children, out, ctx)
        return
    if tag == "blockquote":
        sub = []
        _walk_blocks(node.children, sub, ctx)
        if sub:
            out.append("  <blockquote>\n" + "\n".join(sub) + "\n  </blockquote>")
        return
    if tag in ("ul", "ol"):
        _emit_list(node, out, ctx)
        return
    if tag == "dl":
        for c in node.children:
            if not isinstance(c, _BookNode):
                continue
            t = _render_inline(c.children, ctx).strip()
            if not t:
                continue
            if c.tag == "dt":
                out.append(f'  <p><span class="tc-bold">{t}</span></p>')
            elif c.tag == "dd":
                out.append(f"  <p>{t}</p>")
        return
    if tag == "figure":
        _emit_figure_block(node, out, ctx)
        return
    if tag == "img":
        _emit_figure(node, out, ctx)
        return
    if tag == "table":
        _emit_table(node, out, ctx)
        return
    if tag == "pre":
        _emit_pre(node, out, ctx)
        return
    if tag in ("hr", "figcaption"):
        return
    _emit_flow(node.children, out, ctx)


def _walk_blocks(children, out, ctx):
    buf = []

    def flush():
        if buf:
            _emit_flow(list(buf), out, ctx)
            buf.clear()

    for c in children:
        if isinstance(c, _BookNode):
            if c.tag in _EPUB_BLOCK_TAGS and not _is_hidden(c) and not _is_pagebreak(c):
                flush()
                _emit_block(c, out, ctx)
                continue
            if c.tag in _EPUB_SKIP_TAGS or _is_hidden(c) or _is_pagebreak(c):
                continue
        buf.append(c)
    flush()


class _EpubImporter:
    def __init__(self, epub_path, img_dir):
        self.path = Path(epub_path)
        self.z = zipfile.ZipFile(self.path)
        self.names = self.z.namelist()
        self.lower_names = {n.lower(): n for n in self.names}
        self.img_dir = Path(img_dir)
        self.img_dir.mkdir(parents=True, exist_ok=True)
        self.title = ""
        self.author = ""
        self.language = ""
        self.opf_path = ""
        self.manifest = {}        # id -> dict(href, path, media, props, is_html)
        self.spine = []           # [(idref, linear)]
        self.toc = {}             # canonical zip path -> label
        self.skip_docs = set()
        self.cover_docs = []      # guide <reference type="cover"> 指向的页面
        self.cover_paths = []     # 候选封面图
        self._page_cover_path = ""
        self.images = []          # [(name, Path)]
        self._img_cache = {}      # zip 路径或 data URI -> 输出名
        self._img_failed = set()
        self._warned = set()
        self.warnings = []

    def close(self):
        try:
            self.z.close()
        except Exception:
            pass

    # ---------------- 基础读取 ----------------
    def _canon(self, name):
        if name in self.lower_names.values():
            return name
        return self.lower_names.get(name.lower(), name)

    def _read(self, name):
        real = name if name in self.names else self.lower_names.get(name.lower())
        if not real:
            return None
        try:
            return self.z.read(real)
        except Exception:
            return None

    def _note(self, msg):
        if msg not in self._warned and len(self.warnings) < 8:
            self._warned.add(msg)
            self.warnings.append(msg)

    # ---------------- 结构解析 ----------------
    def load_structure(self):
        container = self._read("META-INF/container.xml")
        opf_path = ""
        if container:
            try:
                root = ET.fromstring(_decode_doc(container))
                for el in root.iter():
                    if _local_name(el.tag) == "rootfile" and el.attrib.get("full-path"):
                        opf_path = el.attrib["full-path"]
                        break
            except ET.ParseError:
                opf_path = ""
        if not opf_path:
            opf_path = next((n for n in self.names if n.lower().endswith(".opf")), "")
        if not opf_path:
            raise RuntimeError("不是标准 EPUB：缺少 content.opf 清单文件")
        self.opf_path = self._canon(opf_path)
        data = self._read(self.opf_path)
        if data is None:
            raise RuntimeError("EPUB 清单文件读取失败：" + opf_path)
        try:
            root = ET.fromstring(_decode_doc(data))
        except ET.ParseError as e:
            raise RuntimeError("EPUB 的 content.opf 无法解析：" + str(e))

        meta_cover_id = ""
        spine_toc_id = ""
        guide_refs = []
        for el in root.iter():
            ln = _local_name(el.tag)
            if ln == "title" and not self.title:
                self.title = _norm_ws("".join(el.itertext()))
            elif ln == "creator" and not self.author:
                self.author = _norm_ws("".join(el.itertext()))
            elif ln == "language" and not self.language:
                self.language = _norm_ws("".join(el.itertext()))
            elif ln == "meta" and (el.attrib.get("name") or "").lower() == "cover":
                meta_cover_id = el.attrib.get("content") or ""
            elif ln == "item":
                href = el.attrib.get("href") or ""
                media = (el.attrib.get("media-type") or "").lower()
                item_id = el.attrib.get("id") or ""
                props = el.attrib.get("properties") or ""
                path = self._canon(_zip_resolve(self.opf_path, href)) if href else ""
                is_html = (
                    "html" in media
                    or path.lower().endswith((".xhtml", ".html", ".htm"))
                )
                if item_id:
                    self.manifest[item_id] = {
                        "href": href, "path": path, "media": media,
                        "props": props, "is_html": is_html and bool(path),
                    }
            elif ln == "spine":
                spine_toc_id = el.attrib.get("toc") or spine_toc_id
            elif ln == "itemref":
                idref = el.attrib.get("idref") or ""
                if idref:
                    self.spine.append((idref, el.attrib.get("linear") or "yes"))
            elif ln == "reference":
                guide_refs.append((el.attrib.get("type") or "", el.attrib.get("href") or ""))

        # 封面图与跳过的页面（封面页 / 目录页 / EPUB3 导航文档）
        if meta_cover_id and meta_cover_id in self.manifest:
            it = self.manifest[meta_cover_id]
            if it["path"] and not it["is_html"]:
                self.cover_paths.append(it["path"])
        for it in self.manifest.values():
            props = it["props"].split()
            if "cover-image" in props and it["path"] and not it["is_html"]:
                self.cover_paths.append(it["path"])
        for it in self.manifest.values():
            props = it["props"].split()
            if "nav" in props and it["is_html"] and it["path"]:
                self.skip_docs.add(it["path"])
        for rtype, href in guide_refs:
            rtype = rtype.lower()
            if rtype not in ("cover", "toc") or not href:
                continue
            p = self._canon(_zip_resolve(self.opf_path, href))
            if rtype == "cover":
                self.cover_docs.append(p)
            self.skip_docs.add(p)
        if not self.cover_paths:
            for it in self.manifest.values():
                if it["path"] and not it["is_html"] and "cover" in Path(it["href"]).name.lower():
                    self.cover_paths.append(it["path"])
                    break

        # 目录：先 NCX，再 EPUB3 nav（只补缺）
        ncx_item = self.manifest.get(spine_toc_id) if spine_toc_id else None
        if ncx_item is None:
            ncx_item = next(
                (
                    it for it in self.manifest.values()
                    if it["path"] and (
                        "dtbncx" in it["media"] or it["path"].lower().endswith(".ncx")
                    )
                ),
                None,
            )
        if ncx_item and ncx_item["path"]:
            data_ncx = self._read(ncx_item["path"])
            if data_ncx:
                self._parse_ncx(ncx_item["path"], data_ncx)
        for it in self.manifest.values():
            if "nav" in it["props"].split() and it["is_html"] and it["path"]:
                data_nav = self._read(it["path"])
                if data_nav:
                    self._parse_nav(it["path"], data_nav)

    def _parse_ncx(self, ncx_path, data):
        text = _decode_doc(data)
        parsed = False
        try:
            root = ET.fromstring(text)
            for el in root.iter():
                if _local_name(el.tag) != "navpoint":
                    continue
                src = ""
                label = ""
                for sub in el.iter():
                    sln = _local_name(sub.tag)
                    if sln == "content" and not src:
                        src = sub.attrib.get("src") or ""
                    elif sln == "navlabel" and not label:
                        for t in sub.iter():
                            if _local_name(t.tag) == "text":
                                label = _norm_ws("".join(t.itertext()))
                                break
                    if src and label:
                        break
                if not src:
                    continue
                p = self._canon(_zip_resolve(ncx_path, src))
                if label and p not in self.toc:
                    self.toc[p] = label
            parsed = True
        except ET.ParseError:
            parsed = False
        if parsed:
            return
        for block in re.findall(r"<navPoint\b[^>]*>.*?</navPoint>", text, re.S | re.I):
            m_src = re.search(r'<content\b[^>]*src="([^"]+)"', block, re.I)
            m_txt = re.search(r"<text>(.*?)</text>", block, re.S | re.I)
            if not m_src:
                continue
            p = self._canon(_zip_resolve(ncx_path, m_src.group(1)))
            label = _norm_ws(strip_tags(m_txt.group(1))) if m_txt else ""
            if label and p not in self.toc:
                self.toc[p] = label

    def _parse_nav(self, nav_path, data):
        root = _parse_html_tree(_decode_doc(data))
        navs = list(_iter_nodes(root, {"nav"}))
        picked = [
            n for n in navs
            if "toc" in (n.attrs.get("epub:type") or "").lower().split()
        ] or navs[:1]
        for nav in picked:
            for a in _iter_nodes(nav, {"a"}):
                href = (a.attrs.get("href") or "").strip()
                if not href:
                    continue
                label = _norm_ws(_plain_text(a))
                if not label:
                    continue
                p = self._canon(_zip_resolve(nav_path, href))
                if p and p not in self.toc:
                    self.toc[p] = label

    # ---------------- 图片 ----------------
    def _store_image(self, data, ext):
        ext = (ext or "").lower()
        if ext == ".jpeg":
            ext = ".jpg"
        try:
            im = Image.open(io.BytesIO(data))
            im.load()
        except Exception:
            return None
        if ext not in (".jpg", ".png"):
            buf = io.BytesIO()
            if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
                im.convert("RGBA").save(buf, "PNG", optimize=True)
                ext = ".png"
            else:
                im.convert("RGB").save(buf, "JPEG", quality=92, optimize=True)
                ext = ".jpg"
            data = buf.getvalue()
        name = f"ep{len(self.images) + 1:03d}{ext}"
        target = self.img_dir / name
        target.write_bytes(data)
        self.images.append((name, target))
        return name

    def register_image(self, doc_path, src):
        src = (src or "").strip()
        if not src:
            return None
        if src.lower().startswith("data:"):
            if src in self._img_cache:
                return self._img_cache[src]
            m = re.match(r"data:image/([a-zA-Z0-9.+-]+);base64,(.*)", src, re.S)
            if not m:
                return None
            try:
                raw = base64.b64decode(m.group(2))
            except Exception:
                return None
            subtype = m.group(1).lower()
            ext = ".jpg" if ("jpeg" in subtype or "jpg" in subtype) else ".png"
            name = self._store_image(raw, ext)
            if name:
                self._img_cache[src] = name
            else:
                self._note("EPUB 内嵌的 data URI 图片无法识别，已跳过")
            return name
        if "://" in src:
            self._note("EPUB 引用了外部网络图片，已跳过")
            return None
        resolved = self._canon(_zip_resolve(doc_path, src))
        if resolved in self._img_cache:
            return self._img_cache[resolved]
        if resolved in self._img_failed:
            return None
        data = self._read(resolved)
        if data is None:
            base = unquote(src).split("?")[0].rsplit("/", 1)[-1].lower()
            hits = [
                n for n in self.names
                if n.lower() == base or n.lower().endswith("/" + base)
            ]
            if len(hits) == 1:
                resolved = hits[0]
                data = self._read(resolved)
        if data is None:
            self._img_failed.add(resolved)
            self._note(f"EPUB 内图片缺失，已跳过：{src}")
            return None
        ext = Path(resolved).suffix.lower()
        if ext in (".svg", ".svgz"):
            self._img_failed.add(resolved)
            self._note(f"EPUB 内的 SVG 图片无法转换，已跳过：{src}")
            return None
        name = self._store_image(data, ext)
        if not name:
            self._img_failed.add(resolved)
            self._note(f"EPUB 内图片无法识别，已跳过：{src}")
            return None
        self._img_cache[resolved] = name
        return name

    # ---------------- 章节转换 ----------------
    def _build_chapter(self, doc_path, data, stem):
        root = _parse_html_tree(_decode_doc(data))
        body = _find_first(root, "body") or root
        btype = (body.attrs.get("epub:type") or "").lower()
        bclass = (body.attrs.get("class") or "").lower()
        if "cover" in btype.split() or "cover" in bclass.split():
            return None

        body_text = _norm_ws(_plain_text(body))
        imgs = list(_iter_nodes(body, {"img"}))
        if not body_text and len(imgs) == 1:
            img = imgs[0]
            hint = " ".join([
                img.attrs.get("id") or "", img.attrs.get("class") or "",
                img.attrs.get("src") or "", doc_path,
            ]).lower()
            if "cover" in hint:
                src = (img.attrs.get("src") or "").strip()
                if src and not src.startswith("data:"):
                    self._page_cover_path = self._canon(_zip_resolve(doc_path, src))
                return None
        if not body_text and not imgs:
            return None

        toc_label = self.toc.get(doc_path, "")
        first_heading = ""
        for h in _iter_nodes(body, {"h1", "h2", "h3", "h4", "h5", "h6"}):
            t = _norm_ws(_plain_text(h))
            if t:
                first_heading = t
                break
        doc_title = ""
        title_node = _find_first(root, "title")
        if title_node is not None:
            doc_title = _norm_ws(_plain_text(title_node))
        title = toc_label or first_heading or doc_title or Path(doc_path).stem or "未命名章节"
        if len(title) > 120:
            title = title[:119] + "…"

        body_class = ""
        btype_set = set(btype.split())
        if btype_set & {"frontmatter", "titlepage", "copyright-page", "colophon", "dedication", "epigraph", "preface"}:
            body_class = "tc-front-page"
            if "colophon" in btype_set:
                body_class += " tc-colophon"

        state = {"title": title, "title_emitted": False}
        ctx = {
            "register": lambda src: self.register_image(doc_path, src),
            "state": state,
        }
        out = []
        _walk_blocks(body.children, out, ctx)
        body_html = "\n\n".join(out).strip()
        if not body_html:
            return None
        if not state["title_emitted"]:
            out.insert(0, f"  <h1>{html.escape(title, quote=False)}</h1>")
            state["title_emitted"] = True
        # 与底包对齐：每章 body 的第一个块必须是 <h1> 章节标题。
        # 若原 EPUB 以 h2/段落开头（例如 Project Gutenberg 版权页），
        # 解析器会在 content 仍为空时直接进入 h2 分支，走到底包从未执行过的路径。
        if out and not out[0].lstrip().startswith("<h1"):
            hidx = next((i for i, blk in enumerate(out) if blk.lstrip().startswith("<h1")), None)
            if hidx is not None:
                out.insert(0, out.pop(hidx))
            else:
                out.insert(0, f"  <h1>{html.escape(title, quote=False)}</h1>")
        xhtml = wrap_xhtml(title, "\n\n".join(out), body_class)
        return Chapter(stem, title, xhtml)

    def import_all(self):
        self.load_structure()
        chapters = [Chapter("Section0001", "内封面", wrap_xhtml("内封面", "", "tc-inner-cover"))]
        for idref, linear in self.spine:
            if (linear or "yes").lower() == "no":
                continue
            item = self.manifest.get(idref)
            if not item or not item["is_html"] or not item["path"]:
                continue
            doc_path = item["path"]
            if doc_path in self.skip_docs:
                continue
            data = self._read(doc_path)
            if data is None:
                self._note(f"EPUB 章节文件读取失败，已跳过：{doc_path}")
                continue
            ch = self._build_chapter(doc_path, data, f"Section{len(chapters) + 1:04d}")
            if ch is not None:
                chapters.append(ch)
        if len(chapters) <= 1:
            raise RuntimeError(
                "EPUB 中没有可导入的章节内容（可能是加密 / DRM 的 EPUB，或只有封面图片）"
            )
        return chapters, self.images

    def cover_bytes(self):
        cands = list(self.cover_paths)
        if self._page_cover_path:
            cands.append(self._page_cover_path)
        for p in self.cover_docs:
            data = self._read(p)
            if not data:
                continue
            root = _parse_html_tree(_decode_doc(data))
            for img in _iter_nodes(root, {"img"}):
                src = (img.attrs.get("src") or "").strip()
                if src and not src.lower().startswith("data:"):
                    cands.append(self._canon(_zip_resolve(p, src)))
                    break
        for c in cands:
            d = self._read(c)
            if not d:
                continue
            try:
                im = Image.open(io.BytesIO(d))
                im.load()
                return d
            except Exception:
                continue
        return None


def import_epub_chapters(epub_path, book_dir):
    """导入 EPUB，返回 (chapters, images)；图片解到 book_dir/.epub_import/。"""
    img_dir = Path(book_dir) / ".epub_import"
    if img_dir.exists():
        shutil.rmtree(img_dir, ignore_errors=True)
    img_dir.mkdir(parents=True, exist_ok=True)
    imp = None
    try:
        try:
            imp = _EpubImporter(epub_path, img_dir)
        except zipfile.BadZipFile:
            raise RuntimeError("EPUB 文件无法打开：不是有效的 EPUB（ZIP）文件")
        chapters, images = imp.import_all()
        for w in imp.warnings:
            warn(w)
        log(f"EPUB 已导入：{len(chapters) - 1} 章、{len(images)} 张图片")
        return chapters, images
    except RuntimeError:
        raise
    except zipfile.BadZipFile:
        raise RuntimeError("EPUB 文件损坏或不是有效的 EPUB（ZIP）文件")
    except Exception as e:
        raise RuntimeError(f"EPUB 解析失败：{e}")
    finally:
        if imp is not None:
            imp.close()


def inspect_epub(epub_path):
    """只读解析 EPUB 的元数据、章节数与封面图字节，供网页自动填充。"""
    tmp = Path(tempfile.mkdtemp(prefix="epub_info_"))
    imp = None
    try:
        try:
            imp = _EpubImporter(epub_path, tmp)
        except zipfile.BadZipFile:
            raise RuntimeError("不是有效的 EPUB（ZIP）文件")
        chapters, images = imp.import_all()
        return {
            "title": imp.title,
            "author": imp.author,
            "language": imp.language,
            "chapters": len(chapters) - 1,
            "images": len(images),
            "warnings": list(imp.warnings),
            "cover": imp.cover_bytes(),
        }
    except RuntimeError:
        raise
    except zipfile.BadZipFile:
        raise RuntimeError("EPUB 文件损坏或不是有效的 EPUB（ZIP）文件")
    except Exception as e:
        raise RuntimeError(f"EPUB 解析失败：{e}")
    finally:
        if imp is not None:
            imp.close()
        shutil.rmtree(tmp, ignore_errors=True)


def collect_chapters(chapters_dir, book_dir):
    """
    返回 (chapters, images, mode, extra_images)
    chapters: [Chapter(stem, title, xhtml)]
    images:   [(filename, source_path)] 需要拷入 epub/OEBPS/images 的图片
    mode:     'md' 或 'xhtml'
    """
    images = []

    epub_files = sorted(chapters_dir.glob("*.epub"), key=lambda p: natural_key(p.name))
    if epub_files:
        conflicts = [
            p.name for p in chapters_dir.iterdir()
            if p.is_file() and p.suffix.lower() in (".md", ".txt", ".markdown", ".xhtml", ".ncx")
        ]
        if len(epub_files) > 1 or conflicts:
            raise RuntimeError(
                "EPUB 导入需单独使用：chapters 目录里只能放一个 .epub，不能和其他章节文件混用"
            )
        chapters, images = import_epub_chapters(epub_files[0], book_dir)

        def _no_copy(src):
            raise RuntimeError("EPUB 模式不使用额外的图片引用")

        return chapters, images, "epub", _no_copy

    def copy_image(src):
        candidates = [
            (book_dir / src),
            (chapters_dir / src),
            (book_dir / "images" / os.path.basename(src)),
            (chapters_dir / "images" / os.path.basename(src)),
        ]
        found = None
        for c in candidates:
            if c.is_file():
                found = c
                break
        if not found:
            raise FileNotFoundError(f"章节引用的图片不存在：{src}")
        name = os.path.basename(src)
        if name not in [n for n, _ in images]:
            images.append((name, found))
        return name

    xhtml_files = sorted(chapters_dir.glob("*.xhtml"), key=lambda p: natural_key(p.name))
    if not xhtml_files and (chapters_dir / "Text").is_dir():
        xhtml_files = sorted((chapters_dir / "Text").glob("*.xhtml"), key=lambda p: natural_key(p.name))

    if xhtml_files:
        # ---- 高级模式：直接使用现成的唐茶格式 xhtml ----
        by_name = {p.stem: p for p in xhtml_files}
        order = []
        labels = {}
        toc_file = chapters_dir / "toc.ncx"
        if toc_file.is_file():
            ncx = toc_file.read_text("utf-8", errors="ignore")
            for block in re.findall(r"<navPoint\b[^>]*>.*?</navPoint>", ncx, re.S):
                m_src = re.search(r'<content\b[^>]*src="([^"]+)"', block)
                m_txt = re.search(r"<navLabel>.*?<text>(.*?)</text>", block, re.S)
                if not m_src:
                    continue
                stem = Path(m_src.group(1)).stem
                if stem in by_name and stem not in order:
                    order.append(stem)
                    labels[stem] = strip_tags(m_txt.group(1)) if m_txt else stem
        for p in xhtml_files:
            if p.stem not in order:
                order.append(p.stem)

        chapters = []
        for idx, stem in enumerate(order, 1):
            p = by_name[stem]
            text = p.read_text("utf-8")
            title = labels.get(stem)
            if not title:
                m = re.search(r"<title>(.*?)</title>", text, re.S)
                title = strip_tags(m.group(1)) if m and m.group(1).strip() else stem
            out_stem = stem if re.match(r"^[A-Za-z0-9_.-]+$", stem) else f"Section{idx:04d}"
            chapters.append(Chapter(out_stem, title, text))

        # 图片目录
        for img_dir in (chapters_dir / "images", book_dir / "images"):
            if img_dir.is_dir():
                for p in sorted(img_dir.iterdir()):
                    if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".gif", ".webp"):
                        if p.name not in [n for n, _ in images]:
                            images.append((p.name, p))
        return chapters, images, "xhtml", copy_image

    # ---- 简单模式：Markdown / 纯文本 ----
    md_files = sorted(
        [p for p in chapters_dir.glob("*") if p.is_file() and p.suffix.lower() in (".md", ".txt", ".markdown")],
        key=lambda p: natural_key(p.name),
    )
    if not md_files:
        raise FileNotFoundError(f"{chapters_dir} 下没有找到 .md/.txt（或 .xhtml）章节文件")

    # 内封面（与原书一致的空白内封面页）
    chapters = [Chapter("Section0001", "内封面", wrap_xhtml("内封面", "", "tc-inner-cover"))]
    for i, p in enumerate(md_files, 2):
        default_title = re.sub(r"^\d+[\s._、-]*", "", p.stem) or p.stem
        text = p.read_text("utf-8-sig")
        xhtml, title = parse_markdown_chapter(text, default_title, book_dir, copy_image)
        chapters.append(Chapter(f"Section{i:04d}", title, xhtml))
    return chapters, images, "md", copy_image


# ----------------------------------------------------------------------------
# EPUB 生成
# ----------------------------------------------------------------------------
def xesc(s):
    return html.escape(str(s), quote=False)


def media_type(name):
    ext = name.lower().rsplit(".", 1)[-1]
    return {
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "png": "image/png",
        "gif": "image/gif",
        "webp": "image/webp",
    }.get(ext, "application/octet-stream")


def build_epub(app_dir, cfg, urn, chapters, images, cover_im):
    epub = app_dir / "epub"
    if epub.exists():
        shutil.rmtree(epub)
    (epub / "META-INF").mkdir(parents=True)
    (epub / "OEBPS" / "Text").mkdir(parents=True)
    (epub / "OEBPS" / "images").mkdir(parents=True)

    key = book_key(urn)
    title, author = cfg["title"], cfg["author"]

    # mimetype 必须为固定内容（不打乱）
    (epub / "mimetype").write_bytes(b"application/epub+zip")

    (epub / "META-INF" / "container.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        "    <rootfiles>\n"
        '        <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n'
        "   </rootfiles>\n"
        "</container>\n",
        "utf-8",
    )

    # 不生成 META-INF/vocabulary.xml：
    # 底包靠这张专有词表做查词/断词，TCVocabularyManager parseFileAtPath: 会按
    # UTF-16 字符逐个建 {_TCCharLookup} 索引。生成的「整本书名」词条（含空格、
    # 比底包任何词条都长）与底包短词表结构不同，而 LSBook parseVocabulary 对
    # 文件不存在有 fileExistsAtPath: 保护，因此直接不写，走无词表路径。

    # 封面缩略图与内封面图（原书此两文件缺失，这里补齐）
    cover_im.save(epub / "OEBPS" / "images" / "cover~thumbnail.jpg", "JPEG", quality=88, optimize=True)
    fill_crop(cover_im, 800, 1200).save(
        epub / "OEBPS" / "images" / "inner-cover.jpg", "JPEG", quality=90, optimize=True
    )

    # 章节：加密写入 .xhtml.enc，不保留明文
    for ch in chapters:
        enc = aes_encrypt(ch.xhtml.encode("utf-8"), key)
        (epub / "OEBPS" / "Text" / (ch.stem + ".xhtml.enc")).write_bytes(enc)

    # 章节图片
    for name, src in images:
        target = epub / "OEBPS" / "images" / name
        if src.suffix.lower() in (".jpg", ".jpeg"):
            Image.open(src).convert("RGB").save(target, "JPEG", quality=92, optimize=True)
        elif src.suffix.lower() == ".png":
            Image.open(src).save(target, "PNG", optimize=True)
        else:
            shutil.copy2(src, target)

    # ---------- content.opf ----------
    manifest = [
        '    <item id="my-cover-image" href="images/cover~thumbnail.jpg" media-type="image/jpeg"/>',
        '    <item id="inner-cover-image-id" href="images/inner-cover.jpg" media-type="image/jpeg"/>',
        '    <item href="toc.ncx" id="ncx" media-type="application/x-dtbncx+xml" />',
    ]
    spine = []
    for i, ch in enumerate(chapters):
        item_id = "bookname" if (i == 0 and ch.stem == "Section0001") else ch.stem + ".xhtml"
        manifest.append(
            f'    <item href="Text/{ch.stem}.xhtml" id="{xesc(item_id)}" media-type="application/xhtml+xml" />'
        )
        spine.append(f'    <itemref idref="{xesc(item_id)}" />')
    for i, (name, _) in enumerate(images, 1):
        manifest.append(f'    <item id="image-{i}" href="images/{xesc(name)}" media-type="{media_type(name)}"/>')

    opf = (
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="2.0">\n'
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">\n'
        f'    <dc:identifier id="BookId" opf:scheme="UUID">{xesc(urn)}</dc:identifier>\n'
        f"    <dc:title>{xesc(title)}</dc:title>\n"
        f"    <dc:creator>{xesc(author)}</dc:creator>\n"
        '    <meta name="cover" content="my-cover-image"/>\n'
        '    <meta name="inner-cover" content="inner-cover-image-id"/>\n'
        "  </metadata>\n"
        "  <manifest>\n"
        + "\n".join(manifest)
        + "\n  </manifest>\n"
        '  <spine toc="ncx">\n'
        + "\n".join(spine)
        + "\n  </spine>\n"
        "</package>\n"
    )
    (epub / "OEBPS" / "content.opf").write_text(opf, "utf-8")

    # ---------- toc.ncx ----------
    navs = []
    for i, ch in enumerate(chapters, 1):
        extra = ' type="inner-cover"' if (i == 1 and ch.stem == "Section0001" and "tc-inner-cover" in ch.xhtml) else ""
        navs.append(
            f'    <navPoint id="navPoint-{i}" playOrder="{i}"{extra}>\n'
            "      <navLabel>\n"
            f"        <text>{xesc(ch.title)}</text>\n"
            "      </navLabel>\n"
            f'      <content src="Text/{ch.stem}.xhtml" />\n'
            "    </navPoint>"
        )
    ncx = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN"\n'
        ' "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">\n'
        '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n'
        "  <head>\n"
        f'    <meta name="dtb:uid" content="{xesc(urn)}" />\n'
        '    <meta name="dtb:depth" content="1" />\n'
        '    <meta name="dtb:totalPageCount" content="0" />\n'
        '    <meta name="dtb:maxPageNumber" content="0" />\n'
        "  </head>\n"
        "  <docTitle>\n"
        f"    <text>{xesc(title)}</text>\n"
        "  </docTitle>\n"
        "  <docAuthor>\n"
        f"    <text>{xesc(author)}</text>\n"
        "  </docAuthor>\n"
        "  <navMap>\n"
        + "\n".join(navs)
        + "\n  </navMap>\n"
        "</ncx>\n"
    )
    (epub / "OEBPS" / "toc.ncx").write_text(ncx, "utf-8")


# ----------------------------------------------------------------------------
# 图片资源替换
# ----------------------------------------------------------------------------
def apply_assets(app_dir, cfg, cover_im, icon_src, logo_src):
    title, author = cfg["title"], cfg["author"]

    # 1) 应用图标
    if icon_src:
        src = Image.open(icon_src).convert("RGBA")
        side = min(src.size)
        x, y = (src.width - side) // 2, (src.height - side) // 2
        sq = src.crop((x, y, x + side, y + side))
        if side < 512:
            warn(f"图标源图只有 {side}px，建议提供 1024×1024")
    else:
        sq = cover_im.crop(
            (
                (cover_im.width - min(cover_im.size)) // 2,
                (cover_im.height - min(cover_im.size)) // 2,
                (cover_im.width + min(cover_im.size)) // 2,
                (cover_im.height + min(cover_im.size)) // 2,
            )
        )

    bg = parse_color(cfg.get("icon_background") or "#ffffff", (255, 255, 255, 255))
    flat = Image.new("RGBA", sq.size, bg)
    flat = Image.alpha_composite(flat, sq.convert("RGBA")).convert("RGB")
    for name, size in ICON_SIZES.items():
        save_png(flat.resize((size, size), Image.Resampling.LANCZOS), app_dir / name, "RGB")
    for name, size in ITUNES_ART.items():
        flat.resize((size, size), Image.Resampling.LANCZOS).save(app_dir / name, "PNG", optimize=True)

    # 2) 启动图 / 第一页封面背景
    for name, (w, h) in LAUNCH_IMAGES:
        save_png(fill_crop(cover_im, w, h), app_dir / name, "RGB")

    # 3) 封面顶部文字（书名 | 作者）：按封面顶部明暗自动选深色或浅色字
    top_strip = cover_im.crop((0, 0, cover_im.width, max(1, int(cover_im.height * 0.12)))).convert("L")
    avg_lum = top_strip.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
    light_bg = avg_lum > 150
    for name, (w, h) in TITLE_IMAGES.items():
        img = render_title_image(w, h, title, author, light_bg=light_bg)
        img.save(app_dir / name, "PNG", optimize=True)

    # 4) 封面底部 logo（默认透明，去掉“唐茶”）
    logo_im = None
    if logo_src:
        logo_im = Image.open(logo_src).convert("RGBA")
    for name, (w, h) in LOGO_IMAGES.items():
        render_logo_image(w, h, logo_im).save(app_dir / name, "PNG", optimize=True)

    # 5) 报刊杂志封面图标（纯封面图：居中裁切，不叠加文字 / 书脊 / 线条）
    for name, (w, h) in NEWSSTAND_IMAGES.items():
        render_newsstand(cover_im, w, h).save(
            app_dir / name, "PNG", optimize=True
        )


# ----------------------------------------------------------------------------
# plist 与元数据
# ----------------------------------------------------------------------------
def update_plists(app_dir, cfg, urn):
    title, author = cfg["title"], cfg["author"]
    version = cfg["version"]

    info_path = app_dir / "Info.plist"
    info = plistlib.load(open(info_path, "rb"))
    info["CFBundleIdentifier"] = cfg["bundle_id"]
    info["CFBundleDisplayName"] = cfg["display_name"]
    # CFBundleName 是系统短名（建议 ≤16 字符），长书名/中文只放 CFBundleDisplayName，
    # 避免系统组件（设置/报刊架/进程名）拿到超长或带空格的名字
    info["CFBundleName"] = cfg.get("bundle_name") or "SteveJobs"
    info["CFBundleShortVersionString"] = version
    info["CFBundleVersion"] = version

    scheme = cfg.get("url_scheme")
    if not scheme:
        tail = cfg["bundle_id"].split(".")[-1].lower()
        scheme = re.sub(r"[^a-z0-9]", "", tail) or "bookreader"
    info["CFBundleURLTypes"] = [{"CFBundleURLName": cfg["bundle_id"], "CFBundleURLSchemes": [scheme]}]

    # 报刊杂志相关键（底包已有，确保保留）
    info["UINewsstandApp"] = True
    info["UINewsstandBindingEdge"] = "UINewsstandBindingEdgeLeft"
    info["UINewsstandBindingType"] = "UINewsstandBindingTypeMagazine"
    info["UIBackgroundModes"] = ["newsstand-content"]

    plistlib.dump(info, open(info_path, "wb"), fmt=plistlib.FMT_BINARY)

    # 设置页：标题与版权
    settings_path = app_dir / "Settings.bundle" / "Root.plist"
    if settings_path.is_file():
        root = plistlib.load(open(settings_path, "rb"))
        specs = root.get("PreferenceSpecifiers", [])
        first_group = True
        for spec in specs:
            if spec.get("Type") == "PSGroupSpecifier":
                if first_group and spec.get("Title"):
                    spec["Title"] = f"{title} {version}"
                    first_group = False
                if "FooterText" in spec:
                    spec["FooterText"] = cfg.get("copyright") or (f"© {author}" if author else "©")
        plistlib.dump(root, open(settings_path, "wb"), fmt=plistlib.FMT_BINARY)

    # 图集清空（新书不含摄影集）
    gallery_path = app_dir / "gallery.plist"
    if gallery_path.is_file():
        plistlib.dump({"photos": []}, open(gallery_path, "wb"), fmt=plistlib.FMT_BINARY)


# ----------------------------------------------------------------------------
# 底包校验
# ----------------------------------------------------------------------------
def verify_base_app(app_dir, base_bin):
    info = plistlib.load(open(app_dir / "Info.plist", "rb"))
    ver = info.get("CFBundleShortVersionString", "")
    if ver != BASE_VERSION:
        raise RuntimeError(
            f"底包版本为 {ver}，本脚本必须使用 1.7 版 IPA（二进制已修补好登录/页高/按钮居中）。"
        )
    if not info.get("UINewsstandApp"):
        raise RuntimeError("底包不是报刊杂志版（缺少 UINewsstandApp），请使用 1.7 版 IPA。")

    data = base_bin.read_bytes()
    if data[:4] != b"\xca\xfe\xba\xbe":
        raise RuntimeError("底包二进制不是 FAT 架构，无法识别。")
    n = struct.unpack(">I", data[4:8])[0]
    slices = [struct.unpack(">iiIII", data[8 + i * 20 : 28 + i * 20]) for i in range(n)]
    for _, _, off, size, _ in slices:
        for p, expected, desc in BIN_PROBES:
            got = data[off + p : off + p + len(expected)]
            if got != expected:
                raise RuntimeError(f"底包二进制校验失败（{desc}），请使用网站专用 base.ipa。")
    if not (is_web_base(data, slices) or _probe_ok(data, slices, LEGACY_BASE_PROBES)):
        raise RuntimeError("底包二进制特征不匹配，请使用网站专用 base.ipa 或原 1.7 版 IPA。")
    return data


# ----------------------------------------------------------------------------
# 打包
# ----------------------------------------------------------------------------
def pack_ipa(build_root, app_dir, out_path):
    out_path = Path(out_path)
    if out_path.exists():
        out_path.unlink()
    tmp = out_path.with_name(out_path.name + ".part")
    payload = build_root / "Payload"

    def _add_dir(z, arc):
        zi = zipfile.ZipInfo(arc.rstrip("/") + "/")
        zi.date_time = time.localtime()[:6]
        zi.external_attr = 0o40777 << 16
        zi.compress_type = zipfile.ZIP_STORED
        z.writestr(zi, b"")

    def _add_file(z, full, arc):
        zi = zipfile.ZipInfo.from_file(full, arc)
        # 底包 IPA 内所有文件权限均为 rw-rw-rw-（0666），这里保持一致
        zi.external_attr = 0o100666 << 16
        zi.compress_type = zipfile.ZIP_DEFLATED
        with open(full, "rb") as fh:
            z.writestr(zi, fh.read(), compresslevel=9)

    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        _add_dir(z, "Payload/")
        _add_dir(z, f"Payload/{app_dir.name}/")
        for root, dirs, files in os.walk(app_dir):
            dirs.sort()
            for d in dirs:
                full = Path(root) / d
                _add_dir(z, full.relative_to(build_root).as_posix())
            for fn in sorted(files):
                full = Path(root) / fn
                _add_file(z, full, full.relative_to(build_root).as_posix())
    tmp.replace(out_path)


def find_base_ipa(explicit, script_dir):
    cands = []
    if explicit:
        cands.append(Path(explicit))
    if os.environ.get("SJ_BASE_IPA"):
        cands.append(Path(os.environ["SJ_BASE_IPA"]))
    cands += [
        script_dir / "base.ipa",
        script_dir / "底包.ipa",
        script_dir / "换书底包_网站专用.ipa",
        script_dir / "乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa",
        script_dir.parent / "乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa",
        script_dir.parent / "换书底包_网站专用.ipa",
        Path("/workspace/换书底包_网站专用.ipa"),
        Path("/workspace/乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa"),
    ]
    for c in cands:
        if c and c.is_file():
            return c
    raise FileNotFoundError(
        "找不到底包 IPA。请用 --base 指定，或把网站专用底包放到脚本同目录并改名为 base.ipa。"
    )


def load_config(book_dir):
    cfg_path = book_dir / "book.json"
    if not cfg_path.is_file():
        raise FileNotFoundError(f"找不到配置文件：{cfg_path}")
    raw = json.loads(cfg_path.read_text("utf-8-sig"))
    cfg = dict(raw)

    title = str(cfg.get("title") or "").strip()
    if not title:
        raise ValueError("book.json 缺少 title（书名）")
    author = str(cfg.get("author") or "").strip()
    bundle_id = str(cfg.get("bundle_id") or "").strip()
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9.-]+$", bundle_id):
        raise ValueError("book.json 的 bundle_id 不合法，应类似 com.example.mybook")
    version = str(cfg.get("version") or "1.0").strip()
    display_name = str(cfg.get("display_name") or title).strip()

    cfg["title"] = title
    cfg["author"] = author
    cfg["bundle_id"] = bundle_id
    cfg["version"] = version
    cfg["display_name"] = display_name
    return cfg


def build(args):
    book_dir = Path(args.book_dir).resolve()
    script_dir = Path(__file__).resolve().parent
    cfg = load_config(book_dir)

    # 确定 UUID 与密钥
    urn = normalize_urn(cfg.get("uuid"))
    if not urn:
        stable = f"urn:bookmaker:{cfg['bundle_id']}:{cfg['title']}:{cfg['author']}"
        urn = "urn:uuid:" + str(uuid.uuid5(uuid.NAMESPACE_URL, stable))
    cfg["urn"] = urn

    # 封面
    cover_path = None
    if cfg.get("cover"):
        cover_path = (book_dir / cfg["cover"]).resolve()
        if not cover_path.is_file():
            raise FileNotFoundError(f"封面文件不存在：{cover_path}")
    else:
        for n in ("cover.jpg", "cover.png", "cover.jpeg", "cover.webp"):
            if (book_dir / n).is_file():
                cover_path = book_dir / n
                break
    if cover_path:
        cover_im = Image.open(cover_path).convert("RGB")
        if cover_im.width < 640 or cover_im.height < 1136:
            warn(f"封面图只有 {cover_im.width}×{cover_im.height}，建议至少 1200×1800，否则 iPad 启动图会偏糊")
    else:
        warn("未找到封面图，使用自动生成的渐变封面（可在 book.json 里用 cover 指定）")
        cover_im = make_placeholder_cover(1200, 1800, cfg["title"], cfg["author"], parse_color(cfg.get("accent")))

    # 图标
    icon_path = None
    if cfg.get("icon"):
        icon_path = (book_dir / cfg["icon"]).resolve()
        if not icon_path.is_file():
            raise FileNotFoundError(f"图标文件不存在：{icon_path}")
    elif (book_dir / "icon.png").is_file():
        icon_path = book_dir / "icon.png"
    elif (book_dir / "icon.jpg").is_file():
        icon_path = book_dir / "icon.jpg"

    # 自定义 logo
    logo_path = None
    if cfg.get("logo"):
        logo_path = (book_dir / cfg["logo"]).resolve()
        if not logo_path.is_file():
            raise FileNotFoundError(f"logo 文件不存在：{logo_path}")

    # 章节
    chapters_dir = (book_dir / cfg.get("chapters") or "chapters").resolve()
    if not chapters_dir.is_dir():
        raise FileNotFoundError(f"章节目录不存在：{chapters_dir}")
    chapters, images, mode, _ = collect_chapters(chapters_dir, book_dir)
    if not chapters:
        raise RuntimeError("没有解析到任何章节")

    base_ipa = find_base_ipa(args.base, script_dir)
    out_path = Path(args.out).resolve() if args.out else (book_dir / f"{cfg['title']}_{cfg['version']}_报刊杂志.ipa")

    print(f"底包：{base_ipa}")
    print(f"新书：《{cfg['title']}》 {cfg['author']}  [{mode} 模式，{len(chapters)} 页]")
    print(f"包名：{cfg['bundle_id']}  UUID：{urn}")
    print(f"密钥：{book_key(urn)[:8].decode()} + 24×0x00")

    work = Path(tempfile.mkdtemp(prefix="swapbook_"))
    try:
        extract = work / "extract"
        with zipfile.ZipFile(base_ipa) as z:
            z.extractall(extract)
        payload = extract / "Payload"
        app_candidates = list(payload.glob("*.app"))
        if not app_candidates:
            raise RuntimeError("底包 IPA 内没有 Payload/*.app")
        app_dir = app_candidates[0]
        if app_dir.name != APP_NAME_IN_IPA:
            # 统一改名为 SteveJobs.app 以匹配可执行文件名
            new_dir = app_dir.with_name(APP_NAME_IN_IPA)
            app_dir.rename(new_dir)
            app_dir = new_dir

        base_bin_data = verify_base_app(app_dir, app_dir / BIN_NAME)
        fat_n = struct.unpack(">I", base_bin_data[4:8])[0]
        slices = [struct.unpack(">iiIII", base_bin_data[8 + i * 20 : 28 + i * 20]) for i in range(fat_n)]
        web_base = is_web_base(base_bin_data, slices)
        if web_base:
            log(f"底包校验通过（网站专用底包，1.7 补丁 {len(BIN_PROBES)} 项 + 加固 {len(WEB_BASE_PROBES)} 项、双架构）")
        else:
            log(f"底包校验通过（旧版 1.7 底包，{len(BIN_PROBES)} 项、双架构）")
            warn("建议使用网站目录的 base.ipa 专用底包（相册/词表路径已加固），闪退风险更低")

        # 1) EPUB 内容
        build_epub(app_dir, cfg, urn, chapters, images, cover_im)
        log(f"已生成 EPUB：{len(chapters)} 页、加密写入、{len(images)} 张插图")

        # 2) 图片资源
        apply_assets(app_dir, cfg, cover_im, icon_path, logo_path)
        log("已替换图标、启动图/封面背景、书名文字图、logo、报刊杂志封面")

        # 3) plist
        update_plists(app_dir, cfg, urn)
        log("已更新 Info.plist / Settings.bundle / gallery.plist")

        # 4) 移除旧签名
        cs = app_dir / "_CodeSignature"
        if cs.is_dir():
            shutil.rmtree(cs)

        # 5) 可选签名
        if args.sign:
            ldid = shutil.which("ldid")
            if ldid:
                subprocess.run([ldid, "-S", str(app_dir / BIN_NAME)], check=True)
                log("已用 ldid 伪签名 Payload/SteveJobs.app/SteveJobs")
            else:
                warn("未找到 ldid，沿用底包已用 ldid -S 签好的签名（不影响越狱设备安装）")

        # 6) 自检
        verify_output(app_dir, cfg, urn, chapters, images)

        # 7) 打包
        pack_ipa(extract, app_dir, out_path)

        # 确认二进制未被改动
        if (app_dir / BIN_NAME).read_bytes() != base_bin_data:
            raise RuntimeError("内部错误：二进制本体发生了变化")
    finally:
        if args.keep:
            print(f"构建目录保留在：{work}")
        else:
            shutil.rmtree(work, ignore_errors=True)

    size_mb = out_path.stat().st_size / 1024 / 1024
    print(f"\n完成：{out_path}  ({size_mb:.1f} MB)")
    if not args.sign:
        print("提示：底包二进制已用 ldid -S 标准签名（v7），内置 iOS 7 字体修复（v8）与关于按钮（v10），越狱设备可直接安装；也可用签名工具重签。")
    print("提示：仅支持 32 位设备的 iOS 4–10（armv6/armv7），iPhone 5、iPad 均已适配。")


# ----------------------------------------------------------------------------
# 自检
# ----------------------------------------------------------------------------
def verify_output(app_dir, cfg, urn, chapters, images):
    epub = app_dir / "epub"
    key = book_key(urn)
    text_dir = epub / "OEBPS" / "Text"
    encs = sorted(text_dir.glob("*.xhtml.enc"))
    if len(encs) != len(chapters):
        raise RuntimeError(f"自检失败：加密章节数 {len(encs)} != {len(chapters)}")
    plain = list(text_dir.glob("*.xhtml"))
    if plain:
        raise RuntimeError(f"自检失败：epub 中残留明文 xhtml：{plain[:3]}")
    for p in encs:
        data = aes_decrypt(p.read_bytes(), key)
        pad = data[-1]
        if pad < 1 or pad > 16:
            raise RuntimeError(f"自检失败：{p.name} 解密填充错误")
        text = data[:-pad].decode("utf-8")
        if "<html" not in text[:200] and "<?xml" not in text[:100]:
            raise RuntimeError(f"自检失败：{p.name} 解密后不是 xhtml")

    opf = (epub / "OEBPS" / "content.opf").read_text("utf-8")
    ncx = (epub / "OEBPS" / "toc.ncx").read_text("utf-8")
    n_spine = len(re.findall(r"<itemref\b", opf))
    n_nav = len(re.findall(r"<navPoint\b", ncx))
    if n_spine != len(chapters) or n_nav != len(chapters):
        raise RuntimeError(f"自检失败：spine {n_spine} / navPoint {n_nav} / 章节 {len(chapters)} 不一致")
    if urn not in opf or urn not in ncx:
        raise RuntimeError("自检失败：content.opf / toc.ncx 中的 UUID 未同步")
    for ch in chapters:
        if f'src="Text/{ch.stem}.xhtml"' not in ncx:
            raise RuntimeError(f"自检失败：toc.ncx 缺少 {ch.stem}")

    info = plistlib.load(open(app_dir / "Info.plist", "rb"))
    if info["CFBundleIdentifier"] != cfg["bundle_id"]:
        raise RuntimeError("自检失败：Info.plist 包名未更新")
    if info["CFBundleDisplayName"] != cfg["display_name"]:
        raise RuntimeError("自检失败：Info.plist 应用名未更新")

    from PIL import Image as _I

    for name, size in ICON_SIZES.items():
        if _I.open(app_dir / name).size != (size, size):
            raise RuntimeError(f"自检失败：{name} 尺寸不对")
    for name, size in ITUNES_ART.items():
        if _I.open(app_dir / name).size != (size, size):
            raise RuntimeError(f"自检失败：{name} 尺寸不对")
    for name, size in list(TITLE_IMAGES.items()) + list(NEWSSTAND_IMAGES.items()):
        if _I.open(app_dir / name).size != size:
            raise RuntimeError(f"自检失败：{name} 尺寸不对")
    for name, size in LAUNCH_IMAGES:
        if _I.open(app_dir / name).size != size:
            raise RuntimeError(f"自检失败：{name} 尺寸不对")
    log("自检通过：章节加密/目录/清单/图片尺寸/plist 全部一致")


# ----------------------------------------------------------------------------
# init：生成示例书
# ----------------------------------------------------------------------------
SAMPLE_README = """把这里换成你自己的内容：
- book.json：填写书名、作者、包名
- cover.jpg：封面（竖版，建议 1200×1800 以上）
- icon.png：应用图标（1024×1024，正方形）
- chapters/：每章一个 .md 文件，按文件名顺序排列
- images/：章节里用到的插图（Markdown 里写 ![图注](images/文件名.jpg)）

改好后运行：
    python3 ../make_book.py build .
"""

SAMPLE_CH1 = """@front
# 前言

这是一本用换书脚本生成的新书。你可以把这个文件替换成自己的前言、序言或版权页。

在章节文件里，第一行「# 标题」会作为目录里显示的标题；「@front」表示这是卷首页，排版更宽松。

直接返回上一级目录，修改 book.json 里的书名、作者和包名，再重新 build，就能得到一本属于你的书。
"""

SAMPLE_CH2 = """# 第一章 起航

正文从第一段开始。每个自然段之间空一行；段内换行会自动拼接，中英文之间会自动补空格。

这是一段用来演示**加粗**与*斜体*的文字。你也可以直接写 HTML 标签，解析器会原样保留。

## 一个小节

小节标题用两个井号开头，会自动排成二级标题。

> 这是引文样式，适合放在章节开头的题记或卷首语。

![示例插图](images/sample.jpg)

图片按上面的写法放在单独一行即可，方括号里是图注，圆括号里是图片路径。插图文件要放在 images 目录中。

第一章结束。
"""

SAMPLE_CH3 = """# 第二章 远行

这是第二章。你可以继续添加更多章节，文件名可以任意起，只要按顺序排列即可。

- 章节数量不限，多少章都能生成目录；
- 书名、作者、包名、版本号都在 book.json 里修改；
- 封面图和图标替换后，重新运行 build 即可。

以上是列表写法：行首写「- 」即可。也可以直接写普通段落，不需要任何排版标记。
"""


def make_sample_image(w, h):
    im = Image.new("RGB", (w, h), (32, 40, 52))
    d = ImageDraw.Draw(im)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=(int(58 - 22 * t), int(76 - 28 * t), int(96 - 34 * t)))
    f = get_font("serif", int(h * 0.14))
    d.text((w * 0.08, h * 0.62), "示例插图", font=f, fill=(240, 232, 220))
    d.rectangle([w * 0.08, h * 0.56, w * 0.08 + h * 0.5, h * 0.56 + max(3, h // 90)], fill=(52, 152, 219))
    return im


def make_sample_icon(accent_rgb, title):
    im = Image.new("RGB", (1024, 1024))
    d = ImageDraw.Draw(im)
    for y in range(1024):
        t = y / 1023
        d.line([(0, y), (1024, y)], fill=(int(42 - 20 * t), int(52 - 24 * t), int(66 - 30 * t)))
    d.rectangle([0, 0, 96, 1024], fill=accent_rgb)
    ch = (title.strip() or "书")[0]
    f = get_font("serif", 560)
    tw = f.getlength(ch)
    d.text(((1024 - tw) / 2 + 40, 1024 / 2 - 330), ch, font=f, fill=(250, 248, 244))
    return im


def cmd_init(args):
    target = Path(args.dir).resolve()
    if target.exists() and any(target.iterdir()) and not args.force:
        sys.exit(f"目录已存在且不为空：{target}\n如确定要覆盖，请加 --force")
    (target / "chapters").mkdir(parents=True, exist_ok=True)
    (target / "images").mkdir(parents=True, exist_ok=True)

    title, author = "我的新书", "作者名"
    accent = (52, 152, 219, 255)
    cfg = {
        "title": title,
        "author": author,
        "display_name": title,
        "bundle_id": "com.example.mybook",
        "version": "1.0",
        "uuid": "",
        "cover": "cover.jpg",
        "icon": "icon.png",
        "chapters": "chapters",
        "accent": "#3498DB",
        "copyright": "© 2026 作者名",
    }
    (target / "book.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", "utf-8")
    make_placeholder_cover(1200, 1800, title, author, accent).save(target / "cover.jpg", "JPEG", quality=92)
    make_sample_icon(accent[:3], title).save(target / "icon.png", "PNG", optimize=True)
    make_sample_image(1200, 750).save(target / "images" / "sample.jpg", "JPEG", quality=90)
    (target / "chapters" / "01_前言.md").write_text(SAMPLE_CH1, "utf-8")
    (target / "chapters" / "02_第一章.md").write_text(SAMPLE_CH2, "utf-8")
    (target / "chapters" / "03_第二章.md").write_text(SAMPLE_CH3, "utf-8")
    (target / "说明.txt").write_text(SAMPLE_README, "utf-8")
    print(f"示例书已生成：{target}")
    print("可以先试跑：")
    print(f"  python3 {Path(__file__).name} build {target}")


def main():
    ap = argparse.ArgumentParser(
        description="Book工坊一键换书（默认使用网站专用底包）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python3 make_book.py init ./新书素材\n"
            "  python3 make_book.py build ./新书素材 -o ./新书.ipa\n"
            "  python3 make_book.py build ./新书素材 --base ./base.ipa --sign\n"
        ),
    )
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", help="生成示例书素材目录")
    p_init.add_argument("dir", nargs="?", default="./新书素材", help="目标目录（默认 ./新书素材）")
    p_init.add_argument("--force", action="store_true", help="覆盖已存在目录")
    p_init.set_defaults(func=cmd_init)

    p_build = sub.add_parser("build", help="根据素材目录生成新书 IPA")
    p_build.add_argument("book_dir", help="书目录（内含 book.json）")
    p_build.add_argument("-o", "--out", help="输出 IPA 路径（默认：书目录/书名_版本_报刊杂志.ipa）")
    p_build.add_argument("--base", help="底包 IPA 路径（默认自动查找网站专用 base.ipa）")
    p_build.add_argument("--sign", action="store_true", help="打包后用 ldid 伪签名（需已安装 ldid）")
    p_build.add_argument("--keep", action="store_true", help="保留临时构建目录便于排查")
    p_build.set_defaults(func=build)

    args = ap.parse_args()
    try:
        args.func(args)
    except Exception as e:
        print(f"\n[失败] {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
