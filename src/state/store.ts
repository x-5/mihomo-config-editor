import { create } from 'zustand';
import { parseConfig, type ParsedConfig } from '../core/document';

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

interface EditorState {
  /** Text as first loaded: the baseline for the diff view. */
  baseline: string;
  fileName: string;
  parsed: ParsedConfig;
  view: ViewId;
  paneTab: PaneTab;
  /** Line the source pane should reveal (set by clicking a diagnostic). */
  revealLine: { line: number; col: number; nonce: number } | null;
  load: (text: string, fileName: string) => void;
  setText: (text: string) => void;
  setView: (view: ViewId) => void;
  setPaneTab: (tab: PaneTab) => void;
  reveal: (line: number, col?: number) => void;
}

const DRAFT_KEY = 'mihomo-editor:draft';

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

const draft = readDraft();

export const useEditor = create<EditorState>((set, get) => ({
  baseline: draft?.baseline ?? '',
  fileName: draft?.fileName ?? 'config.yaml',
  parsed: parseConfig(draft?.text ?? ''),
  view: 'overview',
  paneTab: 'source',
  revealLine: null,
  load: (text, fileName) => {
    saveDraft(text, fileName, text);
    set({ baseline: text, fileName, parsed: parseConfig(text), paneTab: 'source' });
  },
  setText: (text) => {
    if (text === get().parsed.text) return;
    saveDraft(text, get().fileName, get().baseline);
    set({ parsed: parseConfig(text) });
  },
  setView: (view) => set({ view }),
  setPaneTab: (paneTab) => set({ paneTab }),
  reveal: (line, col = 1) =>
    set({ revealLine: { line, col, nonce: Date.now() }, paneTab: 'source' }),
}));
