# sitekeep-dwg (acadrust DWG → DXF)

A small command-line program on [acadrust](https://github.com/hakanaktt/acadrust) (MPL-2.0) that reads a DWG and
writes ASCII DXF for SiteKeep's preview pipeline (`apps/server/src/previews/converters.ts`, `CDE_DWG_CONVERTER`).
The server runs it as a separate process, like LibreDWG's `dwg2dxf`. Why and how it compares: docs/features/VIEWERS.md,
"DWG readers".

    sitekeep-dwg [--failsafe] INPUT.dwg OUTPUT.dxf   # stdout: one JSON line (entity counts, skipped records, timings)
    sitekeep-dwg --version

Build: `cargo build --release --locked` (the Docker image builds it in the `acadrust` stage). The acadrust version is
pinned in `Cargo.toml` (`=x.y.z`) and `Cargo.lock`; change it only together with the comparison in VIEWERS.md and
regenerate `crates.json` (the crates compiled into the program, read by `tools/third-party-notices.mjs`):

    cargo metadata --format-version 1 --locked | node -e 'const m=JSON.parse(require("fs").readFileSync(0));const ids=new Set(m.resolve.nodes.map(n=>n.id));const out=m.packages.filter(p=>ids.has(p.id)&&p.name!=="sitekeep-dwg").map(p=>({name:p.name,version:p.version,license:p.license,repository:p.repository??null})).sort((a,b)=>a.name<b.name?-1:1);console.log(JSON.stringify(out,null,1))' > crates.json
