#!/data/data/com.termux/files/usr/bin/bash
# Book工坊 · Termux 一键安装脚本
# 用法：cd ~/bookweb && bash termux_setup.sh
set -u

DIR="$(cd "$(dirname "$0")" && pwd)"
PIP_MIRROR="${PIP_MIRROR:-https://pypi.tuna.tsinghua.edu.cn/simple}"

say() { printf '\n\033[1;36m== %s ==\033[0m\n' "$*"; }

if [ -z "${PREFIX:-}" ] || [ ! -d "${PREFIX:-}" ]; then
  echo "请在 Termux 里运行本脚本。"; exit 1
fi

say "1/5 更新软件源"
if ! pkg update -y; then
  echo "pkg update 失败：请先运行 termux-change-repo 选一个国内镜像，再重试。"
  exit 1
fi

say "2/5 安装 Python、Pillow、cryptography"
if ! pkg install -y python python-pip python-pillow python-cryptography; then
  echo "核心依赖安装失败，请检查网络后重试（可先 termux-change-repo 换镜像）。"
  exit 1
fi

say "3/5 安装中文字体 otf-noto-sans-cjk（约 23MB）"
if ! pkg install -y otf-noto-sans-cjk; then
  echo "字体包没有装上，会先尝试用手机系统自带的中文字体；若生成时报「找不到字体」，请手动执行 pkg install otf-noto-sans-cjk"
fi

say "4/5 安装 Flask（清华 PyPI 镜像）"
if ! python -m pip install --upgrade flask -i "$PIP_MIRROR"; then
  echo "首次安装失败，补充 clang 编译工具后重试…"
  if ! (pkg install -y clang && python -m pip install --upgrade flask -i "$PIP_MIRROR"); then
    echo "Flask 安装失败。可尝试换镜像：PIP_MIRROR=https://mirrors.aliyun.com/pypi/simple/ bash termux_setup.sh"
    exit 1
  fi
fi

say "5/5 自检"
python - <<'PY'
import sys, PIL, flask
from PIL import Image
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
print("Python", sys.version.split()[0], "· Flask", getattr(flask, "__version__", "ok"), "· Pillow", PIL.__version__)
print("AES / 图片 / Web 依赖均可用")
PY
[ $? -eq 0 ] || { echo "自检失败"; exit 1; }

# 底包：本目录没有就自动去手机「下载」目录找
if [ ! -f "$DIR/base.ipa" ]; then
  for c in \
    "$HOME/storage/downloads/base.ipa" \
    "$HOME/storage/downloads/换书底包_网站专用.ipa" \
    "$HOME/storage/downloads/乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa" \
    "$DIR/../乔布斯传_1.7_iPhone5_iPad_报刊杂志.ipa"; do
    if [ -f "$c" ]; then
      cp "$c" "$DIR/base.ipa" && echo "已复制底包：$c -> $DIR/base.ipa"
      break
    fi
  done
fi

if [ -f "$DIR/base.ipa" ]; then
  echo "底包就绪：$DIR/base.ipa"
else
  echo "还没找到底包：请把「换书底包_网站专用.ipa」改名为 base.ipa 放进 $DIR/"
fi

say "安装完成"
echo "启动：bash $DIR/termux_start.sh"
echo "然后手机浏览器打开 http://127.0.0.1:8080"
