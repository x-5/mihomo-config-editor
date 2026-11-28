// Generates fixtures/large-500-rules.yaml: 300 proxies, 500 rules, regional
// groups with filters. Deterministic, so the fixture is reproducible.
import { writeFileSync } from 'node:fs';

const regions = ['HK', 'JP', 'US', 'SG', 'TW'];
const lines = ['# Performance and folding fixture (scripts/gen-large.mjs): 300 proxies, 500 rules.', 'mixed-port: 7890', 'mode: rule', '', 'proxies:'];
for (let i = 0; i < 300; i++) {
  const r = regions[i % regions.length];
  lines.push(`  - {name: ${r}-${String(i).padStart(3, '0')}, type: socks5, server: 192.0.2.${(i % 250) + 1}, port: ${1000 + i}, udp: true}`);
}
lines.push('', 'proxy-groups:');
for (const r of regions) {
  lines.push(`  - name: ${r}-Auto`, '    type: url-test', '    include-all-proxies: true', `    filter: "(?i)${r}"`, '    url: https://cp.cloudflare.com/generate_204', '    interval: 300');
}
lines.push('  - name: All', '    type: select', '    proxies:');
for (let i = 0; i < 300; i++) lines.push(`      - ${regions[i % regions.length]}-${String(i).padStart(3, '0')}`);
lines.push('  - name: Proxy', '    type: select', `    proxies: [${regions.map((r) => `${r}-Auto`).join(', ')}, All, DIRECT]`);
lines.push('  - name: Streaming', '    type: select', '    proxies: [US-Auto, JP-Auto, Proxy]');
lines.push('', 'rules:');
const targets = ['Proxy', 'DIRECT', 'Streaming', 'HK-Auto', 'JP-Auto', 'REJECT', 'US-Auto'];
const types = ['DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN'];
let t = 0;
for (let i = 0; i < 499; i++) {
  // Runs of 1-12 rules share a target, like real rule lists.
  if (i % 9 === 0 || i % 13 === 0) t = (t + 1) % targets.length;
  const type = types[i % types.length];
  lines.push(`  - ${type},site${i}.example,${targets[t]}`);
}
lines.push('  - MATCH,Proxy', '');
writeFileSync(new URL('../fixtures/large-500-rules.yaml', import.meta.url), lines.join('\n'));
