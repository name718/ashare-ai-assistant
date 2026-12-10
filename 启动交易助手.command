#!/bin/bash
set -e
cd "$(dirname "$0")"
if [ -x "$HOME/.local/bin/guanshi" ] && [ -f "$HOME/Library/LaunchAgents/com.guanshi.assistant.plist" ]; then
  "$HOME/.local/bin/guanshi" service start
  exec "$HOME/.local/bin/guanshi" open
fi
if ! command -v node >/dev/null; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then . "$NVM_DIR/nvm.sh"; fi
fi
if ! command -v node >/dev/null; then echo "需要安装 Node.js 22.22 或更高版本"; exit 1; fi
export PATH="$HOME/.local/bin:$PATH"
if [ ! -f .output/server/index.mjs ]; then npm ci && npm run build; fi
echo "请打开 http://127.0.0.1:3000"
exec npm start
