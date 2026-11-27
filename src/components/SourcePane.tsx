import { useEffect, useRef } from 'react';
import Editor, { DiffEditor, type OnMount } from '@monaco-editor/react';
import { monaco } from './monaco';
import { useEditor } from '../state/store';
import { cn } from '../lib/cn';

type CodeEditor = Parameters<OnMount>[0];

export function SourcePane({ dark }: { dark: boolean }) {
  const { parsed, diagnostics, baseline, paneTab, setPaneTab, setText, revealLine } = useEditor();
  const editorRef = useRef<CodeEditor | null>(null);
  const changed = baseline !== parsed.text;

  // Diagnostics become editor markers.
  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      'mihomo',
      diagnostics
        .filter((d) => d.line && d.line <= model.getLineCount())
        .map((d) => ({
          severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
          message: `${d.code}: ${d.message}`,
          startLineNumber: d.line!,
          startColumn: d.col ?? 1,
          endLineNumber: d.line!,
          endColumn: model.getLineMaxColumn(d.line!),
        })),
    );
  }, [parsed, diagnostics]);

  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !revealLine) return;
    ed.revealLineInCenter(revealLine.line);
    ed.setPosition({ lineNumber: revealLine.line, column: revealLine.col });
    ed.focus();
  }, [revealLine]);

  return (
    <section className="flex h-full min-h-0 flex-col border-l border-[var(--line)] bg-[var(--panel)]" aria-label="YAML source">
      <div className="flex items-center gap-1 border-b border-[var(--line)] px-2 py-1.5" role="tablist">
        {(['source', 'diff'] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={paneTab === t}
            onClick={() => setPaneTab(t)}
            className={cn(
              'rounded-md px-3 py-1.5 text-[13px] font-medium',
              paneTab === t ? 'bg-[var(--line)] text-[var(--ink)]' : 'text-[var(--muted)] hover:text-[var(--ink)]',
            )}
          >
            {t === 'source' ? 'Source' : 'Diff vs loaded'}
          </button>
        ))}
        <span className="ml-auto pr-2 text-xs text-[var(--muted)]">
          {changed ? 'Modified since load' : 'Unchanged since load'}
        </span>
      </div>
      <div className="min-h-0 flex-1">
        {paneTab === 'source' ? (
          <Editor
            language="yaml"
            theme={dark ? 'ops-dark' : 'vs'}
            value={parsed.text}
            onChange={(v) => setText(v ?? '')}
            onMount={(ed) => {
              editorRef.current = ed;
              // Keep CRLF files CRLF while typing.
              ed.getModel()?.setEOL(
                parsed.format.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
              );
            }}
            options={{
              fontSize: 13,
              minimap: { enabled: false },
              tabSize: parsed.format.indent,
              insertSpaces: true,
              renderWhitespace: 'boundary',
              scrollBeyondLastLine: false,
              wordWrap: 'off',
              automaticLayout: true,
            }}
          />
        ) : (
          <DiffEditor
            language="yaml"
            theme={dark ? 'ops-dark' : 'vs'}
            original={baseline}
            modified={parsed.text}
            // Unmounting with the models still attached throws "TextModel got
            // disposed before DiffEditorWidget model got reset"; keep them.
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            options={{
              readOnly: true,
              fontSize: 13,
              renderSideBySide: true,
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
            }}
          />
        )}
      </div>
    </section>
  );
}
