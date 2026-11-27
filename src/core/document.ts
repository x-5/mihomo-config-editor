import {
  Document,
  LineCounter,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  visit,
} from 'yaml';
import { applyFormat, detectFormat, stripBom, type TextFormat } from './format';
import { moduleForKey, type ModuleId } from './modules';

/**
 * Loading and lossless export of a mihomo config.
 *
 * The architecture rule (plan section 2): the YAML Document AST is the source
 * of truth, and the exact text the user loaded is kept alongside it. Until a
 * structured edit patches the AST (P1), export returns that text byte for
 * byte, so comments, anchors, quoting, key order, blank lines, CRLF and a BOM
 * all survive.
 */

export type Severity = 'error' | 'warning' | 'info';

export interface SourceDiagnostic {
  severity: Severity;
  /** Stable code from the validation matrix, e.g. E-YAML. */
  code: string;
  message: string;
  /** 1-based position in the original text, when known. */
  line?: number;
  col?: number;
}

export interface ParsedConfig {
  /** Exact text as loaded or typed, including BOM and line endings. */
  text: string;
  /** null only when the text could not be parsed at all. */
  doc: Document.Parsed | null;
  format: TextFormat;
  lineCounter: LineCounter;
  diagnostics: SourceDiagnostic[];
}

export const PARSE_OPTIONS = {
  keepSourceTokens: true,
  // mihomo configs commonly use `<<: *anchor`; resolve it for reading.
  merge: true,
  uniqueKeys: true,
  prettyErrors: true,
  // Allow large configs with many aliases (subscription templates).
  maxAliasCount: -1,
} as const;

export function parseConfig(text: string): ParsedConfig {
  const format = detectFormat(text);
  const lineCounter = new LineCounter();
  const diagnostics: SourceDiagnostic[] = [];
  let doc: Document.Parsed | null = null;
  // Byte offsets reported by the parser are relative to the BOM-less body;
  // line/col are unaffected by the BOM.
  try {
    doc = parseDocument(stripBom(text), { ...PARSE_OPTIONS, lineCounter });
  } catch (err) {
    diagnostics.push({
      severity: 'error',
      code: 'E-YAML',
      message: err instanceof Error ? err.message : String(err),
    });
    return { text, doc: null, format, lineCounter, diagnostics };
  }

  for (const e of doc.errors) {
    const pos = e.linePos?.[0];
    diagnostics.push({
      severity: 'error',
      code: 'E-YAML',
      message: firstLine(e.message),
      line: pos?.line,
      col: pos?.col,
    });
  }
  for (const w of doc.warnings) {
    const pos = w.linePos?.[0];
    diagnostics.push({
      severity: 'warning',
      code: 'W-YAML',
      message: firstLine(w.message),
      line: pos?.line,
      col: pos?.col,
    });
  }

  if (doc.errors.length === 0 && doc.contents !== null && !isMap(doc.contents)) {
    const pos = doc.contents.range ? lineCounter.linePos(doc.contents.range[0]) : undefined;
    diagnostics.push({
      severity: 'error',
      code: 'E-ROOT',
      message: 'A mihomo config must be a YAML mapping at the top level.',
      line: pos?.line,
      col: pos?.col,
    });
  }

  return { text, doc, format, lineCounter, diagnostics };
}

/** With `merge: true` the parser turns `<<` keys into a Scalar holding a symbol. */
export function isMergeKey(key: unknown): boolean {
  if (!isScalar(key)) return false;
  const v = key.value;
  return v === '<<' || (typeof v === 'symbol' && v.description === '<<') || key.source === '<<';
}

/** The YAML parser's messages include a code frame after the first line. */
function firstLine(message: string): string {
  const line = message.split('\n')[0] ?? message;
  // Position is reported separately; drop the parser's " at line N, column M:".
  return line.replace(/ at line \d+, column \d+:?$/, '').trim();
}

export function hasErrors(pc: ParsedConfig): boolean {
  return pc.diagnostics.some((d) => d.severity === 'error');
}

/**
 * Lossless export. In P0 the only editor is the source pane, which edits the
 * text directly, so the current text is always the export. The P1 patch layer
 * will splice re-printed node ranges into this text instead of re-printing
 * the whole document.
 */
export function exportConfig(pc: ParsedConfig): string {
  return pc.text;
}

/**
 * Full re-print through the AST. Not used for export; it is the fallback the
 * patch layer will use for structural inserts, and tests use it to prove the
 * AST keeps every comment and value.
 */
export function printDocument(doc: Document, format: TextFormat): string {
  const out = doc.toString({
    indent: format.indent,
    lineWidth: 0,
    minContentWidth: 0,
    flowCollectionPadding: false,
  });
  return applyFormat(out, format);
}

export interface TopLevelEntry {
  key: string;
  module: ModuleId;
  /** Item count for sequences and maps, null for scalars. */
  count: number | null;
  kind: 'map' | 'seq' | 'scalar' | 'alias' | 'null';
  line?: number;
}

export function topLevelEntries(pc: ParsedConfig): TopLevelEntry[] {
  const root = pc.doc?.contents;
  if (!isMap(root)) return [];
  const out: TopLevelEntry[] = [];
  for (const pair of root.items) {
    if (!isPair(pair)) continue;
    const key = isScalar(pair.key) ? String(pair.key.source ?? pair.key.value) : String(pair.key);
    if (isMergeKey(pair.key)) continue;
    const v = pair.value;
    let kind: TopLevelEntry['kind'] = 'null';
    let count: number | null = null;
    if (isAlias(v)) kind = 'alias';
    else if (isMap(v)) {
      kind = 'map';
      count = v.items.length;
    } else if (isSeq(v)) {
      kind = 'seq';
      count = v.items.length;
    } else if (isScalar(v)) kind = v.value === null ? 'null' : 'scalar';
    const range = isScalar(pair.key) ? pair.key.range : undefined;
    out.push({
      key,
      module: moduleForKey(key),
      count,
      kind,
      line: range ? pc.lineCounter.linePos(range[0]).line : undefined,
    });
  }
  return out;
}

export interface AstStats {
  anchors: string[];
  aliasCount: number;
  mergeKeyCount: number;
  commentCount: number;
}

/** Facts the overview shows so users can see what the lossless layer protects. */
export function astStats(pc: ParsedConfig): AstStats {
  const anchors: string[] = [];
  let aliasCount = 0;
  let mergeKeyCount = 0;
  let commentCount = 0;
  const doc = pc.doc;
  if (!doc) return { anchors, aliasCount, mergeKeyCount, commentCount };
  if (doc.commentBefore) commentCount++;
  if (doc.comment) commentCount++;
  visit(doc, {
    Node(_key, node) {
      if ('anchor' in node && typeof node.anchor === 'string' && node.anchor) anchors.push(node.anchor);
      if (isAlias(node)) aliasCount++;
      if (('commentBefore' in node && node.commentBefore) || ('comment' in node && node.comment)) commentCount++;
      return undefined;
    },
    Pair(_key, pair) {
      if (isMergeKey(pair.key)) mergeKeyCount++;
      return undefined;
    },
  });
  return { anchors, aliasCount, mergeKeyCount, commentCount };
}

/** Plain JS view of the document with aliases and merge keys resolved. */
export function toPlain(pc: ParsedConfig): Record<string, unknown> | null {
  if (!pc.doc || hasErrors(pc)) return null;
  const js = pc.doc.toJS({ maxAliasCount: -1 }) as unknown;
  return js && typeof js === 'object' && !Array.isArray(js) ? (js as Record<string, unknown>) : null;
}

export interface ConfigSummary {
  listeners: number;
  proxies: number;
  proxyProviders: number;
  groups: number;
  rules: number;
  subRules: number;
  ruleProviders: number;
  globalPorts: { key: string; value: unknown }[];
}

const GLOBAL_PORT_KEYS = ['mixed-port', 'port', 'socks-port', 'redir-port', 'tproxy-port'];

export function summarize(pc: ParsedConfig): ConfigSummary | null {
  const js = toPlain(pc);
  if (!js) return null;
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const keys = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).length : 0);
  return {
    listeners: len(js['listeners']),
    proxies: len(js['proxies']),
    proxyProviders: keys(js['proxy-providers']),
    groups: len(js['proxy-groups']),
    rules: len(js['rules']),
    subRules: keys(js['sub-rules']),
    ruleProviders: keys(js['rule-providers']),
    globalPorts: GLOBAL_PORT_KEYS.filter((k) => js[k] !== undefined).map((k) => ({ key: k, value: js[k] })),
  };
}
