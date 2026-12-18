#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_PID_FILE="/tmp/wasmos-bridge.pid"
BRIDGE_LOG="/tmp/wasmos-bridge.log"
VPS_HOST="${VPS_HOST:-ubuntu@89.163.213.110}"
VPS_TUNNEL_PORT="${VPS_TUNNEL_PORT:-9090}"

stop_all() {
  echo "Stopping WasmOS services..."
  if [[ -f "$BRIDGE_PID_FILE" ]]; then
    kill "$(cat "$BRIDGE_PID_FILE")" 2>/dev/null || true
    rm -f "$BRIDGE_PID_FILE"
  fi
  pkill -f "local-bridge/main.go" 2>/dev/null || true
  pkill -f "L ${VPS_TUNNEL_PORT}:127.0.0.1:18080" 2>/dev/null || true
  (cd "$ROOT_DIR" && docker compose down) || true
  echo "Stopped."
  exit 0
}

BUILD_FLAG=""
WITH_LOCAL=true
WITH_VPS=false
for arg in "$@"; do
  case "$arg" in
    stop) stop_all ;;
    --build) BUILD_FLAG="--build" ;;
    --vps)
      WITH_VPS=true
      WITH_LOCAL=false
      ;;
    --local) WITH_LOCAL=true ;;
    -h|--help)
      echo "Usage: ./run.sh [--build] [--vps] [--local] [stop]"
      echo "  --build   Rebuild Docker image & Wasm engine"
      echo "  --vps     VPS-only mode: open SSH tunnel (localhost:${VPS_TUNNEL_PORT} -> ${VPS_HOST}) without starting Colima/Docker"
      echo "  --local   Also start local Docker container (use with --vps for both)"
      echo "  stop      Stop Docker container, local bridge, and SSH tunnel"
      exit 0
      ;;
  esac
done

if [[ "$WITH_LOCAL" == true ]]; then
  # 1. Ensure Docker / Colima is running
  if ! docker info >/dev/null 2>&1; then
    if command -v colima >/dev/null 2>&1; then
      echo "Starting Colima..."
      colima start
      if ! docker info >/dev/null 2>&1; then
        echo "Colima socket unreachable, restarting Colima..."
        colima restart
      fi
    else
      echo "Error: Docker daemon is not running." >&2
      exit 1
    fi
  fi

  # 2. Rebuild Wasm if --build is passed and cargo is installed
  if [[ -n "$BUILD_FLAG" ]] && command -v cargo >/dev/null 2>&1; then
    echo "Building Rust Wasm engine..."
    (cd "$ROOT_DIR/wasm-engine" && cargo build --target wasm32-unknown-unknown --release)
    cp "$ROOT_DIR/wasm-engine/target/wasm32-unknown-unknown/release/wasm_explorer_engine.wasm" "$ROOT_DIR/web/engine.wasm"
  fi

  # 3. Start local Docker container
  echo "Starting WasmOS Docker container..."
  (cd "$ROOT_DIR" && docker compose up -d $BUILD_FLAG)
fi

# 4. Start Mac ~/Downloads local bridge on 127.0.0.1:9091
if ! lsof -iTCP:9091 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Starting Mac ~/Downloads bridge on 127.0.0.1:9091..."
  (cd "$ROOT_DIR/local-bridge" && nohup go run main.go >"$BRIDGE_LOG" 2>&1 </dev/null & echo $! >"$BRIDGE_PID_FILE")
else
  echo "Mac ~/Downloads bridge already listening on 127.0.0.1:9091."
fi

# 5. Optionally open SSH tunnel to VPS
if [[ "$WITH_VPS" == true ]]; then
  if ! lsof -iTCP:"$VPS_TUNNEL_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Opening SSH tunnel to ${VPS_HOST} on localhost:${VPS_TUNNEL_PORT}..."
    ssh -f -N -o ExitOnForwardFailure=yes -L "${VPS_TUNNEL_PORT}:127.0.0.1:18080" "$VPS_HOST"
  else
    echo "SSH tunnel already listening on localhost:${VPS_TUNNEL_PORT}."
  fi
fi

echo ""
echo "WasmOS is ready:"
if [[ "$WITH_LOCAL" == true ]]; then
  echo "  Local UI : http://localhost:8080"
fi
echo "  Downloads: http://127.0.0.1:9091 (Mac ~/Downloads bridge)"
if [[ "$WITH_VPS" == true ]]; then
  echo "  VPS UI   : http://localhost:${VPS_TUNNEL_PORT}"
fi
echo "  Stop all : ./run.sh stop"
