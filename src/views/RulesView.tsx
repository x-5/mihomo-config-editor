import { useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEditor } from '../state/store';
import { policyNames, type RuleEntry } from '../core/ir';
import { BUILTINS, IP_TYPES, RULE_TYPES } from '../core/rules';
import type { Path } from '../core/patch';
import type { Diagnostic } from '../core/diagnostics';
import { EntityTable, uniqueName } from '../components/EntityTable';
import { Button, CommitInput, DiagIcon, IconBtn, Pill, SectionCard, inputCls } from '../components/ui';
import { cn } from '../lib/cn';

type Toast = (msg: string) => void;
const ROW_H = 38;

export function RulesView({ onToast }: { onToast: Toast }) {
  const { ir, apply, select } = useEditor();
  const run = (cmd: Parameters<typeof apply>[0]) => {
    const e = apply(cmd);
    if (e) onToast(e);
    return e;
  };
  const [newSet, setNewSet] = useState('');
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Rules</h1>
        <p className="mt-1 text-[var(--muted)]">
          mihomo checks rules top to bottom and stops at the first match. Drag a row by its handle, or focus it and press Alt+↑ / Alt+↓.
        </p>
      </header>
      <RuleList title="Rules" basePath={['rules']} rules={ir.rules} onToast={onToast} />
      {ir.subRules.map((s) => (
        <RuleList
          key={s.name}
          title={`Sub-rule ${s.name}`}
          basePath={['sub-rules', s.name]}
          rules={s.rules}
          onToast={onToast}
          setName={s.name}
        />
      ))}
      <SectionCard title="Add a sub-rule set" subtitle="Used by SUB-RULE rules and by listener rule:">
        <form
          className="flex gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newSet.trim();
            if (!name) return;
            if (!run({ op: 'addEntity', kind: 'subRule', name, value: ['MATCH,DIRECT'] as unknown as Record<string, unknown>, label: `Add sub-rule ${name}` })) setNewSet('');
          }}
        >
          <input className={inputCls} placeholder="Name, e.g. office-rules" value={newSet} onChange={(e) => setNewSet(e.target.value)} aria-label="Sub-rule name" />
          <Button type="submit" disabled={!newSet.trim()}>
            <Plus className="size-4" /> Add set
          </Button>
        </form>
      </SectionCard>
      <EntityTable
        title="Rule providers"
        kind="ruleProvider"
        rows={ir.ruleProviders}
        empty="No rule providers."
        onAdd={() => {
          const name = uniqueName('ruleset', ir.ruleProviders.map((p) => p.name));
          if (
            !run({
              op: 'addEntity',
              kind: 'ruleProvider',
              name,
              value: { type: 'http', behavior: 'domain', format: 'mrs', url: 'https://example.com/rules.mrs', path: `./rules/${name}.mrs`, interval: 86400 },
              label: `Add rule provider ${name}`,
            })
          ) {
            select('ruleProvider', name);
          }
        }}
        columns={[
          { label: 'Type', cell: (e) => <Pill>{String(e.value['type'] ?? '?')}</Pill> },
          { label: 'Behavior', cell: (e) => <Pill tone="accent">{String(e.value['behavior'] ?? '?')}</Pill> },
          { label: 'Format', cell: (e) => String(e.value['format'] ?? 'yaml') },
          {
            label: 'Used by',
            cell: (e) => ir.rules.filter((r) => r.raw.includes(e.name)).length,
            className: 'text-right tabular-nums',
          },
        ]}
      />
    </div>
  );
}

function RuleList({ title, basePath, rules, onToast, setName }: { title: string; basePath: Path; rules: RuleEntry[]; onToast: Toast; setName?: string }) {
  const { ir, diagnostics, apply, reveal } = useEditor();
  const run = (cmd: Parameters<typeof apply>[0]) => {
    const e = apply(cmd);
    if (e) onToast(e);
    return e;
  };
  const parentRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const diagByIndex = useMemo(() => {
    const m = new Map<number, Diagnostic[]>();
    for (const d of diagnostics) {
      if (d.ref?.kind !== 'rule' || (d.ref.name || null) !== (setName ?? null) || d.ref.index === undefined) continue;
      m.set(d.ref.index, [...(m.get(d.ref.index) ?? []), d]);
    }
    return m;
  }, [diagnostics, setName]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? rules.filter((r) => r.raw.toLowerCase().includes(n)) : rules;
  }, [rules, q]);
  const virt = useVirtualizer({ count: shown.length, getScrollElement: () => parentRef.current, estimateSize: () => ROW_H, overscan: 12 });
  const filtering = q.trim() !== '';
  const errorCount = [...diagByIndex.values()].flat().filter((d) => d.severity === 'error').length;

  const move = (from: number, to: number) => {
    if (to < 0 || to >= rules.length || from === to) return;
    run({ op: 'move', path: basePath, from, to, label: `Move rule ${from + 1}` });
  };

  return (
    <SectionCard
      title={title}
      subtitle={`${rules.length} rule${rules.length === 1 ? '' : 's'}${errorCount ? ` · ${errorCount} error${errorCount > 1 ? 's' : ''}` : ''}`}
      actions={
        <>
          {rules.length > 10 && (
            <input className={cn(inputCls, 'w-44')} placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Filter ${title}`} />
          )}
          {setName && (
            <Button variant="danger" onClick={() => run({ op: 'deleteEntity', kind: 'subRule', name: setName, label: `Delete sub-rule ${setName}` })}>
              <Trash2 className="size-4" /> Delete set
            </Button>
          )}
        </>
      }
    >
      <RuleBuilder
        policies={[...policyNames(ir), ...BUILTINS].filter((n) => n !== 'GLOBAL')}
        subRules={ir.subRules.map((s) => s.name)}
        ruleSets={ir.ruleProviders.map((p) => p.name)}
        onAdd={(raw) => {
          const matchAt = rules.findIndex((r) => r.parsed.type === 'MATCH');
          const at = matchAt >= 0 ? matchAt : rules.length;
          return run({ op: 'insert', path: basePath, index: at, value: raw, label: 'Add rule' }) === null;
        }}
      />
      {rules.length === 0 ? (
        <p className="px-4 py-3 text-[var(--muted)]">No rules yet.</p>
      ) : (
        <div ref={parentRef} className="max-h-[60vh] overflow-y-auto" role="list" aria-label={title}>
          <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
            {virt.getVirtualItems().map((v) => {
              const r = shown[v.index]!;
              const diags = diagByIndex.get(r.index) ?? [];
              const isEditing = editing === r.index;
              return (
                <div
                  key={`${r.index}-${r.raw}`}
                  role="listitem"
                  tabIndex={0}
                  className={cn(
                    'absolute left-0 right-0 flex items-center gap-2 border-b border-[var(--line)] px-2 text-[13px] hover:bg-[var(--line)]/30',
                    dropAt === r.index && dragFrom !== null && (dragFrom > r.index ? 'border-t-2 border-t-accent' : 'border-b-2 border-b-accent'),
                    dragFrom === r.index && 'opacity-40',
                  )}
                  style={{ top: v.start, height: ROW_H }}
                  onKeyDown={(e) => {
                    if (isEditing || e.target !== e.currentTarget) return;
                    if (e.altKey && e.key === 'ArrowUp') {
                      e.preventDefault();
                      move(r.index, r.index - 1);
                    } else if (e.altKey && e.key === 'ArrowDown') {
                      e.preventDefault();
                      move(r.index, r.index + 1);
                    } else if (e.key === 'Enter') setEditing(r.index);
                    else if (e.key === 'Delete' || e.key === 'Backspace') run({ op: 'delete', path: r.path, label: 'Delete rule' });
                  }}
                  onDragOver={(e) => {
                    if (dragFrom === null) return;
                    e.preventDefault();
                    setDropAt(r.index);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragFrom !== null) move(dragFrom, r.index);
                    setDragFrom(null);
                    setDropAt(null);
                  }}
                >
                  <span
                    draggable={!filtering}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(r.index));
                      setDragFrom(r.index);
                    }}
                    onDragEnd={() => {
                      setDragFrom(null);
                      setDropAt(null);
                    }}
                    className={cn('grid size-6 place-items-center text-[var(--muted)]', filtering ? 'cursor-not-allowed opacity-30' : 'cursor-grab')}
                    title={filtering ? 'Clear the filter to reorder' : 'Drag to reorder'}
                    aria-hidden
                  >
                    <GripVertical className="size-4" />
                  </span>
                  <span className="w-8 text-right text-xs tabular-nums text-[var(--muted)]">{r.index + 1}</span>
                  <span className="w-4">
                    <DiagIcon diags={diags} />
                  </span>
                  {isEditing ? (
                    <div className="flex-1">
                      <CommitInput
                        autoFocus
                        mono
                        value={r.raw}
                        onCommit={(raw) => {
                          setEditing(null);
                          if (raw.trim() && raw.trim() !== r.raw) run({ op: 'setRule', path: r.path, raw, label: `Edit rule ${r.index + 1}` });
                        }}
                      />
                    </div>
                  ) : (
                    <RuleText r={r} diags={diags} onDoubleClick={() => setEditing(r.index)} />
                  )}
                  <div className="ml-auto flex shrink-0 items-center">
                    {r.line && (
                      <button className="px-1 text-xs text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => reveal(r.line!)} title="Show in source">
                        L{r.line}
                      </button>
                    )}
                    <IconBtn label="Edit rule" onClick={() => setEditing(r.index)}>
                      <Pencil className="size-3.5" />
                    </IconBtn>
                    <IconBtn label="Move up" disabled={r.index === 0} onClick={() => move(r.index, r.index - 1)}>
                      <ArrowUp className="size-3.5" />
                    </IconBtn>
                    <IconBtn label="Move down" disabled={r.index === rules.length - 1} onClick={() => move(r.index, r.index + 1)}>
                      <ArrowDown className="size-3.5" />
                    </IconBtn>
                    <IconBtn label="Delete rule" onClick={() => run({ op: 'delete', path: r.path, label: 'Delete rule' })}>
                      <Trash2 className="size-3.5" />
                    </IconBtn>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </SectionCard>
  );
}

function RuleText({ r, diags, onDoubleClick }: { r: RuleEntry; diags: Diagnostic[]; onDoubleClick: () => void }) {
  const p = r.parsed;
  const title = diags.map((d) => `${d.code}: ${d.message}`).join('\n') || r.raw;
  if (p.error) {
    return (
      <span className="min-w-0 flex-1 truncate font-mono text-red-500" title={title} onDoubleClick={onDoubleClick}>
        {r.raw}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2" title={title} onDoubleClick={onDoubleClick}>
      <Pill tone={p.type === 'MATCH' ? 'amber' : 'muted'}>{p.type}</Pill>
      {p.payload && <span className="min-w-0 truncate font-mono">{p.payload.text}</span>}
      {p.target && (
        <>
          <span className="text-[var(--muted)]">→</span>
          <span className={cn('shrink-0 font-mono font-medium', diags.some((d) => d.code === 'E-REF') && 'text-red-500')}>{p.target.text}</span>
        </>
      )}
      {p.flags.map((f) => (
        <span key={f.start} className="text-xs text-[var(--muted)]">
          {f.text}
        </span>
      ))}
    </span>
  );
}

function RuleBuilder({ policies, subRules, ruleSets, onAdd }: { policies: string[]; subRules: string[]; ruleSets: string[]; onAdd: (raw: string) => boolean }) {
  const [type, setType] = useState<string>('DOMAIN-SUFFIX');
  const [payload, setPayload] = useState('');
  const [target, setTarget] = useState('');
  const [noResolve, setNoResolve] = useState(false);
  const [raw, setRaw] = useState<string | null>(null);
  const targets = type === 'SUB-RULE' ? subRules : policies;
  const built = type === 'MATCH' ? `MATCH,${target}` : `${type},${payload.trim()},${target}${noResolve && IP_TYPES.has(type) ? ',no-resolve' : ''}`;
  const value = raw ?? built;
  const ready = raw !== null ? raw.trim() !== '' : target !== '' && (type === 'MATCH' || payload.trim() !== '');
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        if (onAdd(value.trim())) {
          setPayload('');
          setRaw(null);
        }
      }}
    >
      {raw === null ? (
        <>
          <select className={cn(inputCls, 'w-44')} value={type} onChange={(e) => setType(e.target.value)} aria-label="Rule type">
            {RULE_TYPES.filter((t) => !['AND', 'OR', 'NOT'].includes(t)).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          {type !== 'MATCH' &&
            (type === 'RULE-SET' ? (
              <select className={cn(inputCls, 'w-44')} value={payload} onChange={(e) => setPayload(e.target.value)} aria-label="Rule set">
                <option value="">Rule set…</option>
                {ruleSets.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            ) : (
              <input
                className={cn(inputCls, 'w-56 font-mono')}
                placeholder={type === 'SUB-RULE' ? '(NETWORK,UDP)' : 'payload'}
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                aria-label="Payload"
              />
            ))}
          <select className={cn(inputCls, 'w-44')} value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target">
            <option value="">{type === 'SUB-RULE' ? 'Sub-rule…' : 'Target…'}</option>
            {targets.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          {IP_TYPES.has(type) && (
            <label className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
              <input type="checkbox" checked={noResolve} onChange={(e) => setNoResolve(e.target.checked)} /> no-resolve
            </label>
          )}
          <button type="button" className="text-xs text-[var(--muted)] underline" onClick={() => setRaw(ready ? built : '')}>
            Type it instead
          </button>
        </>
      ) : (
        <>
          <input
            autoFocus
            className={cn(inputCls, 'min-w-72 flex-1 font-mono')}
            placeholder="AND,((NETWORK,UDP),(DST-PORT,443)),REJECT"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            aria-label="Rule text"
          />
          <button type="button" className="text-xs text-[var(--muted)] underline" onClick={() => setRaw(null)}>
            Use the builder
          </button>
        </>
      )}
      <Button type="submit" variant="primary" disabled={!ready} className="ml-auto">
        <Plus className="size-4" /> Add before MATCH
      </Button>
    </form>
  );
}
