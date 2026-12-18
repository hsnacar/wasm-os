# WasmOS — Multi-VPS Linux Desktop & Server Control Plane

**WasmOS** is a lightweight, browser-based desktop environment powered by **Go**, **WebAssembly (Rust)**, and **SSH**, designed to manage local containers and multiple remote Linux VPS servers from a single unified OS-style interface — without opening public management ports.

---

## Key Features

- **Multi-VPS Management over Zero-Port SSH Proxy**
  - Add multiple Remote VPS servers in **Control Panel → Accounts & VPS** (with optional PIN lock).
  - Guided one-click **Deploy Agent & Connect** over SSH (supports password, private key, or local `~/.ssh/id_ed25519` / `id_rsa`).
  - In-memory SSH reverse proxy (`/vps-tunnel/<key>/`) with automatic keepalives and per-account open-window sessions.
  - Optional remote agent uninstall when deleting a server account.
- **File Manager & Code Inspector**
  - Multi-window file browser with List / Grid / Norton Commander dual-pane mode, recursive search, Zip/Unzip, `chmod`, rename, upload/download.
  - **CodeMirror 5** editor with syntax highlighting, **Prettier** code formatting, **Marked + Highlight.js** Markdown preview, diff viewer, and **Wasm** hex/SHA-256 inspection.
  - **Media Viewer** with HTML5 audio/video, image preview, and **PDF.js** viewer.
- **Full PTY Terminal (`xterm.js`)**
  - Real interactive WebSocket PTY shell (`zsh`/`bash`) with multi-tab support and quick-command pills.
- **Database Explorer (`Tabulator`)**
  - Connect to **PostgreSQL**, **MongoDB**, **Redis**, and **SQLite** (including `:memory:`).
  - Browse schemas/tables/collections/keys, run SQL or MongoDB (`find`, `aggregate`, `count`, `insertOne`, `deleteOne`) queries, filter/sort results, and export CSV/JSON.
- **System Administration Apps**
  - **System Monitor**: Live CPU, RAM, Disk, processes, systemd services, Docker containers, and open ports.
  - **UFW Firewall**, **Nginx**, and **Apache2** managers (auto-shown only on hosts where installed): routes/VirtualHosts, config syntax testing, reload, and live logs.
  - **Apps & Package Manager** (`apt` / `apk`), **Log Viewer**, and **Disk Cleaner**.
- **Internal Browser & Control Panel**
  - Preview local/remote server ports (`localhost:<port>`), responsive device presets, **Eruda DevTools**, JSON tree viewer, and Control Panel domain allowlist (`/proxy-ext`).
- **Built-in MCP Server (`/mcp`)**
  - Expose 16 read-only/diagnostic tools over Model Context Protocol for AI agents.

---

## Quick Start

### 1. Native Lightweight Mode (Zero Docker, ~15 MB RAM)

Requires **Go 1.22+** (or 1.26+ for full DB drivers):

```bash
git clone https://github.com/hsnacar/wasm-os.git
cd wasm-os
./run.sh --vps
```

Open **`http://localhost:8080`** in your browser. Use **Control Panel → Accounts & VPS** to add your remote Linux servers.

### 2. Docker Mode

```bash
docker compose up --build -d
```

Open **`http://localhost:8080`** in your browser.

---

## Security Model

- Remote VPS agents bind strictly to **`127.0.0.1:18080`** — no public ports are exposed on your servers.
- All communication with remote VPS servers travels through encrypted SSH tunnels (`golang.org/x/crypto/ssh`).
- Account lists and project shortcuts stay on your local machine and are **never** synced to remote VPS `profile.json` files.
- Internal Browser blocks external websites by default unless explicitly allowlisted in Control Panel.

---

## Testing

```bash
node tests/ui-test.mjs
```

---

## License

[MIT](LICENSE)
