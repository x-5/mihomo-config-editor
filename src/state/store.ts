import { create } from 'zustand';
import { parseConfig, type ParsedConfig } from '../core/document';
import { buildIR, type EntityKind, type IR } from '../core/ir';
import { validate, lineForPath } from '../core/validate';
import { runCommand, CommandError, type Command } from '../core/commands';
import type { Diagnostic } from '../core/diagnostics';
import { analyzeChains, validateChains, type ChainModel } from '../core/chains';
import { stripBom } from '../core/format';

export type ViewId =
  | 'overview'
  | 'inbounds'
  | 'outbounds'
  | 'groups'
  | 'rules'
  | 'dns'
  | 'advanced'
  | 'topology';

export type PaneTab = 'source' | 'diff';

export interface Selection {
  kind: EntityKind;
  name: string;
  /** Field to focus when the drawer opens (from a diagnostic click). */
  field?: string;
  nonce: number;
}

interface Snapshot {
  parsed: ParsedConfig;
  ir: IR;
  chains: ChainModel;
  diagnostics: Diagnostic[];
}

interface EditorState extends Snapshot {
  /** Text as first loaded: the baseline for the diff view. */
  baseline: string;
  fileName: string;
  view: ViewId;
  paneTab: PaneTab;
  /** Line the source pane should reveal (set by clicking a diagnostic). */
  revealLine: { line: number; col: number; nonce: number } | null;
  selection: Selection | null;
  /** Undo and redo stacks of full texts (cheap: strings are shared). */
  past: { text: string; label: string }[];
  future: { text: string; label: string }[];
  load: (text: string, fileName: string) => void;
  setText: (text: string) => void;
  /** Run a structured edit. Returns an error message, or null on success. */
  apply: (cmd: Command) => string | null;
  undo: () => void;
  redo: () => void;
  setView: (view: ViewId) => void;
  setPaneTab: (tab: PaneTab) => void;
  reveal: (line: number, col?: number) => void;
  select: (kind: EntityKind, name: string, field?: string) => void;
  closeDrawer: () => void;
}

const DRAFT_KEY = 'mihomo-editor:draft';
const HISTORY_LIMIT = 200;
/** Source-pane typing within this window collapses into one undo step. */
const TYPING_COALESCE_MS = 1000;

function readDraft(): { text: string; fileName: string; baseline: string } | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as { text: string; fileName: string; baseline: string }) : null;
  } catch {
    return null;
  }
}

function saveDraft(text: string, fileName: string, baseline: string) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ text, fileName, baseline }));
  } catch {
    /* storage full or blocked: drafts are a convenience only */
  }
}

export function snapshot(text: string): Snapshot {
  const parsed = parseConfig(text);
  const parseOk = parsed.doc !== null && !parsed.diagnostics.some((d) => d.severity === 'error');
  const ir = buildIR(parseOk ? parsed.doc : null, parsed.lineCounter);
  const chains = analyzeChains(ir, stripBom(text), parseOk ? parsed.doc : null);
  const semantic = parseOk ? [...validate(ir), ...validateChains(ir, chains)] : [];
  for (const d of semantic) {
    if (d.path && d.line === undefined) d.line = lineForPath(parsed.doc, parsed.lineCounter, d.path);
  }
  return { parsed, ir, chains, diagnostics: [...parsed.diagnostics, ...semantic] };
}

const draft = readDraft();
let lastTyping = 0;

export const useEditor = create<EditorState>((set, get) => ({
  baseline: draft?.baseline ?? '',
  fileName: draft?.fileName ?? 'config.yaml',
  ...snapshot(draft?.text ?? ''),
  view: 'overview',
  paneTab: 'source',
  revealLine: null,
  selection: null,
  past: [],
  future: [],
  load: (text, fileName) => {
    saveDraft(text, fileName, text);
    set({ baseline: text, fileName, ...snapshot(text), paneTab: 'source', past: [], future: [], selection: null });
  },
  setText: (text) => {
    const cur = get().parsed.text;
    if (text === cur) return;
    const now = Date.now();
    const past = now - lastTyping > TYPING_COALESCE_MS ? pushLimited(get().past, { text: cur, label: 'Edit source' }) : get().past;
    lastTyping = now;
    saveDraft(text, get().fileName, get().baseline);
    set({ ...snapshot(text), past, future: [] });
  },
  apply: (cmd) => {
    const cur = get().parsed.text;
    let next: string;
    try {
      next = runCommand(cur, cmd);
    } catch (e) {
      return e instanceof CommandError ? e.message : `Edit failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (next === cur) return null;
    lastTyping = 0;
    saveDraft(next, get().fileName, get().baseline);
    set({ ...snapshot(next), past: pushLimited(get().past, { text: cur, label: cmd.label ?? cmd.op }), future: [] });
    return null;
  },
  undo: () => {
    const { past, future, parsed } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    lastTyping = 0;
    saveDraft(prev.text, get().fileName, get().baseline);
    set({ ...snapshot(prev.text), past: past.slice(0, -1), future: [...future, { text: parsed.text, label: prev.label }] });
  },
  redo: () => {
    const { past, future, parsed } = get();
    const next = future[future.length - 1];
    if (!next) return;
    lastTyping = 0;
    saveDraft(next.text, get().fileName, get().baseline);
    set({ ...snapshot(next.text), future: future.slice(0, -1), past: [...past, { text: parsed.text, label: next.label }] });
  },
  setView: (view) => set({ view }),
  setPaneTab: (paneTab) => set({ paneTab }),
  reveal: (line, col = 1) => set({ revealLine: { line, col, nonce: Date.now() }, paneTab: 'source' }),
  select: (kind, name, field) => set({ selection: { kind, name, field, nonce: Date.now() } }),
  closeDrawer: () => set({ selection: null }),
}));

function pushLimited<T>(arr: T[], item: T): T[] {
  const out = [...arr, item];
  return out.length > HISTORY_LIMIT ? out.slice(out.length - HISTORY_LIMIT) : out;
}

export function diagnosticsFor(diags: Diagnostic[], kind: string, name: string): Diagnostic[] {
  return diags.filter((d) => d.ref && d.ref.kind === kind && d.ref.name === name);
}

export function blockingErrors(diags: Diagnostic[]): number {
  return diags.filter((d) => d.severity === 'error').length;
}
