/**
 * mihomo rule strings: TYPE,payload,target[,flags] with logic rules
 * (AND/OR/NOT) and SUB-RULE carrying nested parentheses, so a plain comma
 * split breaks them (plan section 1). The parser keeps each part's offset so
 * renames can rewrite only the target or the RULE-SET / SUB-RULE name.
 */

export const RULE_TYPES = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'GEOIP',
  'SRC-GEOIP',
  'IP-ASN',
  'SRC-IP-ASN',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'IP-SUFFIX',
  'SRC-IP-SUFFIX',
  'DST-PORT',
  'SRC-PORT',
  'IN-PORT',
  'IN-TYPE',
  'IN-USER',
  'IN-NAME',
  'PROCESS-PATH',
  'PROCESS-PATH-REGEX',
  'PROCESS-PATH-WILDCARD',
  'PROCESS-NAME',
  'PROCESS-NAME-REGEX',
  'PROCESS-NAME-WILDCARD',
  'UID',
  'NETWORK',
  'DSCP',
  'RULE-SET',
  'AND',
  'OR',
  'NOT',
  'SUB-RULE',
  'MATCH',
] as const;

export type RuleType = (typeof RULE_TYPES)[number];

const LOGIC = new Set(['AND', 'OR', 'NOT']);
const FLAGS = new Set(['no-resolve', 'src']);
/** Types whose payload is an IP, so `no-resolve` matters. */
export const IP_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'IP-SUFFIX', 'IP-ASN', 'GEOIP', 'SRC-IP-CIDR', 'SRC-GEOIP', 'SRC-IP-SUFFIX', 'SRC-IP-ASN']);

export interface Part {
  text: string;
  start: number;
  end: number;
}

export interface ParsedRule {
  raw: string;
  type: string;
  /** Payload text (for logic rules, the parenthesised list as written). */
  payload: Part | null;
  /** Policy name, or the sub-rule name for SUB-RULE. */
  target: Part | null;
  flags: Part[];
  /** Conditions of AND/OR/NOT or the condition of SUB-RULE. */
  children: ParsedRule[];
  error: string | null;
}

/** Split at depth-0 commas, keeping offsets. */
export function splitTop(s: string, base = 0): { parts: Part[]; error: string | null } {
  const parts: Part[] = [];
  let depth = 0;
  let start = 0;
  let error: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth < 0) {
        error = 'unbalanced parentheses: extra )';
        depth = 0;
      }
    } else if (c === ',' && depth === 0) {
      parts.push(trimPart(s.slice(start, i), base + start));
      start = i + 1;
    }
  }
  parts.push(trimPart(s.slice(start), base + start));
  if (depth > 0) error = 'unbalanced parentheses: missing )';
  return { parts, error };
}

function trimPart(text: string, start: number): Part {
  const lead = text.length - text.trimStart().length;
  const t = text.trim();
  return { text: t, start: start + lead, end: start + lead + t.length };
}

/** Parse a rule from rules[] or sub-rules (target required). */
export function parseRule(raw: string): ParsedRule {
  return parseInner(raw, 0, true);
}

function parseInner(raw: string, base: number, withTarget: boolean): ParsedRule {
  const { parts, error } = splitTop(raw, base);
  const out: ParsedRule = { raw, type: '', payload: null, target: null, flags: [], children: [], error };
  const type = parts[0]?.text.toUpperCase() ?? '';
  out.type = type;
  if (!type) {
    out.error ??= 'empty rule';
    return out;
  }
  if (!(RULE_TYPES as readonly string[]).includes(type)) {
    out.error ??= `unknown rule type ${parts[0]!.text}`;
    return out;
  }
  if (type === 'MATCH') {
    if (withTarget) {
      out.target = parts[1] ?? null;
      if (!out.target || !out.target.text) out.error ??= 'MATCH needs a target';
      if (parts.length > 2) out.error ??= 'MATCH takes only a target';
    }
    return out;
  }
  out.payload = parts[1] ?? null;
  if (!out.payload || !out.payload.text) {
    out.error ??= `${type} needs a payload`;
    return out;
  }
  if (withTarget) {
    out.target = parts[2] ?? null;
    if (!out.target || !out.target.text) out.error ??= `${type} needs a target`;
    out.flags = parts.slice(3);
    for (const f of out.flags) {
      if (!FLAGS.has(f.text.toLowerCase())) out.error ??= `unknown flag ${f.text}`;
    }
  } else if (parts.length > 2 && !LOGIC.has(type)) {
    // Conditions inside logic rules may carry flags such as no-resolve.
    out.flags = parts.slice(2);
  }
  if (LOGIC.has(type) || type === 'SUB-RULE') {
    const p = out.payload;
    const inner = unwrap(p.text);
    if (inner === null) {
      out.error ??= `${type} payload must be in parentheses`;
      return out;
    }
    if (type === 'SUB-RULE') {
      const cond = unwrapCond(p.text);
      out.children = [parseInner(cond.text, p.start + cond.offset, false)];
    } else {
      // ((A,x),(B,y)) -> conditions A,x and B,y
      const list = splitTop(inner, p.start + 1);
      if (list.error) out.error ??= list.error;
      for (const c of list.parts) {
        const ci = unwrap(c.text);
        if (ci === null) {
          out.error ??= `each ${type} condition must be in parentheses`;
          continue;
        }
        out.children.push(parseInner(ci, c.start + 1, false));
      }
      if (type === 'NOT' && out.children.length !== 1) out.error ??= 'NOT takes exactly one condition';
      if (type !== 'NOT' && out.children.length === 0) out.error ??= `${type} needs conditions`;
    }
    for (const c of out.children) if (c.error) out.error ??= c.error;
  }
  return out;
}

/** "(x)" -> "x" when the outer parentheses enclose everything. */
function unwrap(s: string): string | null {
  if (!s.startsWith('(') || !s.endsWith(')')) return null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth === 0 && i !== s.length - 1) return null;
    }
  }
  return depth === 0 ? s.slice(1, -1) : null;
}

/** SUB-RULE condition: "(NETWORK,UDP)" or "(OR,((A,x),(B,y)))". */
function unwrapCond(s: string): { text: string; offset: number } {
  const inner = unwrap(s);
  return inner === null ? { text: s, offset: 0 } : { text: inner, offset: 1 };
}

/** Every RULE-SET name a rule references, including inside logic rules. */
export function ruleSetRefs(r: ParsedRule): Part[] {
  const out: Part[] = [];
  const walk = (x: ParsedRule) => {
    if (x.type === 'RULE-SET' && x.payload) out.push(x.payload);
    x.children.forEach(walk);
  };
  walk(r);
  return out;
}

/** Replace parts of a rule string by offset (parts must not overlap). */
export function spliceRule(raw: string, edits: { part: Part; text: string }[]): string {
  let out = raw;
  for (const e of [...edits].sort((a, b) => b.part.start - a.part.start)) {
    out = out.slice(0, e.part.start) + e.text + out.slice(e.part.end);
  }
  return out;
}

export function isBuiltinPolicy(name: string): boolean {
  return BUILTINS.has(name);
}

export const BUILTINS = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL']);
