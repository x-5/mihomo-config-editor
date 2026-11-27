import type { Document, LineCounter } from 'yaml';
import { isAlias, isMap, isPair, isScalar, isSeq } from 'yaml';
import type { Diagnostic } from './diagnostics';
import { asList, getIn, type Entity, type IR, type RuleEntry } from './ir';
import type { Path } from './patch';
import { isMergeKey } from './document';
import { BUILTINS, ruleSetRefs } from './rules';
import { GROUP_TYPES, LISTENER_TYPES, SS_CIPHERS, requiredProxyFields } from './schema';

/**
 * P1 validation: the Error rows of the plan's rule matrix that do not depend
 * on the chain compiler, plus the two Warnings the editors need to explain
 * silent mihomo fallbacks. Every diagnostic carries the entity and field it
 * belongs to, so a click opens the right drawer.
 */
export function validate(ir: IR): Diagnostic[] {
  const out: Diagnostic[] = [];
  const add = (d: Diagnostic) => out.push(d);

  const proxyNames = new Set(ir.proxies.map((p) => p.name));
  const groupNames = new Set(ir.groups.map((g) => g.name));
  const policy = (n: string) => proxyNames.has(n) || groupNames.has(n) || BUILTINS.has(n);
  const providers = new Set(ir.providers.map((p) => p.name));
  const ruleSets = new Set(ir.ruleProviders.map((p) => p.name));
  const subRules = new Set(ir.subRules.map((s) => s.name));

  // ---- E-NAME-DUP: proxies, groups and built-ins share one namespace.
  const seen = new Map<string, Entity>();
  for (const e of [...ir.proxies, ...ir.groups]) {
    if (BUILTINS.has(e.name)) {
      add(err('E-NAME-DUP', `"${e.name}" is a built-in policy name`, e, 'name'));
    } else if (seen.has(e.name)) {
      const first = seen.get(e.name)!;
      add(err('E-NAME-DUP', `"${e.name}" is already used by ${label(first)}`, e, 'name'));
    } else seen.set(e.name, e);
  }
  const lseen = new Set<string>();
  for (const l of ir.listeners) {
    if (lseen.has(l.name)) add(err('E-NAME-DUP', `Listener name "${l.name}" is used twice`, l, 'name'));
    lseen.add(l.name);
  }

  // ---- Proxies
  for (const p of ir.proxies) {
    if (p.isAlias) continue;
    if (p.value['name'] === undefined || p.value['name'] === '') add(err('E-REQ', 'Proxy has no name', p, 'name'));
    if (p.value['type'] === undefined) add(err('E-REQ', `Proxy "${p.name}" has no type`, p, 'type'));
    for (const k of requiredProxyFields(p.value)) {
      const v = getIn(p.value, k);
      if (v === undefined || v === null || v === '') add(err('E-REQ', `${p.value['type']} proxy "${p.name}" needs ${k}`, p, k));
    }
    checkPort(p, 'port', add);
    const type = String(p.value['type'] ?? '');
    if (type === 'ss') {
      const cipher = String(p.value['cipher'] ?? '');
      if (cipher && !(SS_CIPHERS as readonly string[]).includes(cipher)) add(err('E-FORMAT', `Unknown Shadowsocks cipher "${cipher}"`, p, 'cipher'));
      if (cipher.startsWith('2022-') && p.value['password'] !== undefined) {
        const need = cipher === '2022-blake3-aes-128-gcm' ? [16] : [32];
        for (const part of String(p.value['password']).split(':')) {
          const n = base64Len(part);
          if (n === null || !need.includes(n)) {
            add(err('E-FORMAT', `${cipher} needs a base64 key of ${need[0]} bytes${n === null ? '' : ` (this one is ${n})`}`, p, 'password'));
            break;
          }
        }
      }
    }
    if ((type === 'vmess' || type === 'vless' || type === 'tuic') && p.value['uuid'] !== undefined && !isUuid(String(p.value['uuid']))) {
      // mihomo also accepts any string and derives a UUID from it, like Xray.
      add(warn('W-UUID', `"${p.value['uuid']}" is not a UUID; mihomo will derive one from it`, p, 'uuid'));
    }
    const dp = p.value['dialer-proxy'];
    if (typeof dp === 'string' && dp && !policy(dp)) add(err('E-REF', `dialer-proxy "${dp}" does not exist`, p, 'dialer-proxy'));
  }

  // ---- Listeners
  for (const l of ir.listeners) {
    const type = String(l.value['type'] ?? '');
    if (!l.value['name']) add(err('E-REQ', 'Listener has no name', l, 'name'));
    if (!type) add(err('E-REQ', `Listener "${l.name}" has no type`, l, 'type'));
    else if (!(LISTENER_TYPES as readonly string[]).includes(type)) add(warn('W-TYPE', `Unknown listener type "${type}"`, l, 'type'));
    if (type && type !== 'tun' && l.value['port'] === undefined) add(err('E-REQ', `Listener "${l.name}" needs a port`, l, 'port'));
    if (l.value['port'] !== undefined && portsOf(l.value['port']) === null) {
      add(err('E-FORMAT', `Port "${l.value['port']}" is not a port or a list such as 200,204,401-429`, l, 'port'));
    }
    const px = l.value['proxy'];
    if (typeof px === 'string' && px && !policy(px)) add(err('E-REF', `Listener proxy "${px}" does not exist`, l, 'proxy'));
    const rl = l.value['rule'];
    if (typeof rl === 'string' && rl && !subRules.has(rl)) {
      add(warn('W-SUBRULE-FALLBACK', `Sub-rule "${rl}" does not exist, so mihomo silently uses the global rules`, l, 'rule'));
    }
  }

  // ---- Groups
  const members = new Map<string, string[]>();
  for (const g of ir.groups) {
    if (g.isAlias) continue;
    const type = String(g.value['type'] ?? '');
    if (!g.value['name']) add(err('E-REQ', 'Group has no name', g, 'name'));
    if (!type) add(err('E-REQ', `Group "${g.name}" has no type`, g, 'type'));
    else if (type === 'relay') add({
        ...err('E-RELAY', `Group "${g.name}" uses the removed type relay; mihomo needs dialer-proxy hops instead`, g, 'type'),
        quickFix: { label: 'Migrate to dialer-proxy', command: { op: 'migrateRelay', group: g.name, label: `Migrate relay ${g.name}` } },
      });
    else if (!(GROUP_TYPES as readonly string[]).includes(type)) add(err('E-FORMAT', `Unknown group type "${type}"`, g, 'type'));
    const ps = asList(g.value['proxies']);
    const use = asList(g.value['use']);
    members.set(g.name, ps);
    const includesAll = g.value['include-all'] === true || g.value['include-all-proxies'] === true || g.value['include-all-providers'] === true;
    if (ps.length === 0 && use.length === 0 && !includesAll) {
      add(err('E-GROUP-EMPTY', `Group "${g.name}" has no proxies, use or include-all`, g, 'proxies'));
    }
    ps.forEach((m, i) => {
      if (!policy(m)) add(err('E-REF', `Group "${g.name}" lists "${m}", which does not exist`, g, 'proxies', ['proxies', i]));
    });
    use.forEach((u, i) => {
      if (!providers.has(u)) add(err('E-REF', `Group "${g.name}" uses provider "${u}", which does not exist`, g, 'use', ['use', i]));
    });
    for (const k of ['filter', 'exclude-filter'] as const) {
      const v = g.value[k];
      if (typeof v === 'string' && v) {
        for (const re of v.split('`')) {
          const bad = badRegex(re);
          if (bad) add(err('E-FORMAT', `Invalid regex in ${k}: ${bad}`, g, k));
        }
      }
    }
    if (g.value['dialer-proxy'] !== undefined) {
      add({
        ...err('E-GROUP-DIALER', `dialer-proxy is not allowed on group "${g.name}"; set it on the proxies or providers`, g, 'dialer-proxy'),
        quickFix: {
          label: 'Move it to the members',
          command: { op: 'migrateGroupDialer', group: g.name, label: `Move dialer-proxy of ${g.name} to its members` },
        },
      });
    }
    if (type === 'load-balance' && g.value['hash-key'] !== undefined && (g.value['strategy'] ?? 'consistent-hashing') === 'round-robin') {
      add(err('E-LB-HASH', 'hash-key cannot be used with the round-robin strategy', g, 'hash-key'));
    }
    const ef = g.value['empty-fallback'];
    if (typeof ef === 'string' && ef) {
      if (groupNames.has(ef)) add(err('E-EMPTY-FALLBACK', `empty-fallback must name a proxy, not the group "${ef}"`, g, 'empty-fallback'));
      else if (!proxyNames.has(ef) && !BUILTINS.has(ef)) add(err('E-REF', `empty-fallback "${ef}" does not exist`, g, 'empty-fallback'));
    }
    const ds = g.value['default-selected'];
    if (typeof ds === 'string' && ds && !ps.includes(ds) && use.length === 0 && !includesAll) {
      add(warn('W-DEFAULT-SELECTED', `default-selected "${ds}" is not a member of "${g.name}"`, g, 'default-selected'));
    }
  }

  // ---- E-CYCLE in group nesting (Tarjan SCC).
  for (const scc of stronglyConnected(members)) {
    const g = ir.groups.find((x) => x.name === scc[0])!;
    add(err('E-CYCLE', `Groups refer to each other in a loop: ${[...scc, scc[0]].join(' → ')}`, g, 'proxies'));
  }

  // ---- Providers
  for (const p of ir.providers) {
    const type = String(p.value['type'] ?? '');
    if (!type) add(err('E-REQ', `Provider "${p.name}" has no type`, p, 'type'));
    if (type === 'http' && !p.value['url']) add(err('E-REQ', `Provider "${p.name}" needs a url`, p, 'url'));
    if (type === 'file' && !p.value['path']) add(err('E-REQ', `Provider "${p.name}" needs a path`, p, 'path'));
    const px = p.value['proxy'];
    if (typeof px === 'string' && px && !policy(px)) add(err('E-REF', `Provider proxy "${px}" does not exist`, p, 'proxy'));
  }
  for (const p of ir.ruleProviders) {
    const type = String(p.value['type'] ?? '');
    const behavior = String(p.value['behavior'] ?? '');
    if (!type) add(err('E-REQ', `Rule provider "${p.name}" has no type`, p, 'type'));
    if (!behavior) add(err('E-REQ', `Rule provider "${p.name}" has no behavior`, p, 'behavior'));
    else if (!['domain', 'ipcidr', 'classical'].includes(behavior)) add(err('E-FORMAT', `Unknown behavior "${behavior}"`, p, 'behavior'));
    if (type === 'http' && !p.value['url']) add(err('E-REQ', `Rule provider "${p.name}" needs a url`, p, 'url'));
    if (type === 'file' && !p.value['path']) add(err('E-REQ', `Rule provider "${p.name}" needs a path`, p, 'path'));
    if (p.value['format'] === 'mrs' && behavior === 'classical') {
      add(err('E-MRS-CLASSICAL', `format: mrs supports only domain and ipcidr, not classical`, p, 'format'));
    }
    const px = p.value['proxy'];
    if (typeof px === 'string' && px && !policy(px)) add(err('E-REF', `Rule provider proxy "${px}" does not exist`, p, 'proxy'));
  }

  // ---- Rules
  const checkRules = (rules: RuleEntry[]) => {
    for (const r of rules) {
      const ref = { kind: 'rule' as const, name: r.set ?? '', index: r.index, path: r.path };
      if (r.parsed.error) {
        out.push({ severity: 'error', code: 'E-RULE-SYNTAX', message: `${r.parsed.error}: ${r.raw}`, ref, path: r.path });
        continue;
      }
      const t = r.parsed.target?.text;
      if (t !== undefined) {
        if (r.parsed.type === 'SUB-RULE') {
          if (!subRules.has(t)) out.push({ severity: 'error', code: 'E-REF', message: `Sub-rule "${t}" does not exist: ${r.raw}`, ref, path: r.path });
        } else if (!policy(t)) {
          out.push({ severity: 'error', code: 'E-REF', message: `Target "${t}" does not exist: ${r.raw}`, ref, path: r.path });
        }
      }
      for (const rs of ruleSetRefs(r.parsed)) {
        if (!ruleSets.has(rs.text)) out.push({ severity: 'error', code: 'E-REF', message: `Rule set "${rs.text}" does not exist: ${r.raw}`, ref, path: r.path });
      }
      if (r.parsed.type === 'DOMAIN-REGEX' && r.parsed.payload) {
        const bad = badRegex(r.parsed.payload.text);
        if (bad) out.push({ severity: 'error', code: 'E-FORMAT', message: `Invalid regex: ${bad}`, ref, path: r.path });
      }
      if ((r.parsed.type === 'IP-CIDR' || r.parsed.type === 'IP-CIDR6' || r.parsed.type === 'SRC-IP-CIDR') && r.parsed.payload && !isCidr(r.parsed.payload.text)) {
        out.push({ severity: 'error', code: 'E-FORMAT', message: `"${r.parsed.payload.text}" is not a CIDR`, ref, path: r.path });
      }
    }
  };
  checkRules(ir.rules);
  for (const s of ir.subRules) checkRules(s.rules);

  // ---- E-PORT-CLASH
  checkPortClash(ir, add);

  return out;
}

// ------------------------------------------------------------------ helpers

function label(e: Entity): string {
  return `${e.kind === 'proxy' ? 'proxy' : e.kind === 'group' ? 'group' : e.kind} #${e.index + 1}`;
}

function err(code: string, message: string, e: Entity, field?: string, sub?: Path): Diagnostic {
  return { severity: 'error', code, message, ref: { kind: e.kind, name: e.name, index: e.index, path: e.path }, field, path: [...e.path, ...(sub ?? (field ? field.split('.') : []))] };
}

function warn(code: string, message: string, e: Entity, field?: string): Diagnostic {
  return { ...err(code, message, e, field), severity: 'warning' };
}

function checkPort(e: Entity, key: string, add: (d: Diagnostic) => void) {
  const v = e.value[key];
  if (v === undefined) return;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) add(err('E-FORMAT', `Port ${String(v)} is outside 1-65535`, e, key));
}

/** Expand a port value: 7890, "7890", "200,204,401-429". null when invalid. */
export function portsOf(v: unknown): number[] | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 65535 ? [v] : null;
  if (typeof v !== 'string') return null;
  const out: number[] = [];
  for (const part of v.split(/[,/]/)) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 65535 || b < a) return null;
    if (b - a > 4096) return null;
    for (let i = a; i <= b; i++) out.push(i);
  }
  return out;
}

function base64Len(s: string): number | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - pad;
}

function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

function isCidr(s: string): boolean {
  const [ip, len, ...rest] = s.split('/');
  if (rest.length || len === undefined || !/^\d+$/.test(len)) return false;
  const n = Number(len);
  if (ip!.includes(':')) return n <= 128 && /^[0-9a-f:.]+$/i.test(ip!);
  const oct = ip!.split('.');
  return n <= 32 && oct.length === 4 && oct.every((o) => /^\d+$/.test(o) && Number(o) <= 255);
}

/** Go RE2 syntax is close to JS for the common cases; (?i) prefixes are mapped. */
export function badRegex(re: string): string | null {
  let src = re;
  let flags = '';
  const m = /^\(\?([imsU]+)\)/.exec(src);
  if (m) {
    src = src.slice(m[0].length);
    flags = m[1]!.replace(/U/g, '').replace(/[^ims]/g, '');
  }
  try {
    new RegExp(src, flags);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message.replace(/^Invalid regular expression: /, '') : String(e);
  }
}

/** Tarjan SCC over group -> member edges; returns cycles (incl. self loops). */
export function stronglyConnected(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue;
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || (graph.get(v) ?? []).includes(v)) out.push(comp.reverse());
    }
  };
  for (const v of graph.keys()) if (!idx.has(v)) strong(v);
  return out;
}

interface Bind {
  port: number;
  /** Transport that owns the port: tcp and udp ports do not collide. */
  net: 'tcp' | 'udp';
  addr: string;
  what: string;
  e?: Entity;
  field: string;
  path: Path;
}

function checkPortClash(ir: IR, add: (d: Diagnostic) => void) {
  const g = ir.global;
  const binds: Bind[] = [];
  const allowLan = g['allow-lan'] === true;
  const bindAddr = String(g['bind-address'] ?? '*');
  const globalAddr = allowLan ? (bindAddr === '*' ? '0.0.0.0' : bindAddr) : '127.0.0.1';
  for (const k of ['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port']) {
    const v = g[k];
    if (typeof v === 'number' && v > 0) binds.push({ port: v, net: 'tcp', addr: k === 'redir-port' || k === 'tproxy-port' ? '0.0.0.0' : globalAddr, what: k, field: k, path: [k] });
  }
  for (const l of ir.listeners) {
    for (const p of portsOf(l.value['port']) ?? []) {
      binds.push({ port: p, net: listenerNet(l), addr: String(l.value['listen'] ?? '0.0.0.0'), what: `listener "${l.name}"`, e: l, field: 'port', path: [...l.path, 'port'] });
    }
  }
  for (const k of ['external-controller', 'external-controller-tls']) {
    const v = g[k];
    if (typeof v === 'string') {
      const hp = hostPort(v);
      if (hp) binds.push({ ...hp, net: 'tcp', what: k, field: k, path: [k] });
    }
  }
  const dns = g['dns'] as Record<string, unknown> | undefined;
  if (dns && dns['enable'] !== false && typeof dns['listen'] === 'string') {
    const hp = hostPort(dns['listen']);
    if (hp) binds.push({ ...hp, net: 'udp', what: 'dns.listen', field: 'listen', path: ['dns', 'listen'] });
  }
  const byPort = new Map<string, Bind[]>();
  for (const b of binds) {
    const k = `${b.net}:${b.port}`;
    byPort.set(k, [...(byPort.get(k) ?? []), b]);
  }
  for (const [, list] of byPort) {
    const port = list[0]!.port;
    for (let i = 1; i < list.length; i++) {
      for (let j = 0; j < i; j++) {
        if (overlap(list[i]!.addr, list[j]!.addr)) {
          const b = list[i]!;
          const msg = `Port ${port} is bound by both ${list[j]!.what} and ${b.what}`;
          if (b.e) add(err('E-PORT-CLASH', msg, b.e, b.field));
          else add({ severity: 'error', code: 'E-PORT-CLASH', message: msg, ref: { kind: 'global', name: b.what }, path: b.path, field: b.field });
          j = i;
        }
      }
    }
  }
}

const UDP_LISTENERS = new Set(['tuic', 'hysteria2', 'hysteria2-realm', 'shadowquic']);

function listenerNet(l: Entity): 'tcp' | 'udp' {
  const type = String(l.value['type'] ?? '');
  if (UDP_LISTENERS.has(type)) return 'udp';
  if (type === 'mieru' && String(l.value['transport'] ?? 'TCP').toUpperCase() === 'UDP') return 'udp';
  return 'tcp';
}

function hostPort(s: string): { addr: string; port: number } | null {
  const m = /^\[?([^\]]*?)\]?:(\d+)$/.exec(s.trim());
  if (!m) return null;
  return { addr: m[1] || '0.0.0.0', port: Number(m[2]) };
}

function overlap(a: string, b: string): boolean {
  const any = (x: string) => x === '0.0.0.0' || x === '::' || x === '*' || x === '';
  return any(a) || any(b) || a === b;
}

/** Line of the deepest existing node on path (falls back to parents). */
export function lineForPath(doc: Document.Parsed | null, lc: LineCounter, path: Path): number | undefined {
  if (!doc) return undefined;
  let cur: unknown = doc.contents;
  let line: number | undefined;
  for (const k of path) {
    for (let i = 0; i < 32 && isAlias(cur); i++) cur = (cur as { resolve: (d: Document) => unknown }).resolve(doc);
    let next: unknown;
    let keyNode: unknown;
    if (isMap(cur)) {
      const p = cur.items.find((x) => isPair(x) && !isMergeKey(x.key) && isScalar(x.key) && String(x.key.value) === String(k));
      next = p?.value;
      keyNode = p?.key;
    } else if (isSeq(cur) && typeof k === 'number') next = cur.items[k];
    if (next === undefined && keyNode === undefined) break;
    const r = ((next ?? keyNode) as { range?: [number, number, number] } | null)?.range ?? (keyNode as { range?: [number, number, number] } | undefined)?.range;
    if (r) line = lc.linePos(r[0]).line;
    if (keyNode && (keyNode as { range?: [number] }).range) line = lc.linePos((keyNode as { range: [number] }).range[0]).line;
    cur = next;
    if (cur === undefined || cur === null) break;
  }
  return line;
}
