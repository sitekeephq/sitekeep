//! sitekeep-dwg: reads a DWG with acadrust (MPL-2.0) and writes it as ASCII DXF, the input of
//! SiteKeep's DXF preview pipeline (apps/server/src/previews/converters.ts). The server runs it
//! as a separate process, like LibreDWG's dwg2dxf.
//!
//!   sitekeep-dwg [--failsafe] [--version] INPUT.dwg OUTPUT.dxf
//!
//! stdout: one JSON line { ok, version, sourceVersion, entities: {TYPE: n}, blockEntities: {TYPE: n},
//!   diagnostics, skippedRecords, recoveredErrors, ms: {read, write} }
//! Exit codes: 0 written, 1 read/write failed, 2 usage.
use std::collections::BTreeMap;
use std::process::ExitCode;
use std::time::Instant;

use acadrust::io::dwg::{DwgReadOptions, DwgReader};
use acadrust::DxfWriter;

const ACADRUST_VERSION: &str = "0.6.8";

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn json_counts(m: &BTreeMap<String, usize>) -> String {
    let parts: Vec<String> = m.iter().map(|(k, v)| format!("{}:{}", json_str(k), v)).collect();
    format!("{{{}}}", parts.join(","))
}

/// Entity counts of the written DXF: ENTITIES section and block definitions (BLOCK/ENDBLK left
/// out). Counted on the output, so they are what the preview pipeline will see.
fn count_dxf(bytes: &[u8]) -> (BTreeMap<String, usize>, BTreeMap<String, usize>) {
    let text = String::from_utf8_lossy(bytes);
    let mut lines = text.lines();
    let mut section = String::new();
    let mut expect_name = false;
    let mut entities = BTreeMap::new();
    let mut blocks = BTreeMap::new();
    while let (Some(code), Some(value)) = (lines.next(), lines.next()) {
        let code = code.trim();
        let value = value.trim();
        if code == "0" {
            match value {
                "SECTION" => expect_name = true,
                "ENDSEC" => section.clear(),
                _ if section == "ENTITIES" => *entities.entry(value.to_string()).or_insert(0) += 1,
                "BLOCK" | "ENDBLK" => {}
                _ if section == "BLOCKS" => *blocks.entry(value.to_string()).or_insert(0) += 1,
                _ => {}
            }
        } else if code == "2" && expect_name {
            section = value.to_string();
            expect_name = false;
        }
    }
    (entities, blocks)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("sitekeep-dwg {} (acadrust {})", env!("CARGO_PKG_VERSION"), ACADRUST_VERSION);
        return ExitCode::SUCCESS;
    }
    let failsafe = args.iter().any(|a| a == "--failsafe");
    let paths: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    if paths.len() != 2 {
        eprintln!("usage: sitekeep-dwg [--failsafe] INPUT.dwg OUTPUT.dxf");
        return ExitCode::from(2);
    }
    let fail = |stage: &str, msg: String| {
        println!("{{\"ok\":false,\"stage\":{},\"error\":{}}}", json_str(stage), json_str(&msg));
        eprintln!("ERROR {stage}: {msg}");
        ExitCode::from(1)
    };
    let t0 = Instant::now();
    let options = if failsafe { DwgReadOptions::failsafe() } else { DwgReadOptions::default() };
    let mut reader = match DwgReader::from_file_with_options(paths[0], options) {
        Ok(r) => r,
        Err(e) => return fail("open", e.to_string()),
    };
    let outcome = match reader.read_with_stats() {
        Ok(o) => o,
        Err(e) => return fail("read", e.to_string()),
    };
    let read_ms = t0.elapsed().as_millis();
    let t1 = Instant::now();
    let writer = DxfWriter::new(&outcome.document);
    let bytes = match writer.write_to_vec() {
        Ok(b) => b,
        Err(e) => return fail("write", e.to_string()),
    };
    if let Err(e) = std::fs::write(paths[1], &bytes) {
        return fail("write", e.to_string());
    }
    let write_ms = t1.elapsed().as_millis();
    let (entities, blocks) = count_dxf(&bytes);
    let s = &outcome.stats;
    let mut diag_codes: BTreeMap<String, usize> = BTreeMap::new();
    for d in &s.diagnostics {
        *diag_codes.entry(d.code.clone()).or_insert(0) += 1;
    }
    println!(
        "{{\"ok\":true,\"version\":{},\"sourceVersion\":{},\"entities\":{},\"blockEntities\":{},\"diagnostics\":{},\"skippedRecords\":{},\"recoveredErrors\":{},\"ms\":{{\"read\":{},\"write\":{}}}}}",
        json_str(env!("CARGO_PKG_VERSION")),
        json_str(&s.source_version),
        json_counts(&entities),
        json_counts(&blocks),
        json_counts(&diag_codes),
        s.skipped_source_records,
        s.recovered_errors,
        read_ms,
        write_ms
    );
    ExitCode::SUCCESS
}
