#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_PID_FILE="/tmp/wasmos-bridge.pid"
BRIDGE_LOG="/tmp/wasmos-bridge.log"
NATIVE_PID_FILE="/tmp/wasmos-native.pid"
NATIVE_LOG="/tmp/wasmos-native.log"
VPS_HOST="${VPS_HOST:-ubuntu@your-vps-ip}"
VPS_TUNNEL_PORT="${VPS_TUNNEL_PORT:-9090}"

stop_all() {
  echo "Stopping WasmOS services..."
  if [[ -f "$NATIVE_PID_FILE" ]]; then
    kill "$(cat "$NATIVE_PID_FILE")" 2>/dev/null || true
    rm -f "$NATIVE_PID_FILE"
  fi
  pkill -f "backend/server-mac" 2>/dev/null || true
  if [[ -f "$BRIDGE_PID_FILE" ]]; then
    kill "$(cat "$BRIDGE_PID_FILE")" 2>/dev/null || true
    rm -f "$BRIDGE_PID_FILE"
  fi
  pkill -f "local-bridge/main.go" 2>/dev/null || true
  pkill -f "L ${VPS_TUNNEL_PORT}:127.0.0.1:18080" 2>/dev/null || true
  if docker info >/dev/null 2>&1; then
    (cd "$ROOT_DIR" && docker compose down) || true
  fi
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

# 4. In VPS-only mode, run lightweight native Mac WasmOS on 127.0.0.1:17420 (zero Docker/Colima)
if [[ "$WITH_LOCAL" == false && "$WITH_VPS" == true ]]; then
  if [[ ! -x "$ROOT_DIR/backend/server-mac" ]]; then
    echo "Building native Mac WasmOS gateway..."
    (cd "$ROOT_DIR/backend" && go build -o server-mac .)
  fi
  if [[ ! -x "$ROOT_DIR/backend/server-linux" ]]; then
    echo "Building Linux agent binary for VPS auto-deploy..."
    (cd "$ROOT_DIR/backend" && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o server-linux .)
  fi
  if ! lsof -iTCP:17420 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Starting native Mac WasmOS on http://localhost:17420 (zero Docker)..."
    WORKSPACE_DIR="$HOME" \
    WEB_DIR="$ROOT_DIR/web" \
    BIND_ADDR="127.0.0.1:17420" \
    PROFILE_FILE="$ROOT_DIR/.wasmos-profile.json" \
    WASMOS_LINUX_BIN="$ROOT_DIR/backend/server-linux" \
    nohup "$ROOT_DIR/backend/server-mac" >"$NATIVE_LOG" 2>&1 </dev/null & echo $! >"$NATIVE_PID_FILE"
  else
    echo "Native WasmOS already listening on http://localhost:17420."
  fi
fi

# 5. Start Mac ~/Downloads local bridge on 127.0.0.1:9091
if ! lsof -iTCP:9091 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Starting Mac ~/Downloads bridge on 127.0.0.1:9091..."
  (cd "$ROOT_DIR/local-bridge" && nohup go run main.go >"$BRIDGE_LOG" 2>&1 </dev/null & echo $! >"$BRIDGE_PID_FILE")
else
  echo "Mac ~/Downloads bridge already listening on 127.0.0.1:9091."
fi

# 6. Optionally open SSH tunnel to VPS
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
echo "  Local UI : http://localhost:17420"
echo "  Downloads: http://127.0.0.1:9091 (Mac ~/Downloads bridge)"
if [[ "$WITH_VPS" == true ]]; then
  echo "  VPS UI   : http://localhost:${VPS_TUNNEL_PORT}"
fi
echo "  Stop all : ./run.sh stop"
