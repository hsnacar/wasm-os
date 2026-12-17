use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::RefCell;

thread_local! {
    static OUTPUT_BUF: RefCell<Vec<u8>> = RefCell::new(Vec::with_capacity(4096));
}

fn set_output(bytes: &[u8]) -> usize {
    OUTPUT_BUF.with(|buf| {
        let mut b = buf.borrow_mut();
        b.clear();
        b.extend_from_slice(bytes);
        b.len()
    })
}

#[no_mangle]
pub extern "C" fn alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let layout = Layout::from_size_align(size, 1).unwrap();
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    let layout = Layout::from_size_align(size, 1).unwrap();
    unsafe { std_dealloc(ptr, layout) }
}

#[no_mangle]
pub extern "C" fn get_output_ptr() -> *const u8 {
    OUTPUT_BUF.with(|buf| buf.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn get_output_len() -> usize {
    OUTPUT_BUF.with(|buf| buf.borrow().len())
}

// ============================================================
// 1. Pure Rust SHA-256 Implementation (FIPS 180-4)
// ============================================================
const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, val) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&val.to_be_bytes());
    }
    out
}

#[no_mangle]
pub extern "C" fn compute_sha256(ptr: *const u8, len: usize) -> usize {
    let data = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    let digest = sha256_bytes(data);
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{:02x}", b));
    }
    set_output(hex.as_bytes())
}

// ============================================================
// 2. Hex + ASCII Dump Generator
// ============================================================
#[no_mangle]
pub extern "C" fn generate_hex_dump(ptr: *const u8, len: usize, max_bytes: usize) -> usize {
    let data = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len.min(max_bytes)) }
    };

    let mut out = String::with_capacity(data.len() * 5);
    for (row_idx, chunk) in data.chunks(16).enumerate() {
        let offset = row_idx * 16;
        out.push_str(&format!("{:08x}  ", offset));

        for i in 0..16 {
            if i == 8 {
                out.push(' ');
            }
            if i < chunk.len() {
                out.push_str(&format!("{:02x} ", chunk[i]));
            } else {
                out.push_str("   ");
            }
        }

        out.push_str(" |");
        for &b in chunk {
            if (0x20..=0x7e).contains(&b) {
                out.push(b as char);
            } else {
                out.push('.');
            }
        }
        out.push_str("|\n");
    }

    if len > max_bytes {
        out.push_str(&format!(
            "\n... ({} byte daha var; ilk {} byte gosterildi)",
            len - max_bytes,
            max_bytes
        ));
    }

    set_output(out.as_bytes())
}

// ============================================================
// 3. File Magic-Byte & Text Statistics Analyzer
// ============================================================
fn detect_magic(data: &[u8]) -> &'static str {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "PNG Image (Magic Bytes)"
    } else if data.starts_with(b"\x00asm") {
        "WebAssembly Binary (.wasm)"
    } else if data.starts_with(b"\x7fELF") {
        "Linux ELF Executable/Shared Lib"
    } else if data.starts_with(b"%PDF-") {
        "PDF Document"
    } else if data.starts_with(b"PK\x03\x04") {
        "ZIP Archive"
    } else if data.starts_with(b"\x1f\x8b") {
        "GZIP Archive"
    } else if data.starts_with(b"\xff\xd8\xff") {
        "JPEG Image"
    } else if data.starts_with(b"#!") {
        "Shell / Shebang Script"
    } else if std::str::from_utf8(data).is_ok() {
        "UTF-8 Text"
    } else {
        "Raw Binary"
    }
}

#[no_mangle]
pub extern "C" fn analyze_file(ptr: *const u8, len: usize) -> usize {
    let data = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };

    let kind = detect_magic(data);
    let is_utf8 = std::str::from_utf8(data).is_ok();
    let null_bytes = data.iter().filter(|&&b| b == 0).count();
    let lines = if data.is_empty() {
        0
    } else {
        data.iter().filter(|&&b| b == b'\n').count() + 1
    };
    let words = match std::str::from_utf8(data) {
        Ok(s) => s.split_whitespace().count(),
        Err(_) => 0,
    };

    let digest = sha256_bytes(data);
    let mut sha = String::with_capacity(64);
    for b in digest {
        sha.push_str(&format!("{:02x}", b));
    }

    let json = format!(
        "{{\"kind\":\"{}\",\"isUtf8\":{},\"size\":{},\"lines\":{},\"words\":{},\"nullBytes\":{},\"sha256\":\"{}\"}}",
        kind, is_utf8, data.len(), lines, words, null_bytes, sha
    );
    set_output(json.as_bytes())
}

// ============================================================
// 4. Fast Case-Insensitive Search in Wasm Memory
// ============================================================
#[no_mangle]
pub extern "C" fn search_text(
    hay_ptr: *const u8,
    hay_len: usize,
    needle_ptr: *const u8,
    needle_len: usize,
) -> usize {
    if hay_ptr.is_null() || needle_ptr.is_null() || hay_len == 0 || needle_len == 0 {
        return set_output(b"{\"count\":0,\"lines\":[]}");
    }
    let hay = unsafe { std::slice::from_raw_parts(hay_ptr, hay_len) };
    let needle = unsafe { std::slice::from_raw_parts(needle_ptr, needle_len) };

    let hay_str = String::from_utf8_lossy(hay).to_lowercase();
    let needle_str = String::from_utf8_lossy(needle).to_lowercase();

    let mut total_count = 0usize;
    let mut matching_lines = Vec::new();

    for (idx, line) in hay_str.lines().enumerate() {
        let c = line.matches(&needle_str).count();
        if c > 0 {
            total_count += c;
            if matching_lines.len() < 50 {
                matching_lines.push((idx + 1).to_string());
            }
        }
    }

    let json = format!(
        "{{\"count\":{},\"lines\":[{}]}}",
        total_count,
        matching_lines.join(",")
    );
    set_output(json.as_bytes())
}

// ============================================================
// 5. Unix Permission Bitmask Calculator
// ============================================================
fn triad_str(bits: u32) -> String {
    let r = if bits & 4 != 0 { 'r' } else { '-' };
    let w = if bits & 2 != 0 { 'w' } else { '-' };
    let x = if bits & 1 != 0 { 'x' } else { '-' };
    format!("{}{}{}", r, w, x)
}

#[no_mangle]
pub extern "C" fn describe_mode(mode: u32) -> usize {
    let masked = mode & 0o777;
    let owner = (masked >> 6) & 7;
    let group = (masked >> 3) & 7;
    let other = masked & 7;

    let symbolic = format!("{}{}{}", triad_str(owner), triad_str(group), triad_str(other));
    let octal = format!("{:04o}", masked);
    let warning = if other & 2 != 0 {
        "World-writable (herkes yazabilir)"
    } else if masked == 0o777 {
        "Tam acik izin (0777)"
    } else {
        ""
    };

    let json = format!(
        "{{\"octal\":\"{}\",\"symbolic\":\"{}\",\"owner\":{},\"group\":{},\"other\":{},\"warning\":\"{}\"}}",
        octal, symbolic, owner, group, other, warning
    );
    set_output(json.as_bytes())
}

// ============================================================
// 6. Line-by-Line LCS Diff in Wasm Linear Memory
// ============================================================
#[no_mangle]
pub extern "C" fn compute_diff(
    orig_ptr: *const u8,
    orig_len: usize,
    cur_ptr: *const u8,
    cur_len: usize,
) -> usize {
    let orig_bytes = if orig_ptr.is_null() || orig_len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(orig_ptr, orig_len) }
    };
    let cur_bytes = if cur_ptr.is_null() || cur_len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(cur_ptr, cur_len) }
    };

    let orig_str = String::from_utf8_lossy(orig_bytes);
    let cur_str = String::from_utf8_lossy(cur_bytes);
    let a: Vec<&str> = orig_str.lines().collect();
    let b: Vec<&str> = cur_str.lines().collect();

    // Cap DP table for huge files to keep memory bounded
    let n = a.len().min(600);
    let m = b.len().min(600);
    let cols = m + 1;
    let mut dp = vec![0u32; (n + 1) * cols];

    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * cols + j] = if a[i] == b[j] {
                dp[(i + 1) * cols + (j + 1)] + 1
            } else {
                dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
            };
        }
    }

    let mut out = String::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if a[i] == b[j] {
            out.push_str("  ");
            out.push_str(a[i]);
            out.push('\n');
            i += 1;
            j += 1;
        } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
            out.push_str("- ");
            out.push_str(a[i]);
            out.push('\n');
            i += 1;
        } else {
            out.push_str("+ ");
            out.push_str(b[j]);
            out.push('\n');
            j += 1;
        }
    }
    while i < n {
        out.push_str("- ");
        out.push_str(a[i]);
        out.push('\n');
        i += 1;
    }
    while j < m {
        out.push_str("+ ");
        out.push_str(b[j]);
        out.push('\n');
        j += 1;
    }

    set_output(out.as_bytes())
}
