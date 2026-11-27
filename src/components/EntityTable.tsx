import { useMemo, useState, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';
import type { Entity, EntityKind } from '../core/ir';
import { useEditor, diagnosticsFor } from '../state/store';
import { Button, DiagIcon, SectionCard, inputCls } from './ui';
import { cn } from '../lib/cn';

export interface Column {
  label: string;
  cell: (e: Entity) => ReactNode;
  className?: string;
  /** Text used by the filter box. */
  text?: (e: Entity) => string;
}

export function EntityTable({
  title,
  subtitle,
  kind,
  rows,
  columns,
  onAdd,
  empty,
}: {
  title: string;
  subtitle?: string;
  kind: EntityKind;
  rows: Entity[];
  columns: Column[];
  onAdd?: () => void;
  empty: string;
}) {
  const { diagnostics, select, selection } = useEditor();
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((r) =>
      [r.name, String(r.value['type'] ?? ''), ...columns.map((c) => c.text?.(r) ?? '')].some((t) => t.toLowerCase().includes(needle)),
    );
  }, [rows, q, columns]);
  return (
    <SectionCard
      title={title}
      subtitle={subtitle ?? `${rows.length}`}
      actions={
        <>
          {rows.length > 8 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-2 size-4 text-[var(--muted)]" />
              <input className={cn(inputCls, 'w-44 pl-8')} placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Filter ${title}`} />
            </div>
          )}
          {onAdd && (
            <Button onClick={onAdd}>
              <Plus className="size-4" /> Add
            </Button>
          )}
        </>
      }
    >
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-[var(--muted)]">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-left text-xs text-[var(--muted)]">
              <tr>
                <th className="w-8 px-3 py-2" aria-label="Status" />
                <th className="px-3 py-2 font-medium">Name</th>
                {columns.map((c) => (
                  <th key={c.label} className={cn('px-3 py-2 font-medium', c.className)}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {filtered.map((r) => {
                const active = selection?.kind === kind && selection.name === r.name;
                return (
                  <tr
                    key={`${r.index}-${r.name}`}
                    tabIndex={0}
                    aria-selected={active}
                    className={cn('cursor-pointer hover:bg-[var(--line)]/40', active && 'bg-accent/10')}
                    onClick={() => select(kind, r.name)}
                    onKeyDown={(ev) => ev.key === 'Enter' && select(kind, r.name)}
                  >
                    <td className="px-3 py-2">
                      <DiagIcon diags={diagnosticsFor(diagnostics, kind, r.name)} />
                    </td>
                    <td className="max-w-56 truncate px-3 py-2 font-mono">
                      {r.name}
                      {r.isAlias && <span className="ml-2 text-xs text-[var(--muted)]">alias</span>}
                    </td>
                    {columns.map((c) => (
                      <td key={c.label} className={cn('px-3 py-2', c.className)}>
                        {c.cell(r)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}

/** A name not used by anything in `taken`: base, base-2, base-3, … */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}-${i}`)) return `${base}-${i}`;
}
