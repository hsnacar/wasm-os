// ============================================================
// Core WebAssembly Engine & Linear Memory Helpers
// ============================================================
import { encoder, decoder } from "./state.js";

let wasm = null;

export function getWasm() {
  return wasm;
}

export async function initWasm() {
  const pill = document.getElementById("wasm-pill");
  try {
    const res = await fetch("engine.wasm");
    const { instance } = await WebAssembly.instantiateStreaming(res, {});
    wasm = instance.exports;
    updateWasmStats();
  } catch (err) {
    if (pill) pill.textContent = err.message;
  }
}

export function updateWasmStats() {
  if (!wasm) return;
  const bytes = wasm.memory.buffer.byteLength;
  const pages = bytes / 65536;
  const kb = Math.round(bytes / 1024);
  const pill = document.getElementById("wasm-pill");
  const hudWasm = document.getElementById("hud-wasm");
  const monWasm = document.getElementById("mon-wasm-details");
  if (pill) pill.textContent = `engine.wasm • ${pages} pages (${kb} KB)`;
  if (hudWasm) hudWasm.textContent = `${pages} pages (${kb} KB)`;
  if (monWasm) {
    monWasm.innerHTML =
      `engine.wasm • <strong>${pages} pages (${kb} KB)</strong><br>` +
      `SHA-256, Hex Dump, Magic-Byte, Search, Chmod`;
  }
}

export function readWasmOutput() {
  const ptr = wasm.get_output_ptr();
  const len = wasm.get_output_len();
  return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
}

export function withWasmBytes(bytes, fn) {
  const ptr = wasm.alloc(bytes.length || 1);
  if (bytes.length > 0) {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  }
  try {
    return fn(ptr, bytes.length);
  } finally {
    wasm.dealloc(ptr, bytes.length || 1);
  }
}

export function hashPinWithWasm(pin) {
  if (!pin || !wasm) return "";
  const bytes = encoder.encode(`wasmos_pin:${pin}`);
  return withWasmBytes(bytes, (ptr, len) => {
    wasm.compute_sha256(ptr, len);
    return readWasmOutput();
  });
}
