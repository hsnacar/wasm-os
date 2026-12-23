# Contributing to WasmOS

Contributions, bug reports, and feature ideas are welcome!

## Local Development

1. Clone the repository and start the Go backend:
   ```bash
   cd backend
   BIND_ADDR=127.0.0.1:17420 WORKSPACE_DIR=$HOME WEB_DIR=../web go run .
   ```
2. Open `http://127.0.0.1:17420` in your browser.

## Before Submitting a Pull Request

- Keep `go test -v ./...` in `backend/` passing.
- Run JS syntax checks on modified frontend files:
  ```bash
  find web/src -name "*.js" -print0 | xargs -0 -n1 node --check
  ```
- Ensure no personal credentials, `.db` files, or compiled binaries are included in your diff.
- Preserve both **EN** and **TR** translations in `web/src/core/i18n.js`.
