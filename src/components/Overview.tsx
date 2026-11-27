import { useMemo } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { astStats, summarize, topLevelEntries } from '../core/document';
import { MODULES } from '../core/modules';
import { useEditor } from '../state/store';
import { cn } from '../lib/cn';

export function Overview() {
  const { parsed, reveal, setView, diagnostics, select } = useEditor();
  const entries = useMemo(() => topLevelEntries(parsed), [parsed]);
  const summary = useMemo(() => summarize(parsed), [parsed]);
  const stats = useMemo(() => astStats(parsed), [parsed]);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warning');
  const open = (d: (typeof diagnostics)[number]) => {
    const r = d.ref;
    if (r && r.kind !== 'rule' && r.kind !== 'global') {
      setView(r.kind === 'proxy' || r.kind === 'provider' ? 'outbounds' : r.kind === 'group' ? 'groups' : r.kind === 'listener' ? 'inbounds' : 'rules');
      select(r.kind, r.name, d.field);
    } else if (r?.kind === 'rule') setView('rules');
    else if (r?.kind === 'global') setView('inbounds');
    if (d.line) reveal(d.line, d.col);
  };
  const preserved = entries.filter((e) => e.module === 'preserved');

  const tiles = summary
    ? [
        { label: 'Inbound ports', value: summary.globalPorts.length + summary.listeners, view: 'inbounds' as const },
        { label: 'Proxies', value: summary.proxies, view: 'outbounds' as const },
        { label: 'Proxy providers', value: summary.proxyProviders, view: 'outbounds' as const },
        { label: 'Groups', value: summary.groups, view: 'groups' as const },
        { label: 'Rules', value: summary.rules, view: 'rules' as const },
        { label: 'Rule providers', value: summary.ruleProviders, view: 'rules' as const },
      ]
    : [];

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Config overview</h1>
        <p className="mt-1 text-[var(--muted)]">
          {parsed.text.length === 0
            ? 'Open, paste or drop a config.yaml to start. Everything stays in this browser.'
            : `${parsed.text.split('\n').length.toLocaleString()} lines · ${parsed.format.eol === '\r\n' ? 'CRLF' : 'LF'} · indent ${parsed.format.indent}${parsed.format.bom ? ' · BOM' : ''}`}
        </p>
      </header>

      {parsed.text.length > 0 && (
        <section aria-label="Diagnostics" className="rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <div className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-3">
            {errors.length === 0 ? (
              <CheckCircle2 className="size-4 text-accent" aria-hidden />
            ) : (
              <AlertCircle className="size-4 text-red-500" aria-hidden />
            )}
            <h2 className="font-medium">
              {errors.length === 0 ? (warnings.length ? `No errors · ${warnings.length} warning${warnings.length > 1 ? 's' : ''}` : 'No errors found') : errors.length === 1 ? '1 error blocks export' : `${errors.length} errors block export`}
            </h2>
            <span className="ml-auto text-xs text-[var(--muted)]">
              YAML, schema, reference and rule checks · chain checks arrive in P2
            </span>
          </div>
          {diagnostics.length > 0 && (
            <ul className="max-h-96 divide-y divide-[var(--line)] overflow-y-auto">
              {[...errors, ...warnings].map((d, i) => (
                <li key={i}>
                  <button
                    className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-[var(--line)]/40"
                    onClick={() => open(d)}
                  >
                    {d.severity === 'error' ? (
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-500" aria-label="Error" />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-label="Warning" />
                    )}
                    <span className="font-mono text-xs text-[var(--muted)]">{d.code}</span>
                    <span className="flex-1">{d.message}</span>
                    {d.line && <span className="whitespace-nowrap text-xs text-[var(--muted)]">line {d.line}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {summary && (
        <section aria-label="Counts" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {tiles.map((t) => (
            <button
              key={t.label}
              onClick={() => setView(t.view)}
              className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 text-left hover:border-accent/60"
            >
              <div className="text-2xl font-semibold tabular-nums">{t.value}</div>
              <div className="text-xs text-[var(--muted)]">{t.label}</div>
            </button>
          ))}
        </section>
      )}

      {entries.length > 0 && (
        <section aria-label="Top-level keys" className="rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <div className="flex items-baseline gap-3 border-b border-[var(--line)] px-4 py-3">
            <h2 className="font-medium">Top-level keys</h2>
            <span className="text-xs text-[var(--muted)]">
              {entries.length} keys · {stats.anchors.length} anchors · {stats.aliasCount} aliases · {stats.mergeKeyCount} merge keys · {stats.commentCount} commented nodes, all kept on export
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-xs text-[var(--muted)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Key</th>
                  <th className="px-4 py-2 font-medium">Module</th>
                  <th className="px-4 py-2 text-right font-medium">Items</th>
                  <th className="px-4 py-2 text-right font-medium">Line</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {entries.map((e) => (
                  <tr
                    key={e.key}
                    tabIndex={0}
                    className="cursor-pointer hover:bg-[var(--line)]/40"
                    onClick={() => e.line && reveal(e.line)}
                    onKeyDown={(ev) => ev.key === 'Enter' && e.line && reveal(e.line)}
                  >
                    <td className="px-4 py-2 font-mono">{e.key}</td>
                    <td className="px-4 py-2">
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs',
                          e.module === 'preserved'
                            ? 'bg-[var(--line)] text-[var(--muted)]'
                            : 'bg-accent/15 text-[var(--ink)]',
                        )}
                      >
                        {MODULES[e.module].label}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{e.count ?? '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-[var(--muted)]">{e.line ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preserved.length > 0 && (
            <p className="border-t border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)]">
              {preserved.length} key{preserved.length > 1 ? 's are' : ' is'} not part of mihomo's schema as this editor knows it
              ({preserved.map((p) => p.key).join(', ')}). They are kept exactly as written.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
