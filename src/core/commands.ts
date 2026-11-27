import { isScalar, isSeq, isMap, isPair, type Scalar, type Node as YamlNode } from 'yaml';
import { Patch, PatchError, resolveAlias, type Path } from './patch';
import { buildIR, type Entity, type EntityKind, type IR } from './ir';
import { LineCounter } from 'yaml';
import { parseRule, spliceRule, ruleSetRefs, BUILTINS, type Part } from './rules';
import { isMergeKey } from './document';
import { analyzeChains, chainGroup, chainNode, ChainError, migrateRelay, removeProvider, renameInManaged, resyncClones, unchainGroup } from './chains';

/**
 * The command layer: every UI action becomes one Command that turns the
 * current text into the next one through Patch primitives. Commands never
 * rebuild the YAML; they only splice the nodes they own.
 */
export type Command =
  | { op: 'set'; path: Path; value: unknown; label?: string }
  | { op: 'delete'; path: Path; label?: string }
  | { op: 'insert'; path: Path; index: number; value: unknown; label?: string }
  | { op: 'move'; path: Path; from: number; to: number; label?: string }
  | { op: 'rename'; kind: EntityKind; from: string; to: string; label?: string }
  | { op: 'addEntity'; kind: EntityKind; value: Record<string, unknown>; name?: string; label?: string }
  | { op: 'deleteEntity'; kind: EntityKind; name: string; label?: string }
  | { op: 'setRule'; path: Path; raw: string; label?: string }
  | { op: 'chainNode'; node: string; upstream: string | null; label?: string }
  | { op: 'chainGroup'; group: string; upstream: string | null; label?: string }
  | { op: 'migrateRelay'; group: string; label?: string }
  | { op: 'migrateGroupDialer'; group: string; label?: string }
  | { op: 'resync'; label?: string }
  | { op: 'batch'; commands: Command[]; label?: string };

export class CommandError extends Error {}

export function runCommand(text: string, cmd: Command): string {
  const p = new Patch(text);
  if (p.doc.errors.length) throw new CommandError('Fix the YAML errors in the source pane before using the editors.');
  exec(p, cmd);
  // Chain clones follow their source nodes (plan: re-synced on every export).
  try {
    resyncClones(p, reader(p));
  } catch (e) {
    if (!(e instanceof PatchError)) throw e;
  }
  return p.text;
}

/** Fresh IR and chain model for the patch's current text. */
export function reader(p: Patch) {
  return () => {
    const ir = irOf(p);
    return { ir, model: analyzeChains(ir, p.body, p.doc) };
  };
}

function exec(p: Patch, cmd: Command): void {
  try {
    switch (cmd.op) {
      case 'set':
        if (cmd.value === undefined || cmd.value === '' || (Array.isArray(cmd.value) && cmd.value.length === 0 && p.node(cmd.path) === null)) {
          if (cmd.value === undefined || cmd.value === '') p.delete(cmd.path);
          return;
        }
        p.set(cmd.path, cmd.value);
        return;
      case 'delete':
        p.delete(cmd.path);
        return;
      case 'insert':
        p.insert(cmd.path, cmd.index, cmd.value);
        return;
      case 'move':
        p.move(cmd.path, cmd.from, cmd.to);
        return;
      case 'setRule': {
        const parsed = parseRule(cmd.raw);
        if (!cmd.raw.trim()) throw new CommandError('A rule cannot be empty');
        void parsed;
        p.set(cmd.path, cmd.raw.trim());
        return;
      }
      case 'rename':
        rename(p, cmd.kind, cmd.from, cmd.to);
        return;
      case 'addEntity':
        addEntity(p, cmd.kind, cmd.value, cmd.name);
        return;
      case 'deleteEntity':
        deleteEntity(p, cmd.kind, cmd.name);
        return;
      case 'chainNode':
        chainNode(p, irOf(p), cmd.node, cmd.upstream);
        return;
      case 'chainGroup':
        chainGroup(p, reader(p), cmd.group, cmd.upstream);
        return;
      case 'migrateRelay':
        migrateRelay(p, irOf(p), cmd.group);
        return;
      case 'migrateGroupDialer': {
        const g = irOf(p).groups.find((x) => x.name === cmd.group);
        if (!g) throw new CommandError(`Group "${cmd.group}" not found`);
        const up = g.value['dialer-proxy'];
        p.delete([...g.path, 'dialer-proxy']);
        if (typeof up === 'string' && up) chainGroup(p, reader(p), cmd.group, up);
        return;
      }
      case 'resync':
        return;
      case 'batch':
        for (const c of cmd.commands) exec(p, c);
        return;
    }
  } catch (e) {
    if (e instanceof PatchError || e instanceof CommandError || e instanceof ChainError) throw new CommandError(e.message);
    throw e;
  }
}

function irOf(p: Patch): IR {
  return buildIR(p.doc, new LineCounter());
}

const LIST_KEY: Partial<Record<EntityKind, string>> = { proxy: 'proxies', group: 'proxy-groups', listener: 'listeners' };
const MAP_KEY: Partial<Record<EntityKind, string>> = { provider: 'proxy-providers', ruleProvider: 'rule-providers', subRule: 'sub-rules' };

function addEntity(p: Patch, kind: EntityKind, value: Record<string, unknown> | unknown[], name?: string) {
  const listKey = LIST_KEY[kind];
  if (listKey) {
    const seq = p.node([listKey]);
    if (seq === null) {
      appendTopKey(p, listKey, [value]);
      return;
    }
    p.insert([listKey], Number.MAX_SAFE_INTEGER, value);
    return;
  }
  const mapKey = MAP_KEY[kind]!;
  if (!name) throw new CommandError('A name is required');
  if (p.node([mapKey]) === null) {
    appendTopKey(p, mapKey, { [name]: value });
    return;
  }
  if (p.node([mapKey, name]) !== null) throw new CommandError(`"${name}" already exists`);
  p.set([mapKey, name], value);
}

/** Add a new top-level key at the end of the file. */
function appendTopKey(p: Patch, key: string, value: unknown) {
  p.set([key], value);
}

function deleteEntity(p: Patch, kind: EntityKind, name: string) {
  const ir = irOf(p);
  const e = findEntity(ir, kind, name);
  if (!e) throw new CommandError(`${name} not found`);
  if (kind === 'subRule') {
    p.delete(['sub-rules', name]);
    return;
  }
  if (kind === 'group') {
    // Generated chain providers belong to the group: remove them with it.
    unchainGroup(p, reader(p), name);
    const g = findEntity(irOf(p), 'group', name)!;
    p.delete(g.path);
    return;
  }
  if (kind === 'provider') {
    removeProvider(p, name);
    return;
  }
  p.delete(e.path);
}

export function findEntity(ir: IR, kind: EntityKind, name: string): Entity | undefined {
  const list =
    kind === 'proxy'
      ? ir.proxies
      : kind === 'group'
        ? ir.groups
        : kind === 'listener'
          ? ir.listeners
          : kind === 'provider'
            ? ir.providers
            : kind === 'ruleProvider'
              ? ir.ruleProviders
              : [];
  if (kind === 'subRule') {
    const s = ir.subRules.find((x) => x.name === name);
    return s ? { kind, name, index: 0, path: s.path, value: {}, isAlias: false, mergedKeys: [], shared: {} } : undefined;
  }
  return list.find((x) => x.name === name);
}

// ------------------------------------------------------------------ rename

/**
 * Rename an entity and every reference to it in one command (plan section 2,
 * "stable identity"): rule targets, group members, use, RULE-SET and
 * SUB-RULE names, listener proxy and rule, dialer-proxy, provider proxy,
 * default-selected, empty-fallback and DNS #fragments.
 */
function rename(p: Patch, kind: EntityKind, from: string, to: string) {
  if (from === to) return;
  if (!to.trim()) throw new CommandError('A name cannot be empty');
  const ir = irOf(p);
  if ((kind === 'proxy' || kind === 'group') && (BUILTINS.has(to) || ir.proxies.some((x) => x.name === to) || ir.groups.some((x) => x.name === to))) {
    throw new CommandError(`"${to}" is already a proxy, group or built-in name`);
  }
  if (kind === 'listener' && ir.listeners.some((x) => x.name === to)) throw new CommandError(`Listener "${to}" already exists`);
  const before = reader(p)().model; // managed names are matched before the rename
  if (kind === 'provider' && before.managed.has(from)) {
    throw new CommandError(`"${from}" is generated by the chain compiler; change the chain instead of renaming it`);
  }
  const sites = referenceSites(p, kind, from);
  const edits: { node: Scalar; value: string }[] = sites.map((s) => ({ node: s.node, value: s.rewrite(to) }));
  // The definition itself.
  if (kind === 'provider' || kind === 'ruleProvider' || kind === 'subRule') {
    const key = MAP_KEY[kind]!;
    const m = resolveAlias(p.doc, p.node([key]));
    if (!isMap(m)) throw new CommandError(`${key} not found`);
    if (m.items.some((x) => isPair(x) && isScalar(x.key) && String(x.key.value) === to)) throw new CommandError(`"${to}" already exists`);
    const pair = m.items.find((x) => isPair(x) && isScalar(x.key) && String(x.key.value) === from);
    if (!pair || !isScalar(pair.key)) throw new CommandError(`${from} not found`);
    edits.push({ node: pair.key, value: to });
  } else {
    const e = findEntity(ir, kind, from);
    if (!e) throw new CommandError(`${from} not found`);
    const nameNode = p.node([...e.path, 'name']);
    if (!isScalar(nameNode)) throw new CommandError(`Cannot rename ${from}: its name is not written on the item`);
    edits.push({ node: nameNode, value: to });
  }
  p.replaceScalars(edits);
  if (kind === 'proxy' || kind === 'group') renameInManaged(p, before, kind, from, to);
}

export interface RefSite {
  node: Scalar;
  where: string;
  rewrite: (to: string) => string;
}

/** Every scalar in the document that refers to the named entity. */
export function referenceSites(p: Patch, kind: EntityKind, name: string): RefSite[] {
  const out: RefSite[] = [];
  const whole = (node: unknown, where: string) => {
    if (isScalar(node) && String(node.value) === name) out.push({ node, where, rewrite: (to) => to });
  };
  const list = (node: unknown, where: string) => {
    const s = resolveAlias(p.doc, node);
    if (isSeq(s)) s.items.forEach((it) => whole(it, where));
  };
  const each = (key: string, fn: (item: YamlNode, i: number) => void) => {
    const s = resolveAlias(p.doc, p.node([key]));
    if (isSeq(s)) s.items.forEach((it, i) => fn(resolveAlias(p.doc, it) as YamlNode, i));
    else if (isMap(s)) s.items.forEach((pr, i) => isPair(pr) && !isMergeKey(pr.key) && fn(resolveAlias(p.doc, pr.value) as YamlNode, i));
  };
  const field = (m: unknown, key: string): unknown => {
    if (!isMap(m)) return undefined;
    // Own key first, then a key reached through <<: merge.
    const own = m.items.find((x) => isPair(x) && !isMergeKey(x.key) && isScalar(x.key) && x.key.value === key);
    if (own) return own.value;
    for (const mk of m.items.filter((x) => isPair(x) && isMergeKey(x.key))) {
      const src = resolveAlias(p.doc, mk.value);
      const v = field(src, key);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const seenScalars = new Set<Scalar>();
  const push = (s: RefSite) => {
    if (seenScalars.has(s.node)) return;
    seenScalars.add(s.node);
    out.push(s);
  };
  const isPolicy = kind === 'proxy' || kind === 'group';

  if (isPolicy) {
    each('proxy-groups', (g, i) => {
      list(field(g, 'proxies'), `proxy-groups[${i}].proxies`);
      whole(field(g, 'default-selected'), `proxy-groups[${i}].default-selected`);
      whole(field(g, 'empty-fallback'), `proxy-groups[${i}].empty-fallback`);
    });
    each('proxies', (x, i) => whole(field(x, 'dialer-proxy'), `proxies[${i}].dialer-proxy`));
    each('listeners', (x, i) => whole(field(x, 'proxy'), `listeners[${i}].proxy`));
    each('proxy-providers', (x, i) => {
      whole(field(x, 'proxy'), `proxy-providers[${i}].proxy`);
      whole(field(x, 'dialer-proxy'), `proxy-providers[${i}].dialer-proxy`);
      whole(field(field(x, 'override'), 'dialer-proxy'), `proxy-providers[${i}].override.dialer-proxy`);
    });
    each('rule-providers', (x, i) => whole(field(x, 'proxy'), `rule-providers[${i}].proxy`));
    // DNS #group fragments: https://dns.google/dns-query#Proxy
    const dns = resolveAlias(p.doc, p.node(['dns']));
    if (isMap(dns)) {
      const scan = (n: unknown, where: string) => {
        const v = resolveAlias(p.doc, n);
        if (isScalar(v) && typeof v.value === 'string') {
          const m = /#([^&#]+)((?:&[^#]*)?)$/.exec(v.value);
          if (m && m[1] === name) {
            const head = v.value.slice(0, m.index + 1);
            const tail = m[2] ?? '';
            push({ node: v, where, rewrite: (to) => head + to + tail });
          }
        } else if (isSeq(v)) v.items.forEach((it) => scan(it, where));
        else if (isMap(v)) v.items.forEach((pr) => isPair(pr) && scan(pr.value, where));
      };
      dns.items.forEach((pr) => isPair(pr) && isScalar(pr.key) && scan(pr.value, `dns.${pr.key.value}`));
    }
  }
  if (kind === 'provider') each('proxy-groups', (g, i) => list(field(g, 'use'), `proxy-groups[${i}].use`));
  if (kind === 'subRule') each('listeners', (x, i) => whole(field(x, 'rule'), `listeners[${i}].rule`));
  if (kind === 'listener') {
    // IN-NAME rules match listener names.
  }

  // Rules in rules[] and every sub-rule set.
  const scanRules = (seqNode: unknown, where: string) => {
    const s = resolveAlias(p.doc, seqNode);
    if (!isSeq(s)) return;
    s.items.forEach((it, i) => {
      const node = resolveAlias(p.doc, it);
      if (!isScalar(node) || typeof node.value !== 'string') return;
      const raw = node.value;
      const r = parseRule(raw);
      const parts: Part[] = [];
      if (isPolicy && r.type !== 'SUB-RULE' && r.target?.text === name) parts.push(r.target);
      if (kind === 'subRule' && r.type === 'SUB-RULE' && r.target?.text === name) parts.push(r.target);
      if (kind === 'ruleProvider') parts.push(...ruleSetRefs(r).filter((x) => x.text === name));
      if (kind === 'listener') {
        const walk = (x: ReturnType<typeof parseRule>) => {
          if (x.type === 'IN-NAME' && x.payload?.text === name) parts.push(x.payload);
          x.children.forEach(walk);
        };
        walk(r);
      }
      if (parts.length) push({ node, where: `${where}[${i}]`, rewrite: (to) => spliceRule(raw, parts.map((part) => ({ part, text: to }))) });
    });
  };
  scanRules(p.node(['rules']), 'rules');
  const sub = resolveAlias(p.doc, p.node(['sub-rules']));
  if (isMap(sub)) sub.items.forEach((pr) => isPair(pr) && isScalar(pr.key) && scanRules(pr.value, `sub-rules.${pr.key.value}`));
  // Deduplicate (aliases may reach the same scalar twice).
  const uniq = new Map<Scalar, RefSite>();
  for (const s of out) if (!uniq.has(s.node)) uniq.set(s.node, s);
  return [...uniq.values()];
}

/** How many places refer to an entity (shown before delete and rename). */
export function countReferences(text: string, kind: EntityKind, name: string): RefSite[] {
  try {
    return referenceSites(new Patch(text), kind, name);
  } catch {
    return [];
  }
}
