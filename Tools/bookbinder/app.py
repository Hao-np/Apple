#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Book工坊 —— 用网站专用底包装订一本新书
Flask 网站：表单 + 实时预览 + 生成 IPA 下载

运行：
    pip3 install flask pillow pycryptodome
    python3 app.py
默认地址 http://127.0.0.1:8080
底包查找：环境变量 SJ_BASE_IPA → 网站目录/base.ipa（网站专用底包）→
上级目录 /workspace 的「换书底包_网站专用.ipa」→ 旧版「乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa」
"""

import base64
import io
import json
import os
import re
import shutil
import plistlib
import struct
import tempfile
import threading
import time
import uuid
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace

from flask import Flask, abort, jsonify, render_template, request, send_file
from PIL import Image, UnidentifiedImageError

import make_book as mb

APP_DIR = Path(__file__).resolve().parent
app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 200 * 1024 * 1024
app.config["JSON_AS_ASCII"] = False

BUILD_ROOT = Path(tempfile.gettempdir()) / "bookweb_downloads"
BUILD_ROOT.mkdir(parents=True, exist_ok=True)

CHAPTER_EXT = {".md", ".txt", ".markdown", ".xhtml", ".ncx", ".epub"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp"}

_results = {}
_results_lock = threading.Lock()


# ----------------------------------------------------------------------------
# 底包定位
# ----------------------------------------------------------------------------
def resolve_base():
    env = os.environ.get("SJ_BASE_IPA")
    cands = []
    if env:
        cands.append(Path(env))
    cands += [
        APP_DIR / "base.ipa",
        APP_DIR / "换书底包_网站专用.ipa",
        APP_DIR.parent / "换书底包_网站专用.ipa",
        APP_DIR.parent / "乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa",
        Path("/workspace/换书底包_网站专用.ipa"),
        Path("/workspace/乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa"),
        # Termux：底包放在手机「下载」目录时自动发现（需 termux-setup-storage）
        Path.home() / "storage" / "downloads" / "base.ipa",
        Path.home() / "storage" / "downloads" / "换书底包_网站专用.ipa",
        Path.home() / "storage" / "downloads" / "乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa",
    ]
    for c in cands:
        if c.is_file():
            return c
    return None


def clean_filename(name, fallback="file"):
    name = (name or "").replace("\\", "/").split("/")[-1]
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip().strip(".")
    if not name:
        name = fallback
    if len(name) > 120:
        stem, ext = os.path.splitext(name)
        name = stem[: 120 - len(ext)] + ext
    return name


def unique_name(name, seen):
    stem, ext = os.path.splitext(name)
    cand = name
    i = 2
    while cand.lower() in seen:
        cand = f"{stem}_{i}{ext}"
        i += 1
    seen.add(cand.lower())
    return cand


def data_url(im, fmt="PNG"):
    buf = io.BytesIO()
    if fmt == "JPEG":
        im.convert("RGB").save(buf, "JPEG", quality=88, optimize=True)
        mime = "image/jpeg"
    else:
        im.save(buf, "PNG", optimize=True)
        mime = "image/png"
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode("ascii")


# ----------------------------------------------------------------------------
# 页面与状态
# ----------------------------------------------------------------------------
@app.get("/")
def index():
    return render_template("index.html")


def inspect_base(base):
    """只读 IPA 里的 Info.plist 与二进制特征，确认底包版本和是否为网站专用底包。"""
    try:
        with zipfile.ZipFile(base) as z:
            info_name = next(
                n for n in z.namelist()
                if n.startswith("Payload/") and n.endswith(".app/Info.plist")
            )
            info = plistlib.loads(z.read(info_name))
            bin_name = info_name.rsplit("/", 1)[0] + "/" + str(info.get("CFBundleExecutable") or "SteveJobs")
            blob = z.read(bin_name)
    except Exception as e:
        return False, "底包 IPA 无法读取：" + str(e), False
    ver = str(info.get("CFBundleShortVersionString") or "")
    if ver != "1.7" or not info.get("UINewsstandApp"):
        return False, f"底包版本为 {ver or '未知'}，需要 1.7 版报刊杂志 IPA", False
    web_base = False
    if blob[:4] == b"\xca\xfe\xba\xbe":
        n = struct.unpack(">I", blob[4:8])[0]
        slices = [struct.unpack(">iiIII", blob[8 + i * 20 : 28 + i * 20]) for i in range(n)]
        web_base = mb.is_web_base(blob, slices)
    return True, "", web_base


@app.get("/api/status")
def api_status():
    base = resolve_base()
    if not base:
        return jsonify(
            ok=False,
            message="未找到底包 IPA，请把「换书底包_网站专用.ipa」放到网站目录并改名为 base.ipa",
        )
    ok, msg, web_base = inspect_base(base)
    if not ok:
        return jsonify(ok=False, message=msg)
    size_mb = round(base.stat().st_size / 1024 / 1024, 1)
    return jsonify(ok=True, base_name=base.name, size_mb=size_mb, web_base=web_base)


# ----------------------------------------------------------------------------
# 实时预览
# ----------------------------------------------------------------------------
@app.post("/api/epub_info")
def api_epub_info():
    """读取 EPUB 的书名、作者、章节数、内嵌图片数与封面，供页面自动填充。"""
    f = request.files.get("epub")
    if not f or not f.filename:
        return jsonify(error="请选择 EPUB 文件"), 400
    if Path(f.filename).suffix.lower() != ".epub":
        return jsonify(error="只支持 .epub 文件"), 400
    tmp = Path(tempfile.mkdtemp(prefix="bookweb_epub_"))
    try:
        ep = tmp / "book.epub"
        f.save(ep)
        if ep.stat().st_size == 0:
            return jsonify(error="EPUB 文件是空的"), 400
        info = mb.inspect_epub(ep)
    except Exception as e:
        return jsonify(error=str(e) or "EPUB 读取失败"), 400
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    cover = ""
    raw_cover = info.pop("cover", None)
    if raw_cover:
        try:
            im = Image.open(io.BytesIO(raw_cover)).convert("RGB")
            if max(im.size) > 1400:
                im.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
            cover = data_url(im, "JPEG")
        except Exception:
            cover = ""
    return jsonify(cover=cover, **info)


@app.post("/api/preview")
def api_preview():
    try:
        title = (request.form.get("title") or "").strip() or "你的新书"
        author = (request.form.get("author") or "").strip()
        accent = mb.parse_color(request.form.get("accent"), (52, 152, 219, 255))[:3]

        cover_file = request.files.get("cover")
        note = "预览随填写内容实时更新"
        if cover_file and cover_file.filename:
            try:
                cover_im = Image.open(cover_file.stream).convert("RGB")
            except (UnidentifiedImageError, OSError):
                cover_im = None
                note = "封面图无法识别，暂用自动生成的占位封面"
            if cover_im is None:
                cover_im = mb.make_placeholder_cover(1200, 1800, title, author, accent + (255,))
        else:
            cover_im = mb.make_placeholder_cover(1200, 1800, title, author, accent + (255,))
            note = "尚未上传封面，当前显示自动生成的占位封面"

        # 与正式构建一致的明暗判断
        top = cover_im.crop((0, 0, cover_im.width, max(1, int(cover_im.height * 0.12)))).convert("L")
        avg_lum = top.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
        title_im = mb.render_title_image(510, 32, title, author, light_bg=avg_lum > 150)

        bg = mb.fill_crop(cover_im, 640, 1136).convert("RGBA")
        bg.alpha_composite(title_im, (66, 60))

        logo_file = request.files.get("logo")
        if logo_file and logo_file.filename:
            try:
                logo = Image.open(logo_file.stream).convert("RGBA")
                lh = 34
                lw = max(1, int(logo.width * lh / logo.height))
                logo = logo.resize((lw, lh), Image.Resampling.LANCZOS)
                if lw > 520:
                    nw = 520
                    logo = logo.resize((nw, max(1, int(logo.height * nw / logo.width))), Image.Resampling.LANCZOS)
                bg.alpha_composite(logo, ((640 - logo.width) // 2, 1136 - 34 - 40))
            except (UnidentifiedImageError, OSError):
                pass

        icon_file = request.files.get("icon")
        sq = None
        if icon_file and icon_file.filename:
            try:
                icon_im = Image.open(icon_file.stream).convert("RGBA")
                side = min(icon_im.size)
                x, y = (icon_im.width - side) // 2, (icon_im.height - side) // 2
                sq = icon_im.crop((x, y, x + side, y + side))
            except (UnidentifiedImageError, OSError):
                sq = None
        if sq is None:
            side = min(cover_im.size)
            x, y = (cover_im.width - side) // 2, (cover_im.height - side) // 2
            sq = cover_im.crop((x, y, x + side, y + side)).convert("RGBA")
        flat = Image.new("RGBA", sq.size, (255, 255, 255, 255))
        icon_preview = Image.alpha_composite(flat, sq).convert("RGB").resize((114, 114), Image.Resampling.LANCZOS)

        news = mb.render_newsstand(cover_im, 180, 270)

        return jsonify(
            cover=data_url(bg, "JPEG"),
            newsstand=data_url(news),
            icon=data_url(icon_preview),
            note=note,
        )
    except Exception as e:  # 预览失败不应让页面报错崩溃
        return jsonify(error=str(e)), 400


# ----------------------------------------------------------------------------
# 生成 IPA
# ----------------------------------------------------------------------------
@app.post("/api/build")
def api_build():
    base = resolve_base()
    if not base:
        return jsonify(error="服务器上找不到底包 IPA（请放到网站目录并命名为 base.ipa）"), 503

    form = request.form
    title = (form.get("title") or "").strip()
    if not title:
        return jsonify(error="请填写书名"), 400
    bundle_id = (form.get("bundle_id") or "").strip()
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9.-]+$", bundle_id):
        return jsonify(error="应用包名不合法：应类似 com.example.mybook（字母、数字、点和连字符）"), 400

    version = (form.get("version") or "1.0").strip() or "1.0"
    cfg = {
        "title": title,
        "author": (form.get("author") or "").strip(),
        "bundle_id": bundle_id,
        "version": version,
        "chapters": "chapters",
        "accent": (form.get("accent") or "#3498DB").strip() or "#3498DB",
    }
    for key in ("display_name", "copyright", "uuid", "url_scheme", "icon_background"):
        v = (form.get(key) or "").strip()
        if v:
            cfg[key] = v

    work = Path(tempfile.mkdtemp(prefix="bookweb_job_"))
    try:
        book_dir = work / "book"
        (book_dir / "chapters").mkdir(parents=True)
        (book_dir / "images").mkdir(parents=True)

        # 封面 / 图标 / Logo
        for field, cfg_key, prefix in (("cover", "cover", "cover"), ("icon", "icon", "icon"), ("logo", "logo", "logo")):
            f = request.files.get(field)
            if f and f.filename:
                ext = Path(f.filename).suffix.lower()
                if ext not in IMAGE_EXT:
                    return jsonify(error=f"{prefix} 只支持图片格式（jpg / png / webp 等）"), 400
                fn = prefix + (".jpg" if ext == ".jpeg" else ext)
                f.save(book_dir / fn)
                cfg[cfg_key] = fn

        # 章节文件（EPUB 需单独使用，不能和其他章节混用）
        chapter_files = [f for f in request.files.getlist("chapters") if f and f.filename]
        epubs = [f for f in chapter_files if Path(f.filename).suffix.lower() == ".epub"]
        if epubs and len(chapter_files) > 1:
            return jsonify(
                error="EPUB 导入需单独使用：一次只能上传一个 .epub，不要和其他章节文件混在一起"
            ), 400
        seen = set()
        saved_chapters = 0
        for f in chapter_files:
            ext = Path(f.filename).suffix.lower()
            if ext not in CHAPTER_EXT:
                return jsonify(error=f"不支持的章节文件类型：{clean_filename(f.filename)}（支持 .md / .txt / .xhtml / .ncx / .epub）"), 400
            fn = unique_name(clean_filename(f.filename, "chapter"), seen)
            f.save(book_dir / "chapters" / fn)
            saved_chapters += 1
        if saved_chapters == 0:
            return jsonify(error="请至少上传一个章节文件（.md / .txt / .xhtml）或一个 .epub"), 400

        # 插图
        seen_img = set()
        for f in request.files.getlist("images"):
            if not f or not f.filename:
                continue
            ext = Path(f.filename).suffix.lower()
            if ext not in IMAGE_EXT:
                return jsonify(error=f"不支持图片格式：{clean_filename(f.filename)}"), 400
            fn = unique_name(clean_filename(f.filename, "image"), seen_img)
            f.save(book_dir / "images" / fn)

        (book_dir / "book.json").write_text(
            json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", "utf-8"
        )

        out_ipa = work / "out.ipa"
        args = SimpleNamespace(
            book_dir=str(book_dir), out=str(out_ipa), base=str(base), sign=True, keep=False
        )
        log_buf = io.StringIO()
        try:
            with redirect_stdout(log_buf):
                mb.build(args)
        except Exception as e:
            return jsonify(error=str(e), log=log_buf.getvalue().splitlines()), 400

        filename = re.sub(r'[\\/:*?"<>|\r\n]+', "_", title)[:40]
        filename = f"{filename}_{version}_报刊杂志.ipa"
        token = uuid.uuid4().hex
        final_path = BUILD_ROOT / f"{token}.ipa"
        shutil.move(str(out_ipa), str(final_path))

        logs = log_buf.getvalue().splitlines()
        pages = None
        urn = ""
        for line in logs:
            m = re.search(r"已生成 EPUB：(\d+) 页", line)
            if m:
                pages = int(m.group(1))
            m = re.search(r"UUID：(\S+)", line)
            if m:
                urn = m.group(1)

        result = {
            "token": token,
            "path": final_path,
            "filename": filename,
            "size_mb": round(final_path.stat().st_size / 1024 / 1024, 1),
            "pages": pages,
            "uuid": urn,
            "bundle_id": bundle_id,
            "version": version,
            "created": time.time(),
        }
        with _results_lock:
            # 只保留最近 12 个构建结果，清理过期文件
            old = sorted(_results.values(), key=lambda r: r["created"])
            while len(old) >= 12:
                r = old.pop(0)
                _results.pop(r["token"], None)
                try:
                    r["path"].unlink(missing_ok=True)
                except OSError:
                    pass
            _results[token] = result

        return jsonify(
            token=token,
            url=f"/api/download/{token}",
            filename=filename,
            size_mb=result["size_mb"],
            pages=pages,
            uuid=urn,
            bundle_id=bundle_id,
            log=logs,
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)


@app.get("/api/download/<token>")
def api_download(token):
    with _results_lock:
        r = _results.get(token)
    if not r or not r["path"].is_file():
        abort(404)
    return send_file(
        r["path"],
        as_attachment=True,
        download_name=r["filename"],
        mimetype="application/octet-stream",
    )


@app.errorhandler(413)
def too_large(_e):
    if request.path.startswith("/api/"):
        return jsonify(error="上传内容超过 200MB 限制"), 413
    return "上传内容过大", 413


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Book工坊：http://127.0.0.1:{port}")
    app.run(host=host, port=port, debug=False, threaded=True)
