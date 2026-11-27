import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { snapshot } from '../src/state/store';
import { FIXTURE_DIR, loadManifest, readFixture } from './fixtures';
import { MIHOMO, mihomoTest } from './helpers';

const INVALID_DIR = join(FIXTURE_DIR, 'invalid');
const invalid = readdirSync(INVALID_DIR).filter((f) => f.endsWith('.yaml'));
/** Errors that only show up when mihomo runs (bind, dial or download time), not in `mihomo -t`. */
const RUNTIME_ONLY = new Set(['E-PORT-CLASH', 'E-GROUP-DIALER', 'E-MRS-CLASSICAL']);

describe('P1: one invalid fixture per Error code', () => {
  it.each(invalid.map((f) => [f]))('%s is flagged and blocks export', (file) => {
    const code = file.replace(/\.yaml$/, '');
    const text = readFileSync(join(INVALID_DIR, file), 'utf8');
    const errors = snapshot(text).diagnostics.filter((d) => d.severity === 'error');
    expect(errors.map((e) => e.code)).toContain(code);
    // Every error carries a line so the source pane can reveal it.
    for (const e of errors) expect(e.line, `${e.code} ${e.message}`).toBeTypeOf('number');
  });

  it.skipIf(!MIHOMO).each(invalid.filter((f) => !RUNTIME_ONLY.has(f.replace(/\.yaml$/, ''))).map((f) => [f]))('%s is also rejected by mihomo -t', (file) => {
    expect(mihomoTest(readFileSync(join(INVALID_DIR, file), 'utf8'))).not.toBeNull();
  });
});

describe('P1: valid fixtures have no validator errors', () => {
  it.each(loadManifest().filter((f) => f.mihomoValid).map((f) => [f.file]))('%s', (file) => {
    const errors = snapshot(readFixture(file)).diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);
  });
});

describe('diagnostics point at entities', () => {
  it('a dangling group member names the group and field', () => {
    const text = 'proxies:\n  - {name: a, type: socks5, server: 192.0.2.1, port: 1}\nproxy-groups:\n  - name: G\n    type: select\n    proxies:\n      - a\n      - nope\nrules:\n  - MATCH,G\n';
    const d = snapshot(text).diagnostics.find((x) => x.code === 'E-REF')!;
    expect(d.ref).toMatchObject({ kind: 'group', name: 'G' });
    expect(d.field).toBe('proxies');
    expect(d.line).toBe(8);
  });
  it('listener rule naming a missing sub-rule is a warning, not an error', () => {
    const text = 'listeners:\n  - {name: l, type: socks, port: 7891, rule: nope}\nrules:\n  - MATCH,DIRECT\n';
    const ds = snapshot(text).diagnostics;
    expect(ds.find((x) => x.code === 'W-SUBRULE-FALLBACK')?.severity).toBe('warning');
    expect(ds.filter((x) => x.severity === 'error')).toEqual([]);
  });
});
