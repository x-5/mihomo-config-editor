# mihomo config editor

A visual, lossless, browser-only editor for [mihomo](https://github.com/MetaCubeX/mihomo) (Clash Meta) YAML configs.
Nothing you load ever leaves the browser: there is no backend, no CDN and no telemetry.

Status: **P3 Topology and simulator** of the architecture plan (on top of the P1 editors and P2 chain compiler). Open, paste or drop a config, then edit it with tables and
drawers for global inbounds, listeners, proxies (ss incl. 2022, vmess, vless incl. REALITY, trojan, hysteria2, tuic,
wireguard, socks5, http, snell), proxy providers, groups, rules (drag to reorder), rule providers and sub-rules, or in
the source pane. Renames update every reference, undo and redo cover both, and the diff pane shows exactly what
changed. Outbounds › Chains dials any proxy or group through another. Topology draws the whole traffic flow and
simulates a request through it. DNS and the advanced keys are edited in the source pane for now.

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

## What P2 guarantees

- **No relay, no dialer-proxy on groups.** A chained node gets `dialer-proxy` (scenario A). A chained group's
  providers get `override.dialer-proxy` (B1); a provider that also feeds an unchained group is copied as
  `<p>__via_<upstream>` instead. The group's own nodes are cloned into one generated inline provider
  `__chain_<group>__via_<upstream>` (B2). Other groups are never edited.
- **Managed and reversible.** Generated providers carry a `# managed: ...` comment, so the reverse parse turns them
  back into one group chain. Clones re-sync from their source nodes on every edit and export, and renames carry into
  clone and provider names. Removing a chain restores the file byte for byte.
- **Checks:** E-CYCLE over the combined dial graph, E-CHAIN-NESTED (a group with group members cannot be chained in
  v1), W-HEALTH-CHAIN, W-CHAIN-DEPTH, W-CHAIN-UDP, W-CLONE-INCLUDE (with a Quick Fix), W-CHAIN-FILTER and
  W-DOUBLE-DOWNLOAD. Legacy `type: relay` groups and `dialer-proxy` on a group get one-click migrations.
- **The P2 gate** (`tests/chains.test.ts`): golden outputs per scenario in `fixtures/golden/`, random chain specs that
  must survive the reverse parse, `mihomo -t` on every result, and a runtime check that boots mihomo and reads
  `GET /proxies` and `GET /providers/proxies` to confirm every node's dialer-proxy. Regenerate goldens with
  `UPDATE_GOLDEN=1`.

## What P3 guarantees

- **Left-to-right topology.** Columns are inbounds, rule blocks, groups (one column per nesting depth), hops (one per
  chain depth) and exits. ELK's layered algorithm places nodes in a Web Worker with each column fixed; layouts are
  cached by a hash of the graph, so edits relayout only when the structure changes. Loops draw as one red node.
- **Folding.** Consecutive rules with one target fold into a block; sub-rule sets, provider bundles and groups with
  more than 24 proxies fold too (split by the group's filter, in chunks of 24 when opened). Over 150 visible nodes the
  largest opened folds close again. Search opens exactly the folds on the way to a match.
- **Perspectives and highlight.** Full, By inbound, By rule (with the rule list beside the canvas) and By chain.
  Hover traces everything upstream and downstream; click pins and opens the drawer; Esc steps back.
- **Flow simulator.** Inbound, destination, port, network, user and process. It follows mihomo's order (listener
  `proxy:`, then listener `rule:`, then global rules), resolves select groups to `default-selected` or the first
  member and lists all candidates for url-test, fallback and load-balance, then follows dialer-proxy hops. GEOIP,
  GEOSITE, remote rule sets and DNS-dependent IP rules are reported as what the answer depends on.
- **The P3 gate:** `tests/topology.test.ts` lays out `fixtures/large-500-rules.yaml` (500 rules, 300 proxies) in under
  1.5 s and keeps every hover lookup under 16 ms; `tests/simulate.test.ts` sends 40 scripted requests through a real
  mihomo with local SOCKS5 stub upstreams and checks the simulator's rule and chain against `GET /connections`.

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
| `src/core/topology.ts`, `src/topology/` | Topology graph, folding, highlight closures; ELK layout worker |
| `src/core/simulate.ts` | Flow simulator |
| `src/core/chains.ts` | Chain compiler: reverse parse, scenarios A/B1/B2, clone re-sync, relay migration, chain checks |
| `src/views/`, `src/components/EntityDrawer.tsx` | Module tables, rule list, entity drawer |
| `src/core/format.ts` | Line ending, BOM, indent and final-newline detection |
| `src/core/modules.ts` | Top-level mihomo keys mapped to editor modules (plan section 1) |
| `src/components/` | App shell, overview, Monaco source and diff panes (Monaco is bundled, YAML only) |
| `fixtures/` | Round-trip corpus; `manifest.json` marks which ones must pass `mihomo -t` |
| `fixtures/invalid/` | One config per Error code; each must be flagged |
| `fixtures/golden/` | Expected compiler output for each chain scenario |
| `tests/` | Vitest suites: `roundtrip`, `document`, `patch`, `validate`, `edit-suite`, `chains`, `topology`, `simulate`, `mihomo` (`mihomo -t` parts need `MIHOMO_BIN`) |
| `.github/workflows/ci.yml` | Typecheck, tests, `mihomo -t`, build, Pages deploy |

`fixtures/official-template.yaml` is the upstream `docs/config.yaml` from the mihomo Meta branch. It is checked for
round-trip only, because it uses placeholder paths (`/path/to/ui/folder/`) that `mihomo -t` rejects by design.
