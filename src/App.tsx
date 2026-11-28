import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ClipboardPaste,
  Copy,
  FolderOpen,
  LayoutDashboard,
  Moon,
  Network,
  ListOrdered,
  Server,
  Settings2,
  Share2,
  Sun,
  Globe,
  Boxes,
  Undo2,
  Redo2,
} from 'lucide-react';
import { exportConfig, topLevelEntries } from './core/document';
import { MODULES, type ModuleId } from './core/modules';
import { useEditor, type ViewId } from './state/store';
import { Overview } from './components/Overview';
import { EntityDrawer } from './components/EntityDrawer';
import { GroupsView, InboundsView, OutboundsView } from './views/Views';
import { RulesView } from './views/RulesView';

// The topology canvas (React Flow + ELK worker) loads on first use.
const TopologyView = lazy(() => import('./views/TopologyView').then((m) => ({ default: m.TopologyView })));
import { copyText, downloadText, readFileText } from './lib/download';
import { cn } from './lib/cn';
import { SAMPLES } from './samples';

// Monaco is most of the bundle; load it after the shell paints.
const SourcePane = lazy(() => import('./components/SourcePane').then((m) => ({ default: m.SourcePane })));

const NAV: { id: ViewId; label: string; icon: typeof Server; phase?: string }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'inbounds', label: 'Inbounds', icon: Server },
  { id: 'outbounds', label: 'Outbounds', icon: Share2 },
  { id: 'groups', label: 'Groups', icon: Boxes },
  { id: 'rules', label: 'Rules', icon: ListOrdered },
  { id: 'dns', label: 'DNS', icon: Globe, phase: 'later' },
  { id: 'advanced', label: 'Advanced', icon: Settings2, phase: 'later' },
  { id: 'topology', label: 'Topology', icon: Network },
];

export function App() {
  const { parsed, fileName, view, setView, load, diagnostics, undo, redo, past, future, selection, apply } = useEditor();
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('mihomo-editor:theme');
      if (saved) return saved === 'dark';
    } catch {
      /* ignore */
    }
    return true; // dark-first
  });
  const [pasteOpen, setPasteOpen] = useState(false);
  const [confirmExport, setConfirmExport] = useState<null | 'copy' | 'download'>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('mihomo-editor:theme', dark ? 'dark' : 'light');
    } catch {
      /* ignore */
    }
  }, [dark]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // Undo / redo outside text fields (Monaco and inputs keep their own undo).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('.monaco-editor') || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== 'z' && e.key.toLowerCase() !== 'y') return;
      e.preventDefault();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const openFile = async (file: File) => {
    load(await readFileText(file), file.name);
    setToast(`Loaded ${file.name}`);
  };

  const errorCountEarly = diagnostics.filter((d) => d.severity === 'error').length;
  const doExport = async (kind: 'copy' | 'download', force = false) => {
    if (!force && errorCountEarly > 0) {
      setConfirmExport(kind);
      return;
    }
    // Chain clones are re-synced from their source nodes before every export.
    apply({ op: 'resync', label: 'Re-sync chain clones' });
    const text = exportConfig(useEditor.getState().parsed);
    if (kind === 'download') {
      downloadText(text, fileName.endsWith('.yml') || fileName.endsWith('.yaml') ? fileName : 'config.yaml');
      setToast('Downloaded');
    } else {
      setToast((await copyText(text)) ? 'Copied YAML to clipboard' : 'Clipboard was blocked by the browser');
    }
  };

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const empty = parsed.text.length === 0;

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files[0];
        if (f) void openFile(f);
      }}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--panel)] px-4 py-2">
        <div className="mr-3 flex items-baseline gap-2">
          <span className="font-semibold">mihomo editor</span>
          <span className="max-w-48 truncate font-mono text-xs text-[var(--muted)]" title={fileName}>
            {empty ? 'no file' : fileName}
          </span>
        </div>
        <ToolButton icon={FolderOpen} label="Open" onClick={() => fileInput.current?.click()} />
        <ToolButton icon={ClipboardPaste} label="Paste" onClick={() => setPasteOpen(true)} />
        <label className="sr-only" htmlFor="sample">
          Load a sample
        </label>
        <select
          id="sample"
          className="h-9 rounded-md border border-[var(--line)] bg-transparent px-2 text-[13px] text-[var(--muted)]"
          value=""
          onChange={(e) => {
            const s = SAMPLES.find((x) => x.file === e.target.value);
            if (s) {
              load(s.text, s.file);
              setToast(`Loaded sample ${s.file}`);
            }
          }}
        >
          <option value="">Load a sample…</option>
          {SAMPLES.map((s) => (
            <option key={s.file} value={s.file}>
              {s.label}
            </option>
          ))}
        </select>
        <input
          ref={fileInput}
          type="file"
          accept=".yaml,.yml,text/yaml,application/yaml"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFile(f);
            e.target.value = '';
          }}
        />
        <div className="ml-2 flex items-center gap-1">
          <button
            className="grid size-9 place-items-center rounded-md text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-30"
            onClick={undo}
            disabled={past.length === 0}
            aria-label="Undo"
            title={past.length ? `Undo ${past[past.length - 1]!.label} (Ctrl+Z)` : 'Nothing to undo'}
          >
            <Undo2 className="size-4" />
          </button>
          <button
            className="grid size-9 place-items-center rounded-md text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-30"
            onClick={redo}
            disabled={future.length === 0}
            aria-label="Redo"
            title={future.length ? `Redo ${future[future.length - 1]!.label} (Ctrl+Shift+Z)` : 'Nothing to redo'}
          >
            <Redo2 className="size-4" />
          </button>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {errorCount > 0 && (
            <span className="rounded-full bg-red-500/15 px-2.5 py-1 text-xs text-red-500">
              {errorCount} error{errorCount > 1 ? 's' : ''}
            </span>
          )}
          <ToolButton icon={Copy} label="Copy" disabled={empty} onClick={() => void doExport('copy')} />
          <ToolButton
            icon={ArrowDownToLine}
            label="Download"
            primary
            disabled={empty}
            onClick={() => void doExport('download')}
          />
          <button
            className="grid size-9 place-items-center rounded-md text-[var(--muted)] hover:text-[var(--ink)]"
            onClick={() => setDark((d) => !d)}
            aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav
          aria-label="Modules"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--line)] p-2 md:w-48 md:flex-col md:border-b-0 md:border-r"
        >
          {NAV.map((n) => (
            <button
              key={n.id}
              onClick={() => setView(n.id)}
              aria-current={view === n.id ? 'page' : undefined}
              className={cn(
                'flex shrink-0 items-center gap-2.5 rounded-md px-3 py-2 text-left text-[13px]',
                view === n.id
                  ? 'bg-[var(--line)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]',
              )}
            >
              <n.icon className="size-4" aria-hidden />
              {n.label}
              {n.phase && <span className="ml-auto hidden text-[10px] text-[var(--muted)] md:inline">{n.phase}</span>}
            </button>
          ))}
        </nav>
        <main className={cn('min-h-0 flex-1', view === 'topology' ? 'overflow-hidden' : 'overflow-y-auto')}>
          {view === 'overview' ? (
            <Overview />
          ) : view === 'inbounds' ? (
            <InboundsView onToast={setToast} />
          ) : view === 'outbounds' ? (
            <OutboundsView onToast={setToast} />
          ) : view === 'groups' ? (
            <GroupsView onToast={setToast} />
          ) : view === 'rules' ? (
            <RulesView onToast={setToast} />
          ) : view === 'topology' ? (
            <Suspense fallback={<div className="grid h-full place-items-center text-[var(--muted)]">Loading topology…</div>}>
              <TopologyView />
            </Suspense>
          ) : (
            <ModulePlaceholder view={view} />
          )}
        </main>
        {selection && (
          <div className="fixed inset-0 z-30 md:static md:z-auto md:h-auto">
            <EntityDrawer onToast={setToast} />
          </div>
        )}
        <div
          className={cn(
            'h-[45vh] min-h-0 md:h-auto',
            // The topology canvas needs the room; the source pane narrows there.
            view === 'topology' ? 'md:w-[26%] md:max-w-[520px]' : selection ? 'md:w-[34%] md:max-w-[640px]' : 'md:w-[46%] md:max-w-[820px]',
          )}
        >
          <Suspense
            fallback={<div className="grid h-full place-items-center border-l border-[var(--line)] text-[var(--muted)]">Loading editor…</div>}
          >
            <SourcePane dark={dark} />
          </Suspense>
        </div>
      </div>

      {pasteOpen && (
        <PasteDialog
          onClose={() => setPasteOpen(false)}
          onLoad={(text) => {
            load(text, 'config.yaml');
            setPasteOpen(false);
            setToast('Loaded pasted YAML');
          }}
        />
      )}
      {confirmExport && (
        <Dialog title="Export a config with errors?" onClose={() => setConfirmExport(null)}>
          <p className="text-[var(--muted)]">
            There {errorCount === 1 ? 'is 1 error' : `are ${errorCount} errors`}. mihomo will most likely refuse to start
            with this file. Export it anyway?
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button className="h-9 rounded-md px-4 text-[13px]" onClick={() => setConfirmExport(null)}>
              Cancel
            </button>
            <button
              className="h-9 rounded-md bg-red-500 px-4 text-[13px] font-medium text-white"
              onClick={() => {
                const k = confirmExport;
                setConfirmExport(null);
                void doExport(k, true);
              }}
            >
              Export anyway
            </button>
          </div>
        </Dialog>
      )}
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-black/50">
          <div className="rounded-xl border-2 border-dashed border-accent px-10 py-8 text-lg">Drop config.yaml to open</div>
        </div>
      )}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
        {toast && <div className="rounded-lg bg-[var(--ink)] px-4 py-2 text-[13px] text-[var(--bg)] shadow-lg">{toast}</div>}
      </div>
    </div>
  );
}

function ToolButton({
  icon: Icon,
  label,
  onClick,
  primary,
  disabled,
}: {
  icon: typeof Server;
  label: string;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-9 items-center gap-2 rounded-md px-3 text-[13px] font-medium disabled:opacity-40',
        primary
          ? 'bg-accent text-accent-ink hover:brightness-110'
          : 'border border-[var(--line)] hover:bg-[var(--line)]/50',
      )}
    >
      <Icon className="size-4" aria-hidden />
      {label}
    </button>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-2xl rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function PasteDialog({ onClose, onLoad }: { onClose: () => void; onLoad: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <Dialog title="Paste YAML" onClose={onClose}>
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        placeholder="mixed-port: 7890&#10;proxies:&#10;  - name: …"
        className="h-80 w-full resize-y rounded-md border border-[var(--line)] bg-[var(--bg)] p-3 font-mono text-[13px]"
      />
      <div className="mt-4 flex justify-end gap-2">
        <button className="h-9 rounded-md px-4 text-[13px]" onClick={onClose}>
          Cancel
        </button>
        <button
          disabled={!text.trim()}
          className="h-9 rounded-md bg-accent px-4 text-[13px] font-medium text-accent-ink disabled:opacity-40"
          onClick={() => onLoad(text)}
        >
          Load
        </button>
      </div>
    </Dialog>
  );
}

const VIEW_MODULE: Partial<Record<ViewId, ModuleId>> = {
  inbounds: 'inbounds',
  outbounds: 'outbounds',
  groups: 'groups',
  rules: 'rules',
  dns: 'dns',
  advanced: 'advanced',
};

function ModulePlaceholder({ view }: { view: ViewId }) {
  const { parsed, reveal } = useEditor();
  const mod = VIEW_MODULE[view];
  const keys = useMemo(() => topLevelEntries(parsed).filter((e) => e.module === mod), [parsed, mod]);
  const label = NAV.find((n) => n.id === view)?.label ?? view;
  const phase = view === 'topology' ? 'P3' : mod === 'dns' || mod === 'advanced' ? 'a later phase' : mod ? MODULES[mod].phase : 'P3';
  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold tracking-tight">{label}</h1>
      <p className="mt-1 text-[var(--muted)]">
        The structured {label.toLowerCase()} editor lands in {phase}. Until then, edit these keys in the source pane;
        export stays lossless either way.
      </p>
      {mod && (
        <ul className="mt-6 divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          {keys.length === 0 && <li className="px-4 py-3 text-[var(--muted)]">No {label.toLowerCase()} keys in this file.</li>}
          {keys.map((k) => (
            <li key={k.key}>
              <button
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--line)]/40"
                onClick={() => k.line && reveal(k.line)}
              >
                <span className="font-mono text-[13px]">{k.key}</span>
                <span className="ml-auto text-xs text-[var(--muted)]">
                  {k.count !== null ? `${k.count} items · ` : ''}line {k.line}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
