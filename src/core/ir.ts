import { isAlias, isMap, isPair, isScalar, isSeq, type Document, type Node as YamlNode, type YAMLMap } from 'yaml';
import type { LineCounter } from 'yaml';
import { parseRule, type ParsedRule } from './rules';
import type { Path } from './patch';
import { isMergeKey } from './document';

/**
 * The typed IR (plan section 2): a read-only projection of the AST,
 * recomputed after every patch. Views read it; only the command layer writes,
 * and it writes to the AST text, never to the IR.
 */

export type EntityKind = 'proxy' | 'group' | 'provider' | 'ruleProvider' | 'subRule' | 'listener';

export interface Ref {
  kind: EntityKind | 'builtin' | 'rule' | 'global';
  name: string;
}

export interface Entity {
  kind: EntityKind;
  name: string;
  /** Position in its list (proxies, groups, listeners) or map. */
  index: number;
  path: Path;
  /** Plain value with aliases and merge keys resolved. */
  value: Record<string, unknown>;
  line?: number;
  /** The entity itself is an alias (`- *x`): fields cannot be edited here. */
  isAlias: boolean;
  /** Anchor on the entity, if others may share it. */
  anchor?: string;
  /** Keys inherited through `<<:` rather than written on the entity. */
  mergedKeys: string[];
  /**
   * Own keys whose value is shared: an alias (editing writes a local copy)
   * or a node carrying an anchor (editing changes every alias of it).
   */
  shared: Record<string, { alias?: string; anchor?: string }>;
}

export interface RuleEntry {
  index: number;
  /** Path of the rule scalar: ['rules', i] or ['sub-rules', name, i]. */
  path: Path;
  raw: string;
  parsed: ParsedRule;
  line?: number;
  /** null for rules[], the set name for sub-rules. */
  set: string | null;
}

export interface IR {
  proxies: Entity[];
  groups: Entity[];
  listeners: Entity[];
  providers: Entity[];
  ruleProviders: Entity[];
  subRules: { name: string; path: Path; line?: number; rules: RuleEntry[] }[];
  rules: RuleEntry[];
  global: Record<string, unknown>;
}

export function buildIR(doc: Document.Parsed | null, lc: LineCounter): IR {
  const ir: IR = { proxies: [], groups: [], listeners: [], providers: [], ruleProviders: [], subRules: [], rules: [], global: {} };
  if (!doc || !isMap(doc.contents)) return ir;
  const root = doc.contents;
  const js = (n: unknown): unknown => {
    if (n === null || n === undefined) return n;
    try {
      return (n as YamlNode).toJSON(undefined, { doc, keep: false, mapAsMap: false, maxAliasCount: -1, anchors: new Map(), resolvedAliases: new Set() } as never);
    } catch {
      return undefined;
    }
  };
  const plainRoot = (() => {
    try {
      return doc.toJS({ maxAliasCount: -1 }) as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  ir.global = plainRoot ?? {};
  const lineOf = (n: unknown) => {
    const r = (n as YamlNode | null)?.range;
    return r ? lc.linePos(r[0]).line : undefined;
  };
  const get = (key: string) => {
    const p = root.items.find((x) => isPair(x) && isScalar(x.key) && x.key.value === key);
    return p ? (p.value as YamlNode | null) : null;
  };
  const deref = (n: unknown): unknown => {
    let cur = n;
    for (let i = 0; i < 32 && isAlias(cur); i++) cur = cur.resolve(doc);
    return cur;
  };

  const entityFrom = (kind: EntityKind, node: unknown, index: number, path: Path, fallbackName: string, value: unknown): Entity => {
    const target = deref(node);
    const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const own = new Set<string>();
    const shared: Entity['shared'] = {};
    if (isMap(target)) {
      for (const p of (target as YAMLMap).items) {
        if (!isPair(p) || isMergeKey(p.key) || !isScalar(p.key)) continue;
        const k = String(p.key.value);
        own.add(k);
        if (isAlias(p.value)) shared[k] = { alias: p.value.source };
        else if ((p.value as { anchor?: string } | null)?.anchor) shared[k] = { anchor: (p.value as { anchor: string }).anchor };
      }
    }
    return {
      kind,
      name: kind === 'provider' || kind === 'ruleProvider' ? fallbackName : String(v['name'] ?? fallbackName),
      index,
      path,
      value: v,
      line: lineOf(node) ?? lineOf(target),
      isAlias: isAlias(node),
      anchor: (target as { anchor?: string } | null)?.anchor || undefined,
      mergedKeys: Object.keys(v).filter((k) => !own.has(k)),
      shared,
    };
  };

  const listOf = (key: string, kind: EntityKind, out: Entity[]) => {
    const seq = deref(get(key));
    if (!isSeq(seq)) return;
    const plain = plainRoot[key];
    seq.items.forEach((it, i) => {
      out.push(entityFrom(kind, it, i, [key, i], `#${i + 1}`, Array.isArray(plain) ? plain[i] : js(it)));
    });
  };
  listOf('proxies', 'proxy', ir.proxies);
  listOf('proxy-groups', 'group', ir.groups);
  listOf('listeners', 'listener', ir.listeners);

  const mapOf = (key: string, kind: EntityKind, out: Entity[]) => {
    const m = deref(get(key));
    if (!isMap(m)) return;
    const plain = (plainRoot[key] ?? {}) as Record<string, unknown>;
    m.items.forEach((p, i) => {
      if (!isPair(p) || !isScalar(p.key) || isMergeKey(p.key)) return;
      const name = String(p.key.value);
      const e = entityFrom(kind, p.value, i, [key, name], name, plain[name]);
      e.line = lineOf(p.key);
      out.push(e);
    });
  };
  mapOf('proxy-providers', 'provider', ir.providers);
  mapOf('rule-providers', 'ruleProvider', ir.ruleProviders);

  const rulesFrom = (seqNode: unknown, base: Path, set: string | null): RuleEntry[] => {
    const seq = deref(seqNode);
    if (!isSeq(seq)) return [];
    return seq.items.map((it, i) => {
      const t = deref(it);
      const raw = isScalar(t) ? String(t.value ?? '') : '';
      return { index: i, path: [...base, i], raw, parsed: parseRule(raw), line: lineOf(it), set };
    });
  };
  ir.rules = rulesFrom(get('rules'), ['rules'], null);
  const sub = deref(get('sub-rules'));
  if (isMap(sub)) {
    for (const p of sub.items) {
      if (!isPair(p) || !isScalar(p.key)) continue;
      const name = String(p.key.value);
      ir.subRules.push({ name, path: ['sub-rules', name], line: lineOf(p.key), rules: rulesFrom(p.value, ['sub-rules', name], name) });
    }
  }
  return ir;
}

/** Every proxy-or-group name in the shared policy namespace. */
export function policyNames(ir: IR): string[] {
  return [...ir.proxies.map((p) => p.name), ...ir.groups.map((g) => g.name)];
}

export function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  return [];
}

export function getIn(obj: Record<string, unknown>, dotted: string): unknown {
  let cur: unknown = obj;
  for (const k of dotted.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
