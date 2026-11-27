import { describe, expect, it } from 'vitest';
import { parseConfig, summarize, topLevelEntries, exportConfig, astStats } from '../src/core/document';
import { detectFormat, applyFormat } from '../src/core/format';
import { readFixture } from './fixtures';

describe('format detection', () => {
  it('detects CRLF, BOM, indent and final newline', () => {
    const f = detectFormat('﻿a: 1\r\nb:\r\n    - x\r\n');
    expect(f).toEqual({ eol: '\r\n', bom: true, indent: 4, finalNewline: true });
  });
  it('re-applies conventions', () => {
    const f = { eol: '\r\n' as const, bom: true, indent: 2, finalNewline: false };
    expect(applyFormat('a: 1\nb: 2\n', f)).toBe('﻿a: 1\r\nb: 2');
  });
});

describe('parse diagnostics', () => {
  it('reports duplicate keys with a position', () => {
    const pc = parseConfig('mode: rule\nmode: global\n');
    const d = pc.diagnostics.find((x) => x.code === 'E-YAML');
    expect(d?.severity).toBe('error');
    expect(d?.line).toBe(2);
  });
  it('reports syntax errors', () => {
    const pc = parseConfig('proxies:\n  - name: a\n   type: ss\n');
    expect(pc.diagnostics.some((x) => x.severity === 'error')).toBe(true);
  });
  it('rejects a non-mapping root', () => {
    const pc = parseConfig('- a\n- b\n');
    expect(pc.diagnostics.map((x) => x.code)).toContain('E-ROOT');
  });
  it('keeps text verbatim even when it has errors', () => {
    const text = 'mode: rule\nmode: global\n';
    expect(exportConfig(parseConfig(text))).toBe(text);
  });
});

describe('overview projections', () => {
  it('maps top-level keys to modules and flags unknown keys as preserved', () => {
    const pc = parseConfig(readFixture('anchors-merge.yaml'));
    const entries = topLevelEntries(pc);
    expect(entries.find((e) => e.key === 'proxies')).toMatchObject({ module: 'outbounds', kind: 'seq', count: 2 });
    expect(entries.find((e) => e.key === 'x-health')).toMatchObject({ module: 'preserved' });
  });
  it('counts anchors, aliases and merge keys', () => {
    const s = astStats(parseConfig(readFixture('anchors-merge.yaml')));
    expect(s.anchors.sort()).toEqual(['health', 'trojan-base', 'us-nodes']);
    expect(s.aliasCount).toBe(5);
    expect(s.mergeKeyCount).toBe(4);
  });
  it('summarizes listeners, proxies, groups and rules', () => {
    const s = summarize(parseConfig(readFixture('listeners.yaml')));
    expect(s).toMatchObject({ listeners: 5, proxies: 2, groups: 1, rules: 5, subRules: 1 });
    expect(s?.globalPorts).toEqual([{ key: 'mixed-port', value: 7890 }]);
  });
});
