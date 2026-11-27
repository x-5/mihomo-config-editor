import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  Scalar,
  stringify,
  type Document,
  type Node as YamlNode,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';
import { PARSE_OPTIONS, isMergeKey } from './document';
import { detectFormat, stripBom, type TextFormat } from './format';

/**
 * The patch layer (plan section 2). Every structured edit is a small text
 * splice computed from the AST's source ranges: only the bytes of the edited
 * node (or the lines of an inserted, removed or moved item) change. Everything
 * else in the file, including comments, quoting, flow style, blank lines,
 * CRLF and a BOM, stays byte-identical.
 *
 * A Patch works on one snapshot; each primitive returns the new full text and
 * re-parses, so primitives compose without tracking shifted offsets.
 */

export type PathKey = string | number;
export type Path = PathKey[];

export class PatchError extends Error {}

interface Edit {
  start: number;
  end: number;
  text: string;
}

export class Patch {
  /** Text without BOM; parser offsets refer to it. */
  body: string;
  doc: Document.Parsed;
  readonly format: TextFormat;

  constructor(text: string) {
    this.format = detectFormat(text);
    this.body = stripBom(text);
    this.doc = parse(this.body);
  }

  /** Full text including BOM. */
  get text(): string {
    return (this.format.bom ? '﻿' : '') + this.body;
  }

  private apply(edits: Edit[]) {
    const sorted = [...edits].sort((a, b) => b.start - a.start);
    let out = this.body;
    let last = Infinity;
    for (const e of sorted) {
      if (e.end > last) throw new PatchError('overlapping edits');
      out = out.slice(0, e.start) + e.text + out.slice(e.end);
      last = e.start;
    }
    this.body = out;
    this.doc = parse(out);
    if (this.doc.errors.length) {
      throw new PatchError(`edit produced invalid YAML: ${this.doc.errors[0]!.message.split('\n')[0]}`);
    }
  }

  get eol(): string {
    return this.format.eol;
  }

  get indentUnit(): number {
    return this.format.indent || 2;
  }

  // ---------------------------------------------------------------- lookup

  root(): YAMLMap {
    const r = this.doc.contents;
    if (!isMap(r)) throw new PatchError('config root is not a mapping');
    return r;
  }

  /** The node at path, following own keys only (merge keys are not resolved). */
  node(path: Path): YamlNode | null {
    let cur: unknown = this.doc.contents;
    for (const k of path) {
      cur = resolveAlias(this.doc, cur);
      if (isMap(cur)) {
        const p = ownPair(cur, String(k));
        cur = p ? p.value : undefined;
      } else if (isSeq(cur) && typeof k === 'number') {
        cur = cur.items[k];
      } else return null;
      if (cur === undefined) return null;
    }
    return (cur as YamlNode) ?? null;
  }

  /** The map that holds the last key of path, resolving aliases on the way. */
  private container(path: Path): YamlNode | null {
    if (path.length === 0) return this.doc.contents as YamlNode;
    return this.node(path.slice(0, -1));
  }

  // ------------------------------------------------------------ primitives

  /**
   * Set a value at path. Scalars replace only the scalar's bytes, keeping
   * its quote style. Missing keys are appended to the owning map (creating
   * parent maps as needed), which also makes a merged (<<:) value a local
   * override instead of editing the shared anchor.
   */
  set(path: Path, value: unknown): void {
    if (path.length === 0) throw new PatchError('empty path');
    const parentPath = path.slice(0, -1);
    const key = path[path.length - 1]!;
    let parent = this.container(path);
    if (parent === null || parent === undefined) {
      // Create the missing parent map with this key inside it.
      const nested: Record<string, unknown> = {};
      nested[String(key)] = value;
      this.set(parentPath, nested);
      return;
    }
    if (isAlias(parent)) {
      throw new PatchError(`${fmtPath(parentPath)} is an alias of &${parent.source}; edit the anchor instead`);
    }
    if (isSeq(parent) && typeof key === 'number') {
      const item = parent.items[key];
      if (item === undefined) throw new PatchError(`no item ${key} at ${fmtPath(parentPath)}`);
      this.replaceNode(item as YamlNode, value, parent.flow === true);
      return;
    }
    if (!isMap(parent)) {
      if (isScalar(parent) && (parent.value === null || parent.value === undefined) && parentPath.length) {
        // `key:` with an empty value: replace it with a map.
        const nested: Record<string, unknown> = {};
        nested[String(key)] = value;
        this.set(parentPath, nested);
        return;
      }
      throw new PatchError(`${fmtPath(parentPath)} is not a mapping`);
    }
    const pair = ownPair(parent, String(key));
    if (pair) {
      if (pair.value === null || pair.value === undefined) {
        this.replaceEmptyValue(parent, pair, value);
        return;
      }
      if (deepEqualNode(this.doc, pair.value, value)) return;
      if (isSeq(pair.value) && !pair.value.flow && Array.isArray(value) && isScalarList(value) && isScalarSeq(pair.value)) {
        this.setScalarList(path, value as unknown[]);
        return;
      }
      this.replaceNode(pair.value as YamlNode, value, parent.flow === true, pair);
      return;
    }
    this.addPair(parent, String(key), value);
  }

  /** Remove a key from its map, or an item from its sequence. */
  delete(path: Path): void {
    const parent = this.container(path);
    const key = path[path.length - 1]!;
    if (isSeq(parent) && typeof key === 'number') {
      this.deleteItem(parent, key);
      return;
    }
    if (!isMap(parent)) return;
    const pair = ownPair(parent, String(key));
    if (!pair) return;
    if (parent.flow) {
      this.deleteFlowEntry(parent, parent.items.indexOf(pair));
      return;
    }
    const keyNode = pair.key as YamlNode;
    const start = keyNode.range![0];
    const end = this.valueEnd(pair);
    const ls = lineStart(this.body, start);
    const prefix = this.body.slice(ls, start);
    const idx = parent.items.indexOf(pair);
    if (prefix.trim() !== '') {
      // `- key: v` : the first key shares its line with the sequence dash.
      const next = parent.items[idx + 1];
      if (next && isPair(next) && (next.key as YamlNode).range) {
        this.apply([{ start, end: (next.key as YamlNode).range![0], text: '' }]);
      } else {
        this.apply([{ start, end, text: '{}' }]);
      }
      return;
    }
    // Comments above a deleted key stay: they may head a whole section.
    this.apply([{ start: ls, end: lineEndInclusive(this.body, end), text: '' }]);
  }

  /** Insert an item into a sequence at index (append when index >= length). */
  insert(seqPath: Path, index: number, value: unknown): void {
    let seq = this.node(seqPath);
    if (seq === null || seq === undefined || (isScalar(seq) && seq.value === null)) {
      this.set(seqPath, [value]);
      return;
    }
    seq = resolveAlias(this.doc, seq) as YamlNode;
    if (!isSeq(seq)) throw new PatchError(`${fmtPath(seqPath)} is not a list`);
    if (seq.flow) {
      this.insertFlowItem(seq, index, value);
      return;
    }
    const n = seq.items.length;
    if (n === 0) {
      this.replaceNode(seq, [value], false);
      return;
    }
    const ref = seq.items[Math.min(index, n - 1)] as YamlNode;
    const dashLine = lineStart(this.body, ref.range![0]);
    const indent = this.body.slice(dashLine, this.body.indexOf('-', dashLine));
    const flowItems = isMap(seq.items[0]) && (seq.items[0] as YAMLMap).flow === true;
    const lines = this.renderSeqItem(value, indent, flowItems);
    if (index >= n) {
      const last = seq.items[n - 1] as YamlNode;
      const at = lineEndInclusive(this.body, this.itemEnd(last));
      const needsEol = at === this.body.length && !this.body.endsWith('\n');
      this.apply([{ start: at, end: at, text: (needsEol ? this.eol : '') + lines + (needsEol ? '' : this.eol) }]);
    } else {
      const at = this.commentHead(dashLine, seq.range![0]);
      this.apply([{ start: at, end: at, text: lines + this.eol }]);
    }
  }

  /** Move a sequence item, carrying the comment lines directly above it. */
  move(seqPath: Path, from: number, to: number): void {
    if (from === to) return;
    const seq = resolveAlias(this.doc, this.node(seqPath));
    if (!isSeq(seq)) throw new PatchError(`${fmtPath(seqPath)} is not a list`);
    const n = seq.items.length;
    if (from < 0 || from >= n || to < 0 || to >= n) throw new PatchError('move out of range');
    if (seq.flow) {
      const vals = seq.items.map((it) => this.sourceOf(it as YamlNode));
      const [v] = vals.splice(from, 1);
      vals.splice(to, 0, v!);
      this.apply([{ start: seq.range![0], end: seq.range![1], text: `[${vals.join(', ')}]` }]);
      return;
    }
    const block = (i: number) => {
      const it = seq.items[i] as YamlNode;
      const s = this.commentHead(lineStart(this.body, it.range![0]), seq.range![0]);
      const e = lineEndInclusive(this.body, this.itemEnd(it));
      return { s, e };
    };
    const b = block(from);
    let chunk = this.body.slice(b.s, b.e);
    if (!chunk.endsWith('\n')) chunk += this.eol;
    if (to < from) {
      const t = block(to);
      this.apply([
        { start: b.s, end: b.e, text: '' },
        { start: t.s, end: t.s, text: chunk },
      ]);
    } else {
      const t = block(to);
      if (t.e === this.body.length && !this.body.endsWith('\n')) {
        // Moving below the last line of a file without a final newline.
        this.apply([
          { start: b.s, end: b.e, text: '' },
          { start: t.e, end: t.e, text: this.eol + chunk.slice(0, -this.eol.length) },
        ]);
      } else {
        this.apply([
          { start: b.s, end: b.e, text: '' },
          { start: t.e, end: t.e, text: chunk },
        ]);
      }
    }
  }

  /** Replace several scalars at once (used by rename propagation). */
  replaceScalars(items: { node: Scalar; value: string }[]): void {
    const edits: Edit[] = [];
    const seen = new Set<number>();
    for (const { node, value } of items) {
      if (!node.range || seen.has(node.range[0])) continue;
      seen.add(node.range[0]);
      edits.push({ start: node.range[0], end: node.range[1], text: this.formatScalar(value, node, this.inFlow(node)) });
    }
    if (edits.length) this.apply(edits);
  }

  /** Rename a map key in place (provider and sub-rule names). */
  renameKey(mapPath: Path, from: string, to: string): void {
    const m = resolveAlias(this.doc, this.node(mapPath));
    if (!isMap(m)) throw new PatchError(`${fmtPath(mapPath)} is not a mapping`);
    const pair = ownPair(m, from);
    if (!pair || !isScalar(pair.key)) throw new PatchError(`no key ${from}`);
    if (ownPair(m, to)) throw new PatchError(`${to} already exists`);
    this.replaceScalars([{ node: pair.key, value: to }]);
  }

  /** Insert a `# text` comment line directly above the key at path. */
  insertCommentAbove(path: Path, text: string): void {
    const parent = this.container(path);
    if (!isMap(parent)) throw new PatchError(`${fmtPath(path.slice(0, -1))} is not a mapping`);
    const pair = ownPair(parent, String(path[path.length - 1]));
    if (!pair) throw new PatchError(`no key ${fmtPath(path)}`);
    const k = (pair.key as YamlNode).range![0];
    const ls = lineStart(this.body, k);
    const indent = this.body.slice(ls, k);
    if (indent.trim() !== '') throw new PatchError('cannot comment a key that shares its line');
    this.apply([{ start: ls, end: ls, text: `${indent}# ${text}${this.eol}` }]);
  }

  /** Remove comment lines directly above the key at path that match re. */
  removeCommentAbove(path: Path, re: RegExp): void {
    const parent = this.container(path);
    if (!isMap(parent)) return;
    const pair = ownPair(parent, String(path[path.length - 1]));
    if (!pair) return;
    const edits: Edit[] = [];
    let cur = lineStart(this.body, (pair.key as YamlNode).range![0]);
    while (cur > 0) {
      const prev = lineStart(this.body, cur - 1);
      const line = this.body.slice(prev, cur).trim();
      if (!line.startsWith('#')) break;
      if (re.test(line)) edits.push({ start: prev, end: cur, text: '' });
      cur = prev;
    }
    if (edits.length) this.apply(edits);
  }

  // --------------------------------------------------------------- helpers

  private sourceOf(n: YamlNode): string {
    return this.body.slice(n.range![0], n.range![1]);
  }

  /** End offset of a pair's content (value, or key when the value is empty). */
  private valueEnd(pair: Pair): number {
    const v = pair.value as YamlNode | null;
    if (v && v.range && v.range[1] > v.range[0]) return contentEnd(v);
    const k = pair.key as YamlNode;
    return k.range![1];
  }

  private itemEnd(it: YamlNode): number {
    return contentEnd(it);
  }

  /**
   * Walk up from a line start over comment-only lines directly above it (no
   * blank line in between): those comments describe the item and move or
   * go with it. The walk stops at any content line, such as the parent key.
   */
  private commentHead(ls: number, _floor: number): number {
    let cur = ls;
    while (cur > 0) {
      const prevStart = lineStart(this.body, cur - 1);
      const line = this.body.slice(prevStart, cur).trim();
      if (!line.startsWith('#')) break;
      cur = prevStart;
    }
    return cur;
  }

  private inFlow(node: YamlNode): boolean {
    // A scalar is in flow context when an enclosing collection is flow.
    let inFlow = false;
    const visitNode = (n: unknown, flow: boolean): boolean => {
      if (n === node) {
        inFlow = flow;
        return true;
      }
      if (isMap(n)) {
        for (const p of n.items) {
          if (visitNode(p.key, flow || n.flow === true) || visitNode(p.value, flow || n.flow === true)) return true;
        }
      } else if (isSeq(n)) {
        for (const it of n.items) if (visitNode(it, flow || n.flow === true)) return true;
      }
      return false;
    };
    visitNode(this.doc.contents, false);
    return inFlow;
  }

  /** Format a scalar value, keeping the original quote style where it stays valid. */
  formatScalar(value: unknown, like: YamlNode | null, flow: boolean): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean' || typeof value === 'number') {
      if (like && isScalar(like) && typeof like.value === 'string') {
        // Keep "8080"-style quoted numbers quoted if that is how they were written.
        return this.formatScalar(String(value), like, flow);
      }
      return String(value);
    }
    const s = String(value);
    const prefer = like && isScalar(like) ? like.type : undefined;
    const order: Scalar.Type[] =
      prefer === 'QUOTE_DOUBLE'
        ? ['QUOTE_DOUBLE']
        : prefer === 'QUOTE_SINGLE'
          ? ['QUOTE_SINGLE', 'QUOTE_DOUBLE']
          : ['PLAIN', 'QUOTE_DOUBLE'];
    for (const t of order) {
      const cand = renderScalar(s, t);
      if (cand !== null && roundTrips(cand, s, flow)) return cand;
    }
    return JSON.stringify(s);
  }

  private replaceNode(node: YamlNode, value: unknown, flowCtx: boolean, pair?: Pair): void {
    if (isScalar(node) || isAlias(node)) {
      if (value !== null && typeof value === 'object') {
        if (flowCtx || isAlias(node)) {
          this.apply([{ start: node.range![0], end: node.range![1], text: renderFlow(value) }]);
          return;
        }
        // Scalar becomes a collection: the value moves onto its own lines.
        const keyNode = pair?.key as YamlNode | undefined;
        if (keyNode) {
          const ls = lineStart(this.body, keyNode.range![0]);
          const indent = this.body.slice(ls, keyNode.range![0]).replace(/[^ ]/g, ' ');
          const block = indentBlock(dumpValue(value, this.indentUnit), indent + ' '.repeat(this.indentUnit), this.eol);
          this.apply([{ start: this.colonEnd(keyNode), end: node.range![1], text: this.eol + block }]);
          return;
        }
        this.apply([{ start: node.range![0], end: node.range![1], text: renderFlow(value) }]);
        return;
      }
      const text = isScalar(node) ? this.formatScalar(value, node, flowCtx || this.inFlow(node)) : this.formatScalar(value, null, flowCtx);
      this.apply([{ start: node.range![0], end: node.range![1], text }]);
      return;
    }
    // Collections.
    const coll = node as YAMLMap | YAMLSeq;
    if (coll.flow || flowCtx) {
      this.apply([{ start: coll.range![0], end: coll.range![1], text: renderFlow(value) }]);
      return;
    }
    if (value === null || typeof value !== 'object') {
      // Collection becomes a scalar.
      const keyNode = pair?.key as YamlNode | undefined;
      const start = keyNode ? this.colonEnd(keyNode) : coll.range![0];
      this.apply([
        { start, end: coll.range![1], text: (keyNode ? ' ' : '') + this.formatScalar(value, null, false) },
      ]);
      return;
    }
    // Block collection replaced by another: re-print just these lines.
    const ls = lineStart(this.body, coll.range![0]);
    const prefix = this.body.slice(ls, coll.range![0]);
    const firstIndent = prefix.replace(/[^ ]/g, ' ');
    const block = indentBlock(dumpValue(value, this.indentUnit), firstIndent, this.eol);
    this.apply([{ start: coll.range![0], end: coll.range![1], text: block.slice(firstIndent.length) }]);
  }

  /** Offset just after the `:` following a key. */
  private colonEnd(keyNode: YamlNode): number {
    const i = this.body.indexOf(':', keyNode.range![1]);
    return i + 1;
  }

  private replaceEmptyValue(parent: YAMLMap, pair: Pair, value: unknown) {
    const keyNode = pair.key as YamlNode;
    const at = this.colonEnd(keyNode);
    if (parent.flow || value === null || typeof value !== 'object') {
      this.apply([{ start: at, end: at, text: ' ' + (typeof value === 'object' && value !== null ? renderFlow(value) : this.formatScalar(value, null, parent.flow === true)) }]);
      return;
    }
    const v = pair.value as YamlNode | null;
    const end = v && v.range ? v.range[1] : at;
    const ls = lineStart(this.body, keyNode.range![0]);
    const indent = this.body.slice(ls, keyNode.range![0]).replace(/[^ ]/g, ' ');
    const block = indentBlock(dumpValue(value, this.indentUnit), indent + ' '.repeat(this.indentUnit), this.eol);
    this.apply([{ start: at, end: Math.max(at, end), text: this.eol + block }]);
  }

  private addPair(parent: YAMLMap, key: string, value: unknown) {
    if (parent.flow) {
      const entry = `${this.formatScalar(key, null, true)}: ${typeof value === 'object' && value !== null ? renderFlow(value) : this.formatScalar(value, null, true)}`;
      const last = parent.items[parent.items.length - 1];
      if (!last) {
        const open = this.body.indexOf('{', parent.range![0]);
        this.apply([{ start: open + 1, end: open + 1, text: entry }]);
      } else {
        const end = this.valueEnd(last);
        this.apply([{ start: end, end, text: `, ${entry}` }]);
      }
      return;
    }
    if (parent.items.length === 0) {
      throw new PatchError('cannot add a key to an empty block mapping');
    }
    const firstKey = parent.items[0]!.key as YamlNode;
    const ls = lineStart(this.body, firstKey.range![0]);
    const col = firstKey.range![0] - ls;
    const indent = ' '.repeat(col);
    // Short scalar lists follow the item's style: flow when a sibling list is flow.
    const flowSibling = parent.items.some((it) => isPair(it) && isSeq(it.value) && it.value.flow);
    const rendered =
      flowSibling && Array.isArray(value) && isScalarList(value)
        ? `${indent}${this.formatScalar(key, null, false)}: ${renderFlow(value)}${this.eol}`
        : indentBlock(dumpValue({ [key]: value }, this.indentUnit), indent, this.eol);
    const last = parent.items[parent.items.length - 1]!;
    const at = lineEndInclusive(this.body, this.valueEnd(last));
    const needsEol = at === this.body.length && !this.body.endsWith('\n');
    this.apply([{ start: at, end: at, text: needsEol ? this.eol + rendered.slice(0, -this.eol.length) : rendered }]);
  }

  private deleteItem(seq: YAMLSeq, index: number) {
    const it = seq.items[index] as YamlNode | undefined;
    if (!it) return;
    if (seq.flow) {
      this.deleteFlowEntry(seq, index);
      return;
    }
    if (seq.items.length === 1) {
      // Keep the key with an empty list.
      const ls = lineStart(this.body, it.range![0]);
      const s = this.commentHead(ls, seq.range![0]);
      // Find the key's colon: replace "\n  - x" with " []".
      let k = s - 1;
      while (k > 0 && (this.body[k - 1] === '\r' || this.body[k - 1] === '\n')) k--;
      const colon = this.body.lastIndexOf(':', k);
      const e = lineEndInclusive(this.body, this.itemEnd(it));
      const trailing = e === this.body.length && !this.body.endsWith('\n') ? '' : this.eol;
      this.apply([{ start: colon + 1, end: e, text: ' []' + trailing }]);
      return;
    }
    const ls = lineStart(this.body, it.range![0]);
    const s = this.commentHead(ls, seq.range![0]);
    let e = lineEndInclusive(this.body, this.itemEnd(it));
    let start = s;
    if (e === this.body.length && !this.body.endsWith('\n')) {
      // Last line without a final newline: drop the newline before it instead.
      start = Math.max(0, s - this.eol.length);
      e = this.body.length;
    }
    this.apply([{ start, end: e, text: '' }]);
  }

  private deleteFlowEntry(coll: YAMLMap | YAMLSeq, index: number) {
    const item = coll.items[index] as YamlNode | Pair;
    const startOf = (x: YamlNode | Pair) => (isPair(x) ? (x.key as YamlNode).range![0] : x.range![0]);
    const endOf = (x: YamlNode | Pair) => (isPair(x) ? this.valueEnd(x) : x.range![1]);
    const s = startOf(item);
    const e = endOf(item);
    const next = coll.items[index + 1] as YamlNode | Pair | undefined;
    const prev = coll.items[index - 1] as YamlNode | Pair | undefined;
    if (next) this.apply([{ start: s, end: startOf(next), text: '' }]);
    else if (prev) this.apply([{ start: endOf(prev), end: e, text: '' }]);
    else this.apply([{ start: s, end: e, text: '' }]);
  }

  private insertFlowItem(seq: YAMLSeq, index: number, value: unknown) {
    const text = typeof value === 'object' && value !== null ? renderFlow(value) : this.formatScalar(value, null, true);
    const n = seq.items.length;
    if (n === 0) {
      const open = this.body.indexOf('[', seq.range![0]);
      this.apply([{ start: open + 1, end: open + 1, text }]);
    } else if (index >= n) {
      const last = seq.items[n - 1] as YamlNode;
      this.apply([{ start: last.range![1], end: last.range![1], text: `, ${text}` }]);
    } else {
      const at = (seq.items[index] as YamlNode).range![0];
      this.apply([{ start: at, end: at, text: `${text}, ` }]);
    }
  }

  private renderSeqItem(value: unknown, indent: string, flowItems: boolean): string {
    if (value === null || typeof value !== 'object') return `${indent}- ${this.formatScalar(value, null, false)}`;
    if (flowItems && !Array.isArray(value)) return `${indent}- ${renderFlow(value)}`;
    const dumped = dumpValue([value], this.indentUnit);
    return indentBlock(dumped, indent, this.eol).replace(new RegExp(`${escapeRe(this.eol)}$`), '');
  }

  /**
   * Make a block list of scalars equal to `next` with item-level edits, so
   * comments and the lines of kept items are untouched.
   */
  private setScalarList(path: Path, next: unknown[]) {
    const read = () => {
      const s = this.node(path) as YAMLSeq;
      return s.items.map((it) => (isScalar(it) ? it.value : undefined));
    };
    let cur = read();
    // Remove items not in next (from the end, so indexes stay valid).
    const want = next.map((v) => v);
    for (let i = cur.length - 1; i >= 0; i--) {
      const needed = want.filter((w) => w === cur[i]).length;
      const have = cur.slice(0, i + 1).filter((c) => c === cur[i]).length;
      if (have > needed) {
        if (cur.length === 1) {
          this.replaceNode(this.node(path)!, next, false, ownPair(this.node(path.slice(0, -1)) as YAMLMap, String(path[path.length - 1])) ?? undefined);
          return;
        }
        this.delete([...path, i]);
        cur = read();
      }
    }
    // Insert missing items and reorder.
    for (let i = 0; i < want.length; i++) {
      cur = read();
      if (cur[i] === want[i]) continue;
      const j = cur.indexOf(want[i], i);
      if (j >= 0) this.move(path, j, i);
      else this.insert(path, i, want[i]);
    }
  }
}

// ------------------------------------------------------------------ utilities

function parse(body: string): Document.Parsed {
  return parseDocument(body, { ...PARSE_OPTIONS });
}

export function ownPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((p) => isPair(p) && !isMergeKey(p.key) && scalarKey(p.key) === key) as Pair | undefined;
}

export function scalarKey(k: unknown): string | undefined {
  if (isScalar(k)) return k.value === null ? '' : String(k.value);
  return undefined;
}

export function resolveAlias(doc: Document, n: unknown): unknown {
  let cur = n;
  for (let i = 0; i < 32 && isAlias(cur); i++) cur = cur.resolve(doc);
  return cur;
}

function deepEqualNode(doc: Document, node: unknown, value: unknown): boolean {
  if (isAlias(node)) return false; // writing breaks the alias: a deliberate local override
  const js = (node as { toJSON?: (a: unknown, ctx: unknown) => unknown }) && isScalar(node) ? node.value : undefined;
  if (isScalar(node)) return js === value;
  try {
    const v = (node as YamlNode).toJSON(undefined, { doc, keep: false, mapAsMap: false, maxAliasCount: -1 } as never);
    return JSON.stringify(v) === JSON.stringify(value);
  } catch {
    return false;
  }
}

/**
 * End of a node's own text. Block collections report a range that runs to
 * the next sibling, so walk down to the last scalar instead.
 */
export function contentEnd(n: YamlNode): number {
  if ((isMap(n) || isSeq(n)) && !n.flow) {
    const last = n.items[n.items.length - 1] as unknown;
    if (last === undefined) return n.range![1];
    if (isPair(last)) {
      const v = last.value as YamlNode | null;
      if (v && v.range && v.range[1] > v.range[0]) return contentEnd(v);
      return (last.key as YamlNode).range![1];
    }
    return contentEnd(last as YamlNode);
  }
  return n.range![1];
}

function isScalarList(v: unknown[]): boolean {
  return v.every((x) => x === null || typeof x !== 'object');
}

function isScalarSeq(s: YAMLSeq): boolean {
  return s.items.every((it) => isScalar(it) && it.value !== null);
}

export function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

/** Offset just past the newline of the line containing offset (or text end). */
export function lineEndInclusive(text: string, offset: number): number {
  const i = text.indexOf('\n', offset);
  return i === -1 ? text.length : i + 1;
}

function renderScalar(s: string, type: Scalar.Type): string | null {
  if (type === 'PLAIN') {
    if (s === '' || s !== s.trim() || /[\n\r\t]/.test(s)) return null;
    return s;
  }
  if (type === 'QUOTE_SINGLE') {
    if (/[\n\r]/.test(s)) return null;
    return `'${s.replace(/'/g, "''")}'`;
  }
  return JSON.stringify(s);
}

/** Check that `cand` parses back to exactly the string s in the given context. */
function roundTrips(cand: string, s: string, flow: boolean): boolean {
  try {
    const d = parseDocument(flow ? `[${cand}]` : `k: ${cand}`, { uniqueKeys: false });
    if (d.errors.length) return false;
    const js = d.toJS() as unknown;
    const v = flow ? (js as unknown[])[0] : (js as Record<string, unknown>)['k'];
    if (flow && (js as unknown[]).length !== 1) return false;
    return v === s;
  } catch {
    return false;
  }
}

/** Block YAML for a value, ending with a newline. */
function dumpValue(value: unknown, indent: number): string {
  return stringify(value, {
    indent,
    lineWidth: 0,
    minContentWidth: 0,
    flowCollectionPadding: false,
    indentSeq: true,
  });
}

/** Single-line flow YAML for a value. */
export function renderFlow(value: unknown): string {
  const s = stringify(value, { lineWidth: 0, flowCollectionPadding: false, collectionStyle: 'flow' } as never);
  return s.trim();
}

function indentBlock(block: string, indent: string, eol: string): string {
  const lines = block.replace(/\n$/, '').split('\n');
  return lines.map((l) => (l.length ? indent + l : l)).join(eol) + eol;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fmtPath(p: Path): string {
  return p.map(String).join('.') || '(root)';
}

export function isNodeScalar(n: unknown): n is Scalar {
  return isScalar(n);
}
