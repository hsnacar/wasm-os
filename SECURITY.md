# Security Policy

## Deployment Model

WasmOS is designed exclusively for **loopback (`127.0.0.1`) + SSH tunnel** access.
Do **not** bind WasmOS directly to `0.0.0.0` on a public-facing interface without a strongly authenticated reverse proxy and TLS.

## Reporting a Vulnerability

If you discover a security issue (e.g. command injection, path traversal, privilege escalation, or auth bypass):

1. **Please do not open a public GitHub issue** with exploit details.
2. Contact the maintainer privately via GitHub Security Advisories or private message with reproduction steps.
3. We will acknowledge and work on a fix promptly before public disclosure.
