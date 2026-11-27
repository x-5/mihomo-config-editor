import { useEffect, useMemo, useState } from 'react';
import { Link2, Trash2, X } from 'lucide-react';
import { useEditor, diagnosticsFor } from '../state/store';
import { findEntity, countReferences } from '../core/commands';
import { asList, getIn, policyNames, type Entity, type EntityKind } from '../core/ir';
import {
  GROUP_TYPES,
  LISTENER_TYPES,
  PROXY_TYPES,
  groupFields,
  listenerFields,
  proxyFields,
  proxyProviderFields,
  ruleProviderFields,
  type FieldDef,
} from '../core/schema';
import { BUILTINS } from '../core/rules';
import { Button, CommitInput, DiagList, Field, Pill, inputCls } from './ui';

const KIND_LABEL: Record<EntityKind, string> = {
  proxy: 'Proxy',
  group: 'Group',
  listener: 'Listener',
  provider: 'Proxy provider',
  ruleProvider: 'Rule provider',
  subRule: 'Sub-rule',
};

export function fieldsFor(e: Entity): FieldDef[] {
  const type = String(e.value['type'] ?? '');
  switch (e.kind) {
    case 'proxy':
      return proxyFields(type);
    case 'group':
      return groupFields(type);
    case 'listener':
      return listenerFields(type);
    case 'provider':
      return proxyProviderFields(type);
    case 'ruleProvider':
      return ruleProviderFields(type);
    default:
      return [];
  }
}

function typeOptions(kind: EntityKind): readonly string[] | null {
  if (kind === 'proxy') return Object.keys(PROXY_TYPES);
  if (kind === 'group') return GROUP_TYPES;
  if (kind === 'listener') return LISTENER_TYPES;
  return null;
}

export function EntityDrawer({ onToast }: { onToast: (msg: string) => void }) {
  const { selection, ir, chains, diagnostics, apply, closeDrawer, select, parsed, reveal } = useEditor();
  const entity = selection ? findEntity(ir, selection.kind, selection.name) : undefined;
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setConfirmDelete(false), [selection?.kind, selection?.name]);
  useEffect(() => {
    if (!selection) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement)) closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, closeDrawer]);

  const policies = useMemo(() => [...policyNames(ir), ...BUILTINS].filter((n) => n !== 'GLOBAL'), [ir]);
  const providerNames = useMemo(() => ir.providers.map((p) => p.name), [ir]);
  const subRuleNames = useMemo(() => ir.subRules.map((s) => s.name), [ir]);
  const refs = useMemo(
    () => (entity && confirmDelete ? countReferences(parsed.text, entity.kind, entity.name) : []),
    [entity, confirmDelete, parsed.text],
  );

  if (!selection) return null;
  if (!entity) {
    return (
      <DrawerShell title="Not found" onClose={closeDrawer}>
        <p className="text-[var(--muted)]">
          {KIND_LABEL[selection.kind]} “{selection.name}” no longer exists. It may have been renamed or deleted in the source pane.
        </p>
      </DrawerShell>
    );
  }
  const diags = diagnosticsFor(diagnostics, entity.kind, entity.name);
  const fields = fieldsFor(entity);
  const known = new Set([...fields.map((x) => x.key.split('.')[0]!), 'name', 'type']);
  const nestedKnown = new Set(fields.filter((x) => x.key.includes('.')).map((x) => x.key));
  const other = Object.keys(entity.value).filter((k) => !known.has(k) || (isObj(entity.value[k]) && hasUnknownNested(entity.value[k] as Record<string, unknown>, k, nestedKnown)));
  const opts = typeOptions(entity.kind);
  const type = String(entity.value['type'] ?? '');
  const managed = entity.kind === 'provider' ? chains.managed.get(entity.name) : undefined;
  const readOnly = entity.isAlias || managed !== undefined;
  const groupLink = entity.kind === 'group' ? chains.links.find((l) => l.downstream.kind === 'group' && l.downstream.name === entity.name) : undefined;

  const run = (cmd: Parameters<typeof apply>[0]) => {
    const e = apply(cmd);
    if (e) onToast(e);
    return e;
  };
  const setField = (key: string, v: unknown) =>
    run({ op: 'set', path: [...entity.path, ...key.split('.')], value: v, label: `${entity.name}: ${key}` });

  const nameEditable = entity.kind !== 'subRule';

  return (
    <DrawerShell
      title={entity.name}
      kicker={KIND_LABEL[entity.kind]}
      onClose={closeDrawer}
      onReveal={entity.line ? () => reveal(entity.line!) : undefined}
    >
      {readOnly && (
        <p className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[13px]">
          This item is an alias of another node, so its fields are edited where the anchor is defined. Use the source pane to change it.
        </p>
      )}
      {managed && (
        <p className="mb-4 rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-[13px]">
          The chain compiler manages this provider for “{managed.group}” via {managed.upstream}
          {managed.role === 'chain' ? '. Its clones follow their source nodes, so edit those instead.' : `, as a copy of ${managed.source}.`} Change or remove the
          chain in Outbounds › Chains.
        </p>
      )}
      {entity.anchor && (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-[var(--line)] px-3 py-2 text-[13px] text-[var(--muted)]">
          <Link2 className="mt-0.5 size-4 shrink-0" />
          This item carries the anchor &amp;{entity.anchor}. Edits here change every alias of it.
        </p>
      )}
      {diags.length > 0 && (
        <div className="mb-4">
          <DiagList
            diags={diags}
            onClick={(d) => d.field && select(entity.kind, entity.name, d.field)}
            onFix={(d) => {
              if (!run(d.quickFix!.command)) onToast(`Applied: ${d.quickFix!.label}`);
            }}
          />
        </div>
      )}
      <fieldset disabled={readOnly} className="grid gap-4">
        {nameEditable && (
          <div className="grid gap-1">
            <label className="text-xs text-[var(--muted)]" htmlFor="entity-name">
              <span className="font-mono text-[var(--ink)]">name</span>
              <span className="ml-2">Renaming updates every reference</span>
            </label>
            <CommitInput
              id="entity-name"
              mono
              value={entity.name}
              onCommit={(v) => {
                const to = v.trim();
                if (!to || to === entity.name) return;
                if (!run({ op: 'rename', kind: entity.kind, from: entity.name, to, label: `Rename ${entity.name}` })) {
                  select(entity.kind, to);
                  onToast(`Renamed to ${to}`);
                }
              }}
            />
          </div>
        )}
        {opts && (
          <div className="grid gap-1">
            <label className="text-xs text-[var(--muted)]" htmlFor="entity-type">
              <span className="font-mono text-[var(--ink)]">type</span>
            </label>
            <select id="entity-type" className={inputCls} value={type} onChange={(e) => setField('type', e.target.value)}>
              {!opts.includes(type) && <option value={type}>{type || '(not set)'}</option>}
              {opts.map((o) => (
                <option key={o} value={o}>
                  {o}
                  {entity.kind === 'proxy' && PROXY_TYPES[o] ? ` (${PROXY_TYPES[o]!.label})` : ''}
                </option>
              ))}
            </select>
            {entity.kind === 'proxy' && !PROXY_TYPES[type] && (
              <p className="text-xs text-[var(--muted)]">This protocol has no dedicated form yet; its own keys are listed under Other keys.</p>
            )}
          </div>
        )}
        {entity.kind === 'group' && (
          <div className="grid gap-1">
            <label className="text-xs text-[var(--muted)]" htmlFor="group-chain">
              <span className="font-mono text-[var(--ink)]">dial through</span>
              <span className="ml-2">Chains every member; compiles to provider overrides</span>
            </label>
            <select
              id="group-chain"
              className={inputCls}
              value={groupLink?.upstream ?? ''}
              onChange={(e) => {
                const up = e.target.value || null;
                if (!run({ op: 'chainGroup', group: entity.name, upstream: up, label: up ? `Chain ${entity.name} via ${up}` : `Unchain ${entity.name}` })) {
                  onToast(up ? `${entity.name} now dials through ${up}` : `${entity.name} dials out directly`);
                }
              }}
            >
              <option value="">(direct)</option>
              {policyNames(ir)
                .filter((n) => n !== entity.name && !(asList(entity.value['proxies']).includes(n)))
                .map((n) => (
                  <option key={n}>{n}</option>
                ))}
            </select>
          </div>
        )}
        {fields.map((def) => (
          <Field
            key={def.key}
            def={def}
            value={getIn(entity.value, def.key)}
            merged={entity.mergedKeys.includes(def.key.split('.')[0]!)}
            diags={diags.filter((d) => d.field === def.key)}
            onChange={(v) => setField(def.key, v)}
            policyOptions={policies.filter((p) => p !== entity.name)}
            providerOptions={providerNames}
            subRuleOptions={subRuleNames}
            focus={selection.field === def.key}
          />
        ))}
      </fieldset>
      {other.length > 0 && (
        <div className="mt-6">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--muted)]">Other keys</h3>
          <p className="mb-2 text-xs text-[var(--muted)]">Kept exactly as written. Edit them in the source pane.</p>
          <dl className="divide-y divide-[var(--line)] rounded-md border border-[var(--line)] text-[13px]">
            {other.map((k) => (
              <div key={k} className="flex gap-3 px-3 py-1.5">
                <dt className="w-40 shrink-0 truncate font-mono text-[var(--muted)]">{k}</dt>
                <dd className="min-w-0 flex-1 truncate font-mono" title={display(entity.value[k])}>
                  {display(entity.value[k])}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className="mt-8 border-t border-[var(--line)] pt-4">
        {!confirmDelete ? (
          <Button variant="danger" disabled={readOnly && entity.kind !== 'proxy'} onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-4" /> Delete {KIND_LABEL[entity.kind].toLowerCase()}
          </Button>
        ) : (
          <div className="rounded-md border border-red-500/40 bg-red-500/5 p-3 text-[13px]">
            <p>
              Delete “{entity.name}”?{' '}
              {refs.length > 0
                ? `${refs.length} place${refs.length > 1 ? 's refer' : ' refers'} to it and will show an error until you fix ${refs.length > 1 ? 'them' : 'it'}: ${refs
                    .slice(0, 6)
                    .map((r) => r.where)
                    .join(', ')}${refs.length > 6 ? '…' : ''}.`
                : 'Nothing refers to it.'}{' '}
              Undo brings it back.
            </p>
            <div className="mt-3 flex gap-2">
              <Button
                variant="primary"
                className="bg-red-500 text-white"
                onClick={() => {
                  if (!run({ op: 'deleteEntity', kind: entity.kind, name: entity.name, label: `Delete ${entity.name}` })) {
                    closeDrawer();
                    onToast(`Deleted ${entity.name}`);
                  }
                }}
              >
                Delete
              </Button>
              <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
    </DrawerShell>
  );
}

function DrawerShell({
  title,
  kicker,
  onClose,
  onReveal,
  children,
}: {
  title: string;
  kicker?: string;
  onClose: () => void;
  onReveal?: () => void;
  children: React.ReactNode;
}) {
  return (
    <aside
      aria-label={`${kicker ?? ''} ${title}`}
      className="flex h-full w-full flex-col border-l border-[var(--line)] bg-[var(--panel)] md:w-[420px]"
    >
      <div className="flex items-start gap-2 border-b border-[var(--line)] px-4 py-3">
        <div className="min-w-0 flex-1">
          {kicker && <div className="text-xs text-[var(--muted)]">{kicker}</div>}
          <h2 className="truncate font-mono text-base font-semibold">{title}</h2>
        </div>
        {onReveal && (
          <Button variant="ghost" onClick={onReveal} title="Show in the source pane">
            Source
          </Button>
        )}
        <button className="grid size-8 place-items-center rounded-md hover:bg-[var(--line)]" onClick={onClose} aria-label="Close drawer">
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}

function isObj(v: unknown): boolean {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasUnknownNested(v: Record<string, unknown>, prefix: string, known: Set<string>): boolean {
  const anyKnown = [...known].some((k) => k.startsWith(`${prefix}.`));
  if (!anyKnown) return false;
  return Object.keys(v).some((k) => !known.has(`${prefix}.${k}`));
}

function display(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export { Pill };
