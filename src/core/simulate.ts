import { asList, type Entity, type IR, type RuleEntry } from './ir';
import { BUILTINS, parseRule, type ParsedRule } from './rules';
import { portsOf } from './validate';

/**
 * Flow simulator (plan section 4). It follows mihomo's order: a listener's
 * `proxy:` wins, then its `rule:` sub-rule set, then the global rules in
 * order, reading IN-NAME / IN-USER / IN-TYPE / IN-PORT from the inbound.
 * Groups resolve to default-selected or the first member for select, and
 * to all candidates for url-test, fallback and load-balance. Then the path
 * follows dialer-proxy hops to the exit.
 *
 * Rules that need data the editor does not have offline (GEOIP, GEOSITE,
 * remote rule sets, DNS for IP rules, process lookups) evaluate to
 * "unknown": the trace lists them as what the answer depends on.
 */

export interface Inbound {
  /** Topology id, e.g. `in:mixed-port` or `in:l:socks-in`. */
  id: string;
  /** Name mihomo reports for IN-NAME and in /connections. */
  name: string;
  /** IN-TYPE value. */
  type: string;
  port: number | null;
  listener?: Entity;
}

/** The inbounds of a config, as mihomo names them. */
export function inboundsOf(ir: IR): Inbound[] {
  const out: Inbound[] = [];
  const g = ir.global;
  const glob: [string, string, string][] = [
    ['mixed-port', 'DEFAULT-MIXED', 'SOCKS5'],
    ['socks-port', 'DEFAULT-SOCKS', 'SOCKS5'],
    ['port', 'DEFAULT-HTTP', 'HTTP'],
    ['redir-port', 'DEFAULT-REDIR', 'REDIR'],
    ['tproxy-port', 'DEFAULT-TPROXY', 'TPROXY'],
  ];
  for (const [key, name, type] of glob) {
    const v = g[key];
    if (typeof v === 'number' && v > 0) out.push({ id: `in:${key}`, name, type, port: v });
  }
  for (const l of ir.listeners) {
    const ports = portsOf(l.value['port']);
    out.push({ id: `in:l:${l.name}`, name: l.name, type: listenerInType(String(l.value['type'] ?? '')), port: ports?.[0] ?? null, listener: l });
  }
  return out;
}

const IN_TYPES: Record<string, string> = {
  socks: 'SOCKS5',
  mixed: 'SOCKS5',
  http: 'HTTP',
  redir: 'REDIR',
  tproxy: 'TPROXY',
  shadowsocks: 'SHADOWSOCKS',
  vmess: 'VMESS',
  vless: 'VLESS',
  trojan: 'TROJAN',
  tuic: 'TUIC',
  hysteria2: 'HYSTERIA2',
  tunnel: 'TUNNEL',
  tun: 'TUN',
};

function listenerInType(t: string): string {
  return IN_TYPES[t] ?? t.toUpperCase();
}

export interface SimRequest {
  inbound: string;
  /** Domain or IP. */
  host: string;
  port: number;
  network: 'tcp' | 'udp';
  user?: string;
  process?: string;
  srcIp?: string;
}

export type Tri = 'yes' | 'no' | 'unknown';

export interface SimStep {
  kind: 'group' | 'proxy' | 'hop' | 'builtin' | 'provider';
  name: string;
  /** For url-test, fallback, load-balance: every member that may be chosen. */
  candidates?: string[];
  /** Why this member was picked. */
  note?: string;
}

export interface SimResult {
  inbound: Inbound | null;
  /** How the route was decided. */
  via: 'listener-proxy' | 'rule' | 'none';
  /** The matched rule (in rules[] or a sub-rule set). */
  rule: RuleEntry | null;
  /** Sub-rule set chosen by the listener or a SUB-RULE rule. */
  ruleSet: string | null;
  /** Rules before the match whose outcome needs data the editor lacks. */
  unknowns: { rule: RuleEntry; reason: string }[];
  policy: string | null;
  steps: SimStep[];
  /** The node that finally dials out (or DIRECT / REJECT). */
  exit: string | null;
  /** Topology ids on the path, for highlighting. */
  pathIds: string[];
  error?: string;
}

export function simulate(ir: IR, req: SimRequest): SimResult {
  const inbounds = inboundsOf(ir);
  const inbound = inbounds.find((i) => i.id === req.inbound || i.name === req.inbound) ?? null;
  const res: SimResult = { inbound, via: 'none', rule: null, ruleSet: null, unknowns: [], policy: null, steps: [], exit: null, pathIds: [] };
  if (!inbound) {
    res.error = `Unknown inbound ${req.inbound}`;
    return res;
  }
  res.pathIds.push(inbound.id);
  const ctx: Ctx = { ir, req, inbound, ip: parseIp(req.host) };
  const l = inbound.listener;
  const lp = l?.value['proxy'];
  if (typeof lp === 'string' && lp) {
    res.via = 'listener-proxy';
    res.policy = lp;
  } else {
    const subName = typeof l?.value['rule'] === 'string' ? (l.value['rule'] as string) : null;
    const sub = subName ? ir.subRules.find((s) => s.name === subName) : undefined;
    const rules = sub ? sub.rules : ir.rules;
    if (sub) res.ruleSet = sub.name;
    const hit = evalRules(ctx, rules, res, 0);
    if (hit) {
      res.via = 'rule';
      res.rule = hit.rule;
      res.policy = hit.target;
      if (hit.set) res.ruleSet = hit.set;
    } else {
      // mihomo sends unmatched traffic DIRECT.
      res.policy = 'DIRECT';
    }
  }
  if (res.policy) resolvePolicy(ctx, res.policy, res, new Set());
  res.exit = res.steps.length ? res.steps[res.steps.length - 1]!.name : null;
  return res;
}

interface Ctx {
  ir: IR;
  req: SimRequest;
  inbound: Inbound;
  ip: number[] | null;
}

function evalRules(ctx: Ctx, rules: RuleEntry[], res: SimResult, depth: number): { rule: RuleEntry; target: string; set: string | null } | null {
  for (const r of rules) {
    const p = r.parsed;
    if (p.error) continue;
    if (p.type === 'SUB-RULE') {
      const cond = p.children[0] ? matchRule(ctx, p.children[0], []) : 'no';
      if (cond === 'unknown') res.unknowns.push({ rule: r, reason: 'SUB-RULE condition needs data the editor does not have' });
      if (cond !== 'yes' || depth > 8) continue;
      const set = ctx.ir.subRules.find((s) => s.name === p.target?.text);
      if (!set) continue;
      const hit = evalRules(ctx, set.rules, res, depth + 1);
      if (hit) return { ...hit, set: hit.set ?? set.name };
      continue;
    }
    const reasons: string[] = [];
    const m = matchRule(ctx, p, reasons, r);
    if (m === 'yes') return { rule: r, target: p.target?.text ?? 'DIRECT', set: r.set };
    if (m === 'unknown') res.unknowns.push({ rule: r, reason: reasons[0] ?? 'needs data the editor does not have' });
  }
  return null;
}

function flag(p: ParsedRule, f: string): boolean {
  return p.flags.some((x) => x.text.toLowerCase() === f);
}

/** Three-valued rule match. */
export function matchRule(ctx: Ctx, p: ParsedRule, reasons: string[], entry?: RuleEntry): Tri {
  const host = ctx.req.host.toLowerCase();
  const isIp = ctx.ip !== null;
  const payload = p.payload?.text ?? '';
  const pl = payload.toLowerCase();
  const unknown = (why: string): Tri => {
    reasons.push(why);
    return 'unknown';
  };
  void entry;
  switch (p.type) {
    case 'MATCH':
      return 'yes';
    case 'DOMAIN':
      return !isIp && host === pl ? 'yes' : 'no';
    case 'DOMAIN-SUFFIX':
      return !isIp && (host === pl || host.endsWith(`.${pl.replace(/^\./, '')}`)) ? 'yes' : 'no';
    case 'DOMAIN-KEYWORD':
      return !isIp && host.includes(pl) ? 'yes' : 'no';
    case 'DOMAIN-WILDCARD':
      return !isIp && wildcard(pl, host) ? 'yes' : 'no';
    case 'DOMAIN-REGEX':
      try {
        return !isIp && new RegExp(payload).test(host) ? 'yes' : 'no';
      } catch {
        return 'no';
      }
    case 'GEOSITE':
      return isIp ? 'no' : unknown(`GEOSITE,${payload} needs the geosite database`);
    case 'GEOIP':
    case 'SRC-GEOIP': {
      const ip = p.type === 'GEOIP' ? ctx.ip : parseIp(ctx.req.srcIp ?? '127.0.0.1');
      if (p.type === 'GEOIP' && !ip) return flag(p, 'no-resolve') ? 'no' : unknown(`GEOIP,${payload} needs a DNS lookup of ${host}`);
      if (pl === 'lan' || pl === 'private') return ip && isPrivate(ip) ? 'yes' : 'no';
      if (ip && isPrivate(ip)) return 'no';
      return unknown(`GEOIP,${payload} needs the GeoIP database`);
    }
    case 'IP-ASN':
    case 'SRC-IP-ASN':
      return unknown(`${p.type},${payload} needs the ASN database`);
    case 'IP-CIDR':
    case 'IP-CIDR6': {
      if (!ctx.ip) return flag(p, 'no-resolve') ? 'no' : unknown(`${p.type},${payload} needs a DNS lookup of ${host}`);
      return inCidr(ctx.ip, payload) ? 'yes' : 'no';
    }
    case 'SRC-IP-CIDR': {
      const src = parseIp(ctx.req.srcIp ?? '127.0.0.1');
      return src && inCidr(src, payload) ? 'yes' : 'no';
    }
    case 'IP-SUFFIX':
    case 'SRC-IP-SUFFIX':
      return unknown(`${p.type} is not simulated`);
    case 'DST-PORT':
      return portMatch(payload, ctx.req.port) ? 'yes' : 'no';
    case 'SRC-PORT':
      return unknown('SRC-PORT depends on the client port');
    case 'IN-PORT':
      return ctx.inbound.port !== null && portMatch(payload, ctx.inbound.port) ? 'yes' : 'no';
    case 'IN-TYPE':
      return payload.split('/').some((t) => t.toUpperCase() === ctx.inbound.type) ? 'yes' : 'no';
    case 'IN-USER':
      return ctx.req.user !== undefined && payload.split('/').includes(ctx.req.user) ? 'yes' : 'no';
    case 'IN-NAME':
      return payload.split('/').includes(ctx.inbound.name) ? 'yes' : 'no';
    case 'NETWORK':
      return pl === ctx.req.network ? 'yes' : 'no';
    case 'PROCESS-NAME':
    case 'PROCESS-NAME-REGEX':
    case 'PROCESS-NAME-WILDCARD':
    case 'PROCESS-PATH':
    case 'PROCESS-PATH-REGEX':
    case 'PROCESS-PATH-WILDCARD': {
      if (ctx.ir.global['find-process-mode'] === 'off') return 'no';
      const proc = ctx.req.process;
      if (!proc) return unknown(`${p.type} needs the process name`);
      if (p.type.endsWith('REGEX')) {
        try {
          return new RegExp(payload).test(proc) ? 'yes' : 'no';
        } catch {
          return 'no';
        }
      }
      if (p.type.endsWith('WILDCARD')) return wildcard(payload, proc) ? 'yes' : 'no';
      return proc === payload || proc.endsWith(`/${payload}`) ? 'yes' : 'no';
    }
    case 'UID':
    case 'DSCP':
      return unknown(`${p.type} is not simulated`);
    case 'RULE-SET':
      return matchRuleSet(ctx, payload, p, reasons);
    case 'AND': {
      let u = false;
      for (const c of p.children) {
        const m = matchRule(ctx, c, reasons);
        if (m === 'no') return 'no';
        if (m === 'unknown') u = true;
      }
      return u ? 'unknown' : 'yes';
    }
    case 'OR': {
      let u = false;
      for (const c of p.children) {
        const m = matchRule(ctx, c, reasons);
        if (m === 'yes') return 'yes';
        if (m === 'unknown') u = true;
      }
      return u ? 'unknown' : 'no';
    }
    case 'NOT': {
      const m = p.children[0] ? matchRule(ctx, p.children[0], reasons) : 'no';
      return m === 'yes' ? 'no' : m === 'no' ? 'yes' : 'unknown';
    }
    default:
      return unknown(`${p.type} is not simulated`);
  }
}

function matchRuleSet(ctx: Ctx, name: string, p: ParsedRule, reasons: string[]): Tri {
  const rp = ctx.ir.ruleProviders.find((x) => x.name === name);
  if (!rp) return 'no';
  if (rp.value['type'] !== 'inline') {
    reasons.push(`RULE-SET,${name} is a ${String(rp.value['type'] ?? '?')} provider; its contents are not loaded`);
    return 'unknown';
  }
  const payload = asList(rp.value['payload']);
  const behavior = String(rp.value['behavior'] ?? '');
  const host = ctx.req.host.toLowerCase();
  if (behavior === 'domain') {
    if (ctx.ip) return 'no';
    return payload.some((d) => domainEntry(d.toLowerCase(), host)) ? 'yes' : 'no';
  }
  if (behavior === 'ipcidr') {
    if (!ctx.ip) return flag(p, 'no-resolve') ? 'no' : (reasons.push(`RULE-SET,${name} (ipcidr) needs a DNS lookup of ${host}`), 'unknown');
    return payload.some((c) => inCidr(ctx.ip!, c)) ? 'yes' : 'no';
  }
  // classical: each line is a rule without a target.
  let u = false;
  for (const line of payload) {
    const r = parseRule(`${line},X`.replace(/,(no-resolve|src),X$/, ',X,$1'));
    const m = matchRule(ctx, r, reasons);
    if (m === 'yes') return 'yes';
    if (m === 'unknown') u = true;
  }
  return u ? 'unknown' : 'no';
}

/** Rule-provider domain entries: `+.a.com` (a.com and subdomains), `.a.com` (subdomains), `*.a.com` (one level), `a.com`. */
function domainEntry(e: string, host: string): boolean {
  if (e.startsWith('+.')) {
    const d = e.slice(2);
    return host === d || host.endsWith(`.${d}`);
  }
  if (e.startsWith('.')) return host.endsWith(e);
  if (e.includes('*')) return wildcard(e, host);
  return host === e;
}

/** mihomo wildcards: `*` matches any run of characters (dots included), `?` one character. */
function wildcard(pattern: string, s: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  return re.test(s);
}

function portMatch(spec: string, port: number): boolean {
  for (const part of spec.split('/')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (port >= a && port <= b) return true;
  }
  return false;
}

// ------------------------------------------------------------------ policy

function resolvePolicy(ctx: Ctx, name: string, res: SimResult, seen: Set<string>) {
  const ir = ctx.ir;
  if (seen.has(name)) {
    res.error = `Loop at ${name}`;
    return;
  }
  seen.add(name);
  if (BUILTINS.has(name)) {
    res.steps.push({ kind: 'builtin', name });
    res.pathIds.push(`b:${name}`);
    return;
  }
  const g = ir.groups.find((x) => x.name === name);
  if (g) {
    const members = groupCandidates(ir, g);
    const type = String(g.value['type'] ?? 'select');
    res.pathIds.push(`g:${g.name}`);
    if (members.length === 0) {
      res.steps.push({ kind: 'group', name, note: 'no members' });
      return;
    }
    let chosen = members[0]!;
    let note = 'first member';
    if (type === 'select') {
      const ds = g.value['default-selected'];
      if (typeof ds === 'string' && members.includes(ds)) {
        chosen = ds;
        note = 'default-selected';
      }
      res.steps.push({ kind: 'group', name, note });
    } else {
      res.steps.push({ kind: 'group', name, candidates: members, note: `${type} picks one at run time` });
      note = 'shown: first candidate';
    }
    resolvePolicy(ctx, chosen, res, seen);
    return;
  }
  const p = ir.proxies.find((x) => x.name === name);
  if (p) {
    res.steps.push({ kind: 'proxy', name });
    res.pathIds.push(`p:${name}`);
    followHops(ctx, typeof p.value['dialer-proxy'] === 'string' ? (p.value['dialer-proxy'] as string) : null, res, seen);
    return;
  }
  // A node from a provider.
  for (const pr of ir.providers) {
    for (const n of (pr.value['payload'] as Record<string, unknown>[] | undefined) ?? []) {
      if (n?.['name'] !== name) continue;
      res.steps.push({ kind: 'proxy', name, note: `from provider ${pr.name}` });
      res.pathIds.push(`pv:${pr.name}`);
      const o = (pr.value['override'] as Record<string, unknown> | undefined)?.['dialer-proxy'];
      const up = typeof o === 'string' ? o : typeof n['dialer-proxy'] === 'string' ? (n['dialer-proxy'] as string) : null;
      followHops(ctx, up, res, seen);
      return;
    }
  }
  res.steps.push({ kind: 'provider', name, note: 'from a remote provider; nodes are not loaded' });
}

function followHops(ctx: Ctx, up: string | null, res: SimResult, seen: Set<string>) {
  if (!up) return;
  const before = res.steps.length;
  resolvePolicy(ctx, up, res, seen);
  for (let i = before; i < res.steps.length; i++) if (res.steps[i]!.kind === 'proxy') res.steps[i]!.kind = 'hop';
}

/** Members a group can pick: proxies first, then provider nodes (mihomo's order), filtered. */
export function groupCandidates(ir: IR, g: Entity): string[] {
  const out = [...asList(g.value['proxies'])];
  const filtered = (names: string[]) => {
    const f = String(g.value['filter'] ?? '');
    const ex = String(g.value['exclude-filter'] ?? '');
    return names.filter((n) => (!f || f.split('`').some((r) => safeRe(r, n))) && !(ex && ex.split('`').some((r) => safeRe(r, n))));
  };
  const fromProviders: string[] = [];
  for (const u of asList(g.value['use'])) {
    const pr = ir.providers.find((x) => x.name === u);
    for (const n of (pr?.value['payload'] as Record<string, unknown>[] | undefined) ?? []) if (typeof n?.['name'] === 'string') fromProviders.push(n['name'] as string);
  }
  if (g.value['include-all'] === true || g.value['include-all-proxies'] === true) {
    for (const p of ir.proxies) if (!out.includes(p.name)) fromProviders.push(p.name);
  }
  return [...out, ...filtered(fromProviders)];
}

function safeRe(r: string, s: string): boolean {
  if (!r) return false;
  try {
    const ci = r.startsWith('(?i)');
    return new RegExp(ci ? r.slice(4) : r, ci ? 'i' : '').test(s);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------- IP

export function parseIp(s: string): number[] | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const b = v4.slice(1).map(Number);
    return b.every((x) => x <= 255) ? b : null;
  }
  if (s.includes(':')) {
    const t = s.replace(/^\[|\]$/g, '');
    const [head, tail] = t.split('::');
    const h = head ? head.split(':') : [];
    const tl = tail !== undefined ? (tail ? tail.split(':') : []) : [];
    if (tail === undefined && h.length !== 8) return null;
    const groups = [...h, ...new Array(8 - h.length - tl.length).fill('0'), ...tl];
    if (groups.length !== 8 || !groups.every((x) => /^[0-9a-f]{1,4}$/i.test(x))) return null;
    return groups.flatMap((x) => {
      const n = parseInt(x, 16);
      return [n >> 8, n & 255];
    });
  }
  return null;
}

export function inCidr(ip: number[], cidr: string): boolean {
  const [a, l] = cidr.split('/');
  const net = parseIp(a ?? '');
  if (!net || net.length !== ip.length) return false;
  const bits = l === undefined ? ip.length * 8 : Number(l);
  for (let i = 0; i < ip.length; i++) {
    const take = Math.max(0, Math.min(8, bits - i * 8));
    const mask = take === 0 ? 0 : (0xff << (8 - take)) & 0xff;
    if ((ip[i]! & mask) !== (net[i]! & mask)) return false;
  }
  return true;
}

function isPrivate(ip: number[]): boolean {
  if (ip.length === 4) {
    return ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10'].some((c) => inCidr(ip, c));
  }
  return ['fc00::/7', 'fe80::/10', '::1/128'].some((c) => inCidr(ip, c));
}
