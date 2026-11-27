import { describe, expect, it } from 'vitest';
import { runCommand } from '../src/core/commands';
import { parseRule } from '../src/core/rules';
import { readFixture } from './fixtures';
import { changedLines, plain } from './helpers';

describe('patch layer keeps everything it does not own', () => {
  it('edits through an alias write a local copy and leave the anchor alone', () => {
    const text = readFixture('anchors-merge.yaml');
    const next = runCommand(text, { op: 'set', path: ['proxy-groups', 1, 'proxies'], value: ['us-2', 'us-1'] });
    const js = plain(next);
    const groups = js['proxy-groups'] as { proxies: string[] }[];
    expect(groups[0]!.proxies).toEqual(['us-1', 'us-2']); // owner of &us-nodes unchanged
    expect(groups[1]!.proxies).toEqual(['us-2', 'us-1']);
    expect(next).toContain('proxies: &us-nodes');
    expect(changedLines(text, next)).toBe(2);
  });

  it('a merged (<<:) field becomes a local override', () => {
    const text = readFixture('anchors-merge.yaml');
    const next = runCommand(text, { op: 'set', path: ['proxies', 0, 'udp'], value: false });
    const js = plain(next);
    expect((js['proxies'] as Record<string, unknown>[])[0]!['udp']).toBe(false);
    expect((js['proxies'] as Record<string, unknown>[])[1]!['udp']).toBe(true);
    expect(next).toContain('x-trojan: &trojan-base\n  type: trojan\n  port: 443\n  udp: true');
  });

  it('flow-style items stay flow and keep their quoting', () => {
    const text = 'proxies:\n  - {name: "a", type: socks5, server: 192.0.2.1, port: 1080} # keep me\nrules:\n  - MATCH,a\n';
    let next = runCommand(text, { op: 'set', path: ['proxies', 0, 'port'], value: 1081 });
    next = runCommand(next, { op: 'set', path: ['proxies', 0, 'udp'], value: true });
    next = runCommand(next, { op: 'rename', kind: 'proxy', from: 'a', to: 'b, c' });
    expect(next).toBe('proxies:\n  - {name: "b, c", type: socks5, server: 192.0.2.1, port: 1081, udp: true} # keep me\nrules:\n  - "MATCH,b, c"\n'.replace('"MATCH,b, c"', 'MATCH,b, c'));
  });

  it('rename keeps comments and CJK names byte-identical elsewhere', () => {
    const text = readFixture('comments-cjk.yaml');
    const js = plain(text);
    const name = (js['proxies'] as { name: string }[])[0]!.name;
    const next = runCommand(text, { op: 'rename', kind: 'proxy', from: name, to: `${name}-新` });
    const before = text.split('\n');
    const after = next.split('\n');
    expect(after.length).toBe(before.length);
    const diff = before.filter((l, i) => l !== after[i]);
    expect(diff.every((l) => l.includes(name))).toBe(true);
  });

  it('moving a rule carries its comment', () => {
    const text = 'rules:\n  # local first\n  - DOMAIN,a.com,DIRECT\n  - DOMAIN,b.com,DIRECT\n  - MATCH,DIRECT\n';
    expect(runCommand(text, { op: 'move', path: ['rules'], from: 0, to: 1 })).toBe('rules:\n  - DOMAIN,b.com,DIRECT\n  # local first\n  - DOMAIN,a.com,DIRECT\n  - MATCH,DIRECT\n');
  });

  it('rename rewrites only the target part of logic rules', () => {
    const text = 'proxies:\n  - {name: P, type: socks5, server: 192.0.2.1, port: 1}\nrules:\n  - AND,((DOMAIN,P),(NETWORK,UDP)),P\n  - MATCH,P\n';
    const next = runCommand(text, { op: 'rename', kind: 'proxy', from: 'P', to: 'Q' });
    expect(next).toContain('  - AND,((DOMAIN,P),(NETWORK,UDP)),Q\n  - MATCH,Q\n');
  });

  it('rename reaches DNS #group fragments, dialer-proxy and listener proxy', () => {
    const text = [
      'proxies:',
      '  - {name: hop, type: socks5, server: 192.0.2.1, port: 1}',
      '  - {name: exit, type: socks5, server: 192.0.2.2, port: 1, dialer-proxy: hop}',
      'listeners:',
      '  - {name: in, type: socks, port: 7891, proxy: hop}',
      'dns:',
      '  nameserver:',
      '    - https://dns.google/dns-query#hop',
      '    - https://1.1.1.1/dns-query#hop&h3=true',
      'rules:',
      '  - MATCH,exit',
      '',
    ].join('\n');
    const next = runCommand(text, { op: 'rename', kind: 'proxy', from: 'hop', to: 'relay' });
    expect(next.match(/relay/g)?.length).toBe(5);
    expect(next).not.toMatch(/\bhop\b/);
    expect(next).toContain('#relay&h3=true');
  });
});

describe('rule parser', () => {
  it.each([
    ['DOMAIN-SUFFIX,google.com,Proxy', 'DOMAIN-SUFFIX', 'Proxy', null],
    ['IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'IP-CIDR', 'DIRECT', null],
    ['AND,((NETWORK,UDP),(DST-PORT,443)),REJECT', 'AND', 'REJECT', null],
    ['SUB-RULE,(OR,((NETWORK,TCP),(NETWORK,UDP))),sub1', 'SUB-RULE', 'sub1', null],
    ['NOT,((DOMAIN,a.com)),DIRECT', 'NOT', 'DIRECT', null],
    ['MATCH,Proxy', 'MATCH', 'Proxy', null],
    ['AND,((NETWORK,UDP),(DST-PORT,443),REJECT', 'AND', null, 'unbalanced parentheses: missing )'],
    ['FOO,bar,DIRECT', 'FOO', null, 'unknown rule type FOO'],
    ['DOMAIN,a.com', 'DOMAIN', null, 'DOMAIN needs a target'],
    ['IP-CIDR,1.1.1.1/32,DIRECT,no-resolv', 'IP-CIDR', 'DIRECT', 'unknown flag no-resolv'],
  ])('%s', (raw, type, target, error) => {
    const r = parseRule(raw);
    expect(r.type).toBe(type);
    if (target) expect(r.target?.text).toBe(target);
    expect(r.error).toBe(error);
  });
});
