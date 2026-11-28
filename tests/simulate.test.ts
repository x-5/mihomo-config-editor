import { describe, expect, it } from 'vitest';
import { Patch } from '../src/core/patch';
import { snapshot } from '../src/state/store';
import { simulate, type SimRequest, type SimResult } from '../src/core/simulate';
import { readFixture } from './fixtures';
import { MIHOMO } from './helpers';
import { Stubs, bootMihomo, connections, socksConnect } from './runtime';

/**
 * P3 gate: for 40 scripted requests the simulator's matched rule and chain
 * equal what mihomo reports in GET /connections, using local stub upstreams.
 */

const ALICE = { user: 'alice', pass: 'alice-pass' };
const BOB = { user: 'bob', pass: 'bob-pass' };
const M = 17891; // mixed-port (global, needs auth)
const OFFICE = 17892;
const PINNED = 17893;
const LAB = 17894;

interface Req {
  port: number;
  host: string;
  dport: number;
  auth?: { user: string; pass: string };
}

const REQS: Req[] = [
  { port: M, host: 'x.ads.example', dport: 443, auth: ALICE },
  { port: M, host: 'ads.example', dport: 443, auth: ALICE },
  { port: M, host: 'a.track.example', dport: 80, auth: ALICE },
  { port: M, host: 'one.example', dport: 80, auth: ALICE },
  { port: M, host: 'two.one.example', dport: 80, auth: ALICE },
  // DIRECT targets must accept: dport 0 means the local hold server.
  { port: M, host: '127.0.0.1', dport: 0, auth: ALICE },
  { port: OFFICE, host: '127.0.0.1', dport: 0, auth: BOB },
  { port: M, host: 'a.inline.example', dport: 443, auth: ALICE },
  { port: M, host: 'exact.example', dport: 443, auth: ALICE },
  { port: M, host: 'sub.exact.example', dport: 443, auth: ALICE },
  { port: M, host: 'tv.stream.example', dport: 443, auth: ALICE },
  { port: M, host: 'stream.example', dport: 443, auth: ALICE },
  { port: M, host: 'myusa.org', dport: 80, auth: ALICE },
  { port: M, host: 'a.wild.example', dport: 80, auth: ALICE },
  { port: M, host: 'a.b.wild.example', dport: 80, auth: ALICE },
  { port: M, host: 're42.example', dport: 80, auth: ALICE },
  { port: M, host: 're.example', dport: 80, auth: ALICE },
  { port: M, host: '203.0.113.9', dport: 443, auth: ALICE },
  { port: M, host: '198.51.100.1', dport: 443, auth: ALICE },
  { port: M, host: 'clip.video.example', dport: 443, auth: ALICE },
  { port: M, host: 'other.example', dport: 8443, auth: ALICE },
  { port: M, host: 'x.and.example', dport: 8080, auth: ALICE },
  { port: M, host: 'x.and.example', dport: 8081, auth: ALICE },
  { port: M, host: 'or1.example', dport: 80, auth: ALICE },
  { port: M, host: 'or2.example', dport: 80, auth: ALICE },
  { port: M, host: 'free.org', dport: 80, auth: ALICE },
  { port: M, host: 'plain.example', dport: 9050, auth: ALICE },
  { port: M, host: 'plain.example', dport: 80, auth: ALICE },
  { port: OFFICE, host: 'a.corp.example', dport: 443, auth: BOB },
  { port: LAB, host: '127.0.0.1', dport: 0 },
  { port: OFFICE, host: 'x.ads.example', dport: 443, auth: BOB },
  { port: PINNED, host: 'any.org', dport: 80, auth: ALICE },
  { port: PINNED, host: 'x.ads.example', dport: 80, auth: ALICE },
  { port: LAB, host: 'lab.org', dport: 80 },
  { port: LAB, host: 'x.ads.example', dport: 80 },
  { port: LAB, host: 'tv.stream.example', dport: 80 },
  { port: M, host: 'tv.stream.example', dport: 9050, auth: ALICE },
  { port: M, host: 'deep.a.wild.example', dport: 9050, auth: ALICE },
  { port: M, host: 'x.usa.example', dport: 443, auth: ALICE },
  { port: M, host: '203.0.113.200', dport: 9001, auth: ALICE },
];

/** mihomo's names for rule types in /connections. */
const MIHOMO_RULE: Record<string, string> = {
  DOMAIN: 'Domain',
  'DOMAIN-SUFFIX': 'DomainSuffix',
  'DOMAIN-KEYWORD': 'DomainKeyword',
  'DOMAIN-WILDCARD': 'DomainWildcard',
  'DOMAIN-REGEX': 'DomainRegex',
  'IP-CIDR': 'IPCIDR',
  'RULE-SET': 'RuleSet',
  'DST-PORT': 'DstPort',
  'IN-PORT': 'InPort',
  'IN-USER': 'InUser',
  'IN-NAME': 'InName',
  AND: 'AND',
  OR: 'OR',
  NOT: 'NOT',
  MATCH: 'Match',
};

function expectedChains(r: SimResult): string[] {
  return r.steps.filter((s) => s.kind !== 'hop').map((s) => s.name).reverse();
}

const inboundFor = (port: number) => (port === M ? 'in:mixed-port' : port === OFFICE ? 'in:l:office-in' : port === PINNED ? 'in:l:pinned-in' : 'in:l:lab-in');

describe('simulator', () => {
  const ir = snapshot(readFixture('sim-routing.yaml')).ir;
  it('has no unknowns on the offline fixture', () => {
    for (const q of REQS) {
      const r = simulate(ir, { inbound: inboundFor(q.port), host: q.host, port: q.dport, network: 'tcp', user: q.auth?.user });
      expect(r.unknowns, q.host).toEqual([]);
      expect(r.error).toBeUndefined();
    }
  });
  it('reports what a GEOIP rule depends on', () => {
    const text = 'mixed-port: 7890\nrules:\n  - GEOIP,CN,DIRECT\n  - MATCH,REJECT\n';
    const r = simulate(snapshot(text).ir, { inbound: 'in:mixed-port', host: 'example.com', port: 443, network: 'tcp' });
    expect(r.unknowns[0]?.reason).toMatch(/DNS lookup/);
    expect(r.exit).toBe('REJECT');
  });
  it('lists all candidates for url-test groups', () => {
    const text = 'mixed-port: 7890\nproxies:\n  - {name: a, type: socks5, server: 192.0.2.1, port: 1}\n  - {name: b, type: socks5, server: 192.0.2.2, port: 1}\nproxy-groups:\n  - {name: A, type: url-test, proxies: [a, b], url: "http://x/", interval: 300}\nrules:\n  - MATCH,A\n';
    const r = simulate(snapshot(text).ir, { inbound: 'in:mixed-port', host: 'x.org', port: 80, network: 'tcp' });
    expect(r.steps[0]).toMatchObject({ kind: 'group', name: 'A', candidates: ['a', 'b'] });
  });
  it('follows dialer-proxy hops to the exit', () => {
    const r = simulate(ir, { inbound: 'in:mixed-port', host: 'myusa.org', port: 80, network: 'tcp', user: 'alice' });
    expect(r.steps.map((s) => `${s.kind}:${s.name}`)).toEqual(['proxy:us', 'hop:hop']);
    expect(r.exit).toBe('hop');
  });
});

describe.skipIf(!MIHOMO)('P3 gate: simulator matches mihomo GET /connections', () => {
  it('40 scripted requests', async () => {
    expect(REQS.length).toBe(40);
    const stubs = new Stubs();
    const ports = await stubs.start(5);
    const p = new Patch(readFixture('sim-routing.yaml'));
    ['hop', 'jp', 'us', 'hk'].forEach((_, i) => p.set(['proxies', i, 'port'], ports[i]));
    p.set(['proxy-providers', 'inline-nodes', 'payload', 0, 'port'], ports[4]);
    const api = 19000 + Math.floor(Math.random() * 1000);
    p.set(['external-controller'], `127.0.0.1:${api}`);
    const ir = snapshot(p.text).ir;
    const m = await bootMihomo(p.text, api);
    const hold = await stubs.hold();
    const mismatches: string[] = [];
    let rejected = 0;
    try {
      for (const q of REQS) {
        const dport = q.dport || hold;
        const req: SimRequest = { inbound: inboundFor(q.port), host: q.host, port: dport, network: 'tcp', user: q.auth?.user ?? undefined };
        // The pinned and lab listeners take whatever auth the client offers.
        const sim = simulate(ir, req);
        const { sock, ok } = await socksConnect(q.port, q.host, dport, q.auth);
        const label = `${q.port} ${q.host}:${dport}`;
        let conn;
        // REJECT closes the connection at once, so it may never be listed.
        for (let i = 0; i < (sim.exit === 'REJECT' ? 4 : 20) && !conn; i++) {
          await new Promise((r) => setTimeout(r, 50));
          conn = (await connections(m.api)).find((c) => (c.metadata.host || c.metadata.destinationIP) === q.host && c.metadata.destinationPort === String(dport));
        }
        sock.destroy();
        if (!conn && sim.exit === 'REJECT') {
          rejected++;
          continue;
        }
        if (!conn) {
          mismatches.push(`${label}: no connection in mihomo (ok=${ok}), simulator says ${sim.exit}`);
          continue;
        }
        const wantRule = sim.via === 'listener-proxy' ? '' : (MIHOMO_RULE[sim.rule!.parsed.type] ?? sim.rule!.parsed.type);
        // mihomo prints logic payloads in its own syntax; compare the type for those.
        const logic = ['AND', 'OR', 'NOT'].includes(sim.rule?.parsed.type ?? '');
        const wantPayload = sim.via === 'listener-proxy' || logic ? '' : sim.rule!.parsed.type === 'MATCH' ? '' : sim.rule!.parsed.payload!.text;
        const got = `${conn.rule} ${logic ? '' : conn.rulePayload} [${conn.chains.join(' < ')}]`;
        const want = `${wantRule} ${wantPayload} [${expectedChains(sim).join(' < ')}]`;
        if (got !== want) mismatches.push(`${label}: mihomo ${got}, simulator ${want}`);
        // Wait for the closed connection to leave the table.
        await new Promise((r) => setTimeout(r, 30));
      }
    } finally {
      m.stop();
      await stubs.stop();
    }
    expect(mismatches).toEqual([]);
    // Most REJECTs are listed long enough to compare; a few may vanish first.
    expect(rejected).toBeLessThanOrEqual(8);
  }, 120_000);
});
