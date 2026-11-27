# mihomo config editor

A visual, lossless, browser-only editor for [mihomo](https://github.com/MetaCubeX/mihomo) (Clash Meta) YAML configs.
Nothing you load ever leaves the browser: there is no backend, no CDN and no telemetry.

Status: **P0 Foundations** of the architecture plan. You can open, paste or drop a config, edit it in the
source pane, compare it with what you loaded, and export it. The structured editors arrive in P1, the chain
compiler in P2, the topology view in P3.

## What P0 guarantees

- **Byte-identical export.** Until you change something, Download and Copy return exactly the bytes you loaded:
  comments, anchors, `<<:` merge keys, quoting, key order, blank lines, CRLF line endings and a UTF-8 BOM all survive.
- **The AST keeps everything.** The `yaml` v2 Document AST is the source of truth. Tests prove that re-printing it
  keeps every value, comment, anchor, alias and merge key for every fixture.
- **Exports pass `mihomo -t`.** CI runs the real mihomo binary (v1.19.34) on every exported fixture.
- **Errors block export.** YAML syntax errors, duplicate keys and a non-mapping root are reported with their line;
  exporting anyway needs an explicit confirmation.

## Develop

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # unit + round-trip tests
MIHOMO_BIN=/path/to/mihomo npm test     # also runs mihomo -t on every exported fixture
MIHOMO_BIN=/path/to/mihomo npm run check:mihomo   # same gate as a shell script
npm run build        # static site in dist/, relocatable (base: './')
```

The build is a static folder: serve `dist/` from GitHub Pages (the CI workflow deploys `main` once Pages is set
to "GitHub Actions") or any static host.

## Layout

| Path | What it is |
| --- | --- |
| `src/core/document.ts` | Parse, diagnostics, lossless export, AST re-print, overview projections |
| `src/core/format.ts` | Line ending, BOM, indent and final-newline detection |
| `src/core/modules.ts` | Top-level mihomo keys mapped to editor modules (plan section 1) |
| `src/components/` | App shell, overview, Monaco source and diff panes (Monaco is bundled, YAML only) |
| `fixtures/` | Round-trip corpus; `manifest.json` marks which ones must pass `mihomo -t` |
| `tests/` | Vitest suites: `roundtrip`, `document`, `mihomo` (needs `MIHOMO_BIN`) |
| `.github/workflows/ci.yml` | Typecheck, tests, `mihomo -t`, build, Pages deploy |

`fixtures/official-template.yaml` is the upstream `docs/config.yaml` from the mihomo Meta branch. It is checked for
round-trip only, because it uses placeholder paths (`/path/to/ui/folder/`) that `mihomo -t` rejects by design.
