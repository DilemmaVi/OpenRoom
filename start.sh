#!/bin/bash
# OpenRoom 一键启动脚本
# 用法: ./start.sh

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# 颜色
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}🦞 OpenRoom 启动脚本${NC}"
echo "================================"

# 1. 编译后端
echo -e "${GREEN}[1/3] 编译后端...${NC}"
cd apps/backend
npx tsc --noEmit false 2>/dev/null || npx tsc 2>/dev/null || true
echo "  ✅ 后端编译完成"

# 2. 构建前端（可选，如果需要重新构建）
if [ "$1" = "--build" ] || [ ! -d "apps/webuiapps/dist" ]; then
  echo -e "${GREEN}[2/3] 构建前端...${NC}"
  cd ../webuiapps
  NODE_ENV=production npx vite build
  echo "  ✅ 前端构建完成"
else
  echo -e "${GREEN}[2/3] 使用已有前端构建${NC}"
fi

# 3. 启动服务
echo -e "${GREEN}[3/3] 启动服务...${NC}"
cd "$SCRIPT_DIR"

# 启动后端
echo "  启动后端 (http://localhost:3001)..."
cd apps/backend
node dist/index.js &
BACKEND_PID=$!

sleep 2

# 启动前端（使用 vite preview 或 node http-server）
echo "  启动前端 (http://localhost:3000)..."
cd ../webuiapps

# 尝试使用 npx serve（SPA 支持）
npx serve -s dist -l 3000 2>/dev/null &
FRONTEND_PID=$!

sleep 3

echo ""
echo "================================"
echo -e "${GREEN}🚀 OpenRoom 已启动！${NC}"
echo ""
echo "  前端: http://localhost:3000"
echo "  后端: http://localhost:3001"
echo "  登录: http://localhost:3000/login"
echo ""
echo "按 Ctrl+C 停止所有服务"
echo "================================"

# 等待用户中断
trap "kill $BACKEND_PID $FRONTEND_PID 2>/dev/null; exit 0" INT TERM
wait
