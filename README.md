# mihomo config editor

A visual, lossless, browser-only editor for [mihomo](https://github.com/MetaCubeX/mihomo) (Clash Meta) YAML configs.
Nothing you load ever leaves the browser: there is no backend, no CDN and no telemetry.

Status: **P1 Editing MVP** of the architecture plan. Open, paste or drop a config, then edit it with tables and
drawers for global inbounds, listeners, proxies (ss incl. 2022, vmess, vless incl. REALITY, trojan, hysteria2, tuic,
wireguard, socks5, http, snell), proxy providers, groups, rules (drag to reorder), rule providers and sub-rules, or in
the source pane. Renames update every reference, undo and redo cover both, and the diff pane shows exactly what
changed. The chain compiler arrives in P2, the topology view in P3; DNS and the advanced keys are edited in the
source pane until then.

## What P0 guarantees

- **Byte-identical export.** Until you change something, Download and Copy return exactly the bytes you loaded:
  comments, anchors, `<<:` merge keys, quoting, key order, blank lines, CRLF line endings and a UTF-8 BOM all survive.
- **The AST keeps everything.** The `yaml` v2 Document AST is the source of truth. Tests prove that re-printing it
  keeps every value, comment, anchor, alias and merge key for every fixture.
- **Exports pass `mihomo -t`.** CI runs the real mihomo binary (v1.19.34) on every exported fixture.
- **Errors block export.** YAML syntax errors, duplicate keys and a non-mapping root are reported with their line;
  exporting anyway needs an explicit confirmation.

## What P1 guarantees

- **Edits touch only their own bytes.** Each structured edit is a splice computed from the AST's source ranges:
  a changed scalar keeps its quote style, an added key or list item takes the indentation and flow or block style
  of its siblings, and moved rules carry the comments above them. Untouched lines stay byte-identical.
- **Anchors stay intact.** Editing a field inherited through `<<:` writes a local override on that item; editing a
  list reached through an alias gives that item its own copy. The drawer says when a value is shared.
- **Rename propagation.** Renaming a proxy, group, provider, rule provider, sub-rule or listener rewrites rule
  targets, group members, `use`, `RULE-SET` and `SUB-RULE` names, `IN-NAME`, listener `proxy` and `rule`,
  `dialer-proxy` (also in provider `override`), provider `proxy`, `default-selected`, `empty-fallback` and DNS
  `#group` fragments in one undo step.
- **Errors from the plan's matrix** (all except the chain ones): E-YAML, E-NAME-DUP, E-REQ, E-FORMAT,
  E-PORT-CLASH, E-REF, E-CYCLE, E-RULE-SYNTAX, E-GROUP-EMPTY, E-GROUP-DIALER, E-RELAY, E-MRS-CLASSICAL, E-LB-HASH and
  E-EMPTY-FALLBACK, plus W-SUBRULE-FALLBACK and W-DEFAULT-SELECTED. Clicking one opens the entity and field.
  `fixtures/invalid/` holds one file per Error code; three of them (port clash, dialer-proxy on a group, mrs with
  classical) pass `mihomo -t` and only fail when mihomo runs, which is why the editor checks them.
- **The P1 gate** (`tests/edit-suite.test.ts`): about 60 scripted edits run on every fixture. After each one the
  plain config must equal the expected change, the diff must stay within a per-edit line bound, the validator must
  report no new errors, and the export must pass `mihomo -t`.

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
| `src/core/patch.ts` | Byte-range patch primitives: set, delete, insert, move, rename keys and scalars |
| `src/core/commands.ts` | Command layer: entity add/delete, rename with reference propagation |
| `src/core/ir.ts` | Typed IR projected from the AST (proxies, groups, listeners, providers, rules) |
| `src/core/rules.ts` | Parenthesis-aware rule parser with part offsets |
| `src/core/schema.ts` | Field schemas per proxy, listener, group and provider type |
| `src/core/validate.ts` | Error and warning checks from the validation matrix |
| `src/views/`, `src/components/EntityDrawer.tsx` | Module tables, rule list, entity drawer |
| `src/core/format.ts` | Line ending, BOM, indent and final-newline detection |
| `src/core/modules.ts` | Top-level mihomo keys mapped to editor modules (plan section 1) |
| `src/components/` | App shell, overview, Monaco source and diff panes (Monaco is bundled, YAML only) |
| `fixtures/` | Round-trip corpus; `manifest.json` marks which ones must pass `mihomo -t` |
| `fixtures/invalid/` | One config per Error code; each must be flagged |
| `tests/` | Vitest suites: `roundtrip`, `document`, `patch`, `validate`, `edit-suite`, `mihomo` (`mihomo -t` parts need `MIHOMO_BIN`) |
| `.github/workflows/ci.yml` | Typecheck, tests, `mihomo -t`, build, Pages deploy |

`fixtures/official-template.yaml` is the upstream `docs/config.yaml` from the mihomo Meta branch. It is checked for
round-trip only, because it uses placeholder paths (`/path/to/ui/folder/`) that `mihomo -t` rejects by design.
