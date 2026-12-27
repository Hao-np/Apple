#!/data/data/com.termux/files/usr/bin/bash
# Book工坊 · Termux 启动脚本
# 用法：bash ~/bookweb/termux_start.sh   （按 Ctrl+C 停止）
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

# 申请唤醒锁，减少切到浏览器后服务被系统挂起 / 杀掉的概率
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock 2>/dev/null

echo "Book工坊启动中…"
echo "手机浏览器打开：http://127.0.0.1:${PORT:-8080}"
echo "（切到浏览器不会停；回到 Termux 按 Ctrl+C 停止，之后可执行 termux-wake-unlock 释放唤醒锁）"
exec env HOST="${HOST:-127.0.0.1}" PORT="${PORT:-8080}" python app.py
