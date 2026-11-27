#!/bin/zsh
cd -- "${0:A:h}"
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  print '需要 Node.js 22 或更新版本。请安装后重新打开。'
  read -r '?按回车关闭'
  exit 1
fi
node companion/server.mjs
read -r '?按回车关闭'
