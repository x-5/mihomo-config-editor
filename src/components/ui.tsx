import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Eye, EyeOff, Info, Plus, Wrench, X } from 'lucide-react';
import type { FieldDef } from '../core/schema';
import type { Diagnostic } from '../core/diagnostics';
import { cn } from '../lib/cn';

export const inputCls =
  'h-8 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 text-[13px] outline-none focus:border-accent';

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  className,
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
  title?: string;
  className?: string;
  type?: 'button' | 'submit';
}) {
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium disabled:opacity-40',
        variant === 'primary' && 'bg-accent text-accent-ink hover:brightness-110',
        variant === 'danger' && 'text-red-500 hover:bg-red-500/10',
        variant === 'ghost' && 'text-[var(--muted)] hover:text-[var(--ink)]',
        variant === 'default' && 'border border-[var(--line)] hover:bg-[var(--line)]/50',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function SectionCard({ title, actions, children, subtitle }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)]" aria-label={title}>
      <div className="flex flex-wrap items-center gap-3 border-b border-[var(--line)] px-4 py-3">
        <h2 className="font-medium">{title}</h2>
        {subtitle && <span className="text-xs text-[var(--muted)]">{subtitle}</span>}
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </div>
      {children}
    </section>
  );
}

export function DiagIcon({ diags }: { diags: Diagnostic[] }) {
  if (diags.some((d) => d.severity === 'error')) return <AlertCircle className="size-4 shrink-0 text-red-500" aria-label="Has errors" />;
  if (diags.some((d) => d.severity === 'warning')) return <AlertTriangle className="size-4 shrink-0 text-amber-500" aria-label="Has warnings" />;
  if (diags.length) return <Info className="size-4 shrink-0 text-sky-500" aria-label="Has notices" />;
  return null;
}

export function SeverityIcon({ severity }: { severity: Diagnostic['severity'] }) {
  if (severity === 'error') return <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-500" aria-label="Error" />;
  if (severity === 'warning') return <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-label="Warning" />;
  return <Info className="mt-0.5 size-4 shrink-0 text-sky-500" aria-label="Notice" />;
}

export function DiagList({ diags, onClick, onFix }: { diags: Diagnostic[]; onClick?: (d: Diagnostic) => void; onFix?: (d: Diagnostic) => void }) {
  if (!diags.length) return null;
  return (
    <ul className="space-y-1">
      {diags.map((d, i) => (
        <li key={i} className="flex items-start gap-1">
          <button
            className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-[var(--line)]/40"
            onClick={() => onClick?.(d)}
          >
            <SeverityIcon severity={d.severity} />
            <span className="font-mono text-xs text-[var(--muted)]">{d.code}</span>
            <span className="flex-1">{d.message}</span>
          </button>
          {d.quickFix && onFix && (
            <Button className="h-7 shrink-0 px-2 text-xs" onClick={() => onFix(d)} title="Apply this fix (undo brings it back)">
              <Wrench className="size-3.5" /> {d.quickFix.label}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Text input that commits on Enter or blur, so typing makes one undo step. */
export function CommitInput({
  value,
  onCommit,
  type = 'text',
  placeholder,
  id,
  autoFocus,
  className,
  mono,
}: {
  value: string;
  onCommit: (v: string) => void;
  type?: string;
  placeholder?: string;
  id?: string;
  autoFocus?: boolean;
  className?: string;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      id={id}
      type={type}
      autoFocus={autoFocus}
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (draft !== value) onCommit(draft);
        } else if (e.key === 'Escape') setDraft(value);
      }}
      className={cn(inputCls, mono && 'font-mono', className)}
    />
  );
}

export interface FieldProps {
  def: FieldDef;
  value: unknown;
  /** Value comes from a <<: merge key: editing writes a local override. */
  merged?: boolean;
  diags: Diagnostic[];
  onChange: (v: unknown) => void;
  policyOptions: string[];
  providerOptions: string[];
  subRuleOptions: string[];
  focus?: boolean;
}

export function Field(props: FieldProps) {
  const { def, merged, diags } = props;
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (props.focus) {
      ref.current?.scrollIntoView({ block: 'center' });
      ref.current?.querySelector<HTMLElement>('input,select,textarea,button')?.focus();
    }
  }, [props.focus]);
  const err = diags.find((d) => d.severity === 'error');
  const wrn = diags.find((d) => d.severity === 'warning');
  return (
    <div ref={ref} className={cn('grid gap-1', props.focus && 'rounded-md ring-2 ring-accent/60 ring-offset-4 ring-offset-[var(--panel)]')}>
      <label htmlFor={id} className="flex items-center gap-2 text-xs text-[var(--muted)]">
        <span className="font-mono text-[var(--ink)]">{def.label ?? def.key}</span>
        {def.required && <span className="text-red-500">required</span>}
        {merged && (
          <span className="rounded bg-[var(--line)] px-1.5 text-[10px]" title="Inherited through <<: merge. Editing writes a local override on this item only.">
            inherited
          </span>
        )}
      </label>
      <FieldControl {...props} id={id} />
      {(err || wrn) && <p className={cn('text-xs', err ? 'text-red-500' : 'text-amber-500')}>{(err ?? wrn)!.message}</p>}
      {!err && !wrn && def.help && <p className="text-xs text-[var(--muted)]">{def.help}</p>}
    </div>
  );
}

function FieldControl({ def, value, onChange, policyOptions, providerOptions, subRuleOptions, id }: FieldProps & { id: string }) {
  const str = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  switch (def.kind) {
    case 'bool':
      return (
        <select
          id={id}
          className={inputCls}
          value={value === true ? 'true' : value === false ? 'false' : ''}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
        >
          <option value="">(not set)</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      );
    case 'enum': {
      const opts = def.options ?? [];
      return (
        <select id={id} className={inputCls} value={str} onChange={(e) => onChange(e.target.value === '' ? undefined : coerceEnum(e.target.value, value))}>
          <option value="">(not set)</option>
          {str && !opts.includes(str) && <option value={str}>{str} (unknown)</option>}
          {opts.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    case 'int':
    case 'port':
      return (
        <CommitInput
          id={id}
          value={str}
          placeholder={def.placeholder}
          mono
          onCommit={(v) => {
            const t = v.trim();
            if (t === '') return onChange(undefined);
            onChange(/^-?\d+$/.test(t) ? Number(t) : t);
          }}
        />
      );
    case 'ports':
      return (
        <CommitInput
          id={id}
          value={str}
          mono
          placeholder={def.placeholder ?? '7890 or 200,204,401-429'}
          onCommit={(v) => {
            const t = v.trim();
            if (t === '') return onChange(undefined);
            onChange(/^\d+$/.test(t) ? Number(t) : t);
          }}
        />
      );
    case 'secret':
      return <SecretInput id={id} value={str} onCommit={(v) => onChange(v === '' ? undefined : v)} />;
    case 'uuid':
      return (
        <div className="flex gap-2">
          <CommitInput id={id} value={str} mono onCommit={(v) => onChange(v.trim() === '' ? undefined : v.trim())} />
          <Button title="Generate a random UUID" onClick={() => onChange(crypto.randomUUID())}>
            New
          </Button>
        </div>
      );
    case 'list':
      return <ListInput id={id} value={Array.isArray(value) ? value.map(String) : value === undefined ? [] : [str]} onCommit={(v) => onChange(v.length ? v : undefined)} />;
    case 'policy':
    case 'subrule': {
      const opts = def.kind === 'policy' ? policyOptions : subRuleOptions;
      return (
        <select id={id} className={inputCls} value={str} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
          <option value="">(not set)</option>
          {str && !opts.includes(str) && <option value={str}>{str} (missing)</option>}
          {opts.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    case 'policies':
      return <MemberPicker value={Array.isArray(value) ? value.map(String) : []} options={policyOptions} onChange={(v) => onChange(v.length ? v : undefined)} />;
    case 'providers':
      return <MemberPicker value={Array.isArray(value) ? value.map(String) : []} options={providerOptions} onChange={(v) => onChange(v.length ? v : undefined)} />;
    case 'regex':
    case 'string':
    default:
      return <CommitInput id={id} value={str} mono={def.kind === 'regex'} placeholder={def.placeholder} onCommit={(v) => onChange(v === '' ? undefined : v)} />;
  }
}

function coerceEnum(v: string, prev: unknown): unknown {
  if (typeof prev === 'number' || /^\d+$/.test(v)) return /^\d+$/.test(v) ? Number(v) : v;
  return v;
}

function SecretInput({ value, onCommit, id }: { value: string; onCommit: (v: string) => void; id: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex gap-2">
      <CommitInput id={id} type={show ? 'text' : 'password'} value={value} mono onCommit={onCommit} />
      <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md border border-[var(--line)]" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide' : 'Show'}>
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

function ListInput({ value, onCommit, id }: { value: string[]; onCommit: (v: string[]) => void; id: string }) {
  const joined = value.join('\n');
  const [draft, setDraft] = useState(joined);
  useEffect(() => setDraft(joined), [joined]);
  return (
    <textarea
      id={id}
      rows={Math.min(8, Math.max(2, value.length + 1))}
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft === joined) return;
        onCommit(draft.split('\n').map((s) => s.trim()).filter(Boolean));
      }}
      placeholder="One per line"
      className="w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 font-mono text-[13px] outline-none focus:border-accent"
    />
  );
}

/** Ordered member list with add, remove and reorder. */
export function MemberPicker({ value, options, onChange }: { value: string[]; options: string[]; onChange: (v: string[]) => void }) {
  const [adding, setAdding] = useState('');
  const available = options.filter((o) => !value.includes(o));
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="rounded-md border border-[var(--line)]">
      <ol className="divide-y divide-[var(--line)]">
        {value.map((m, i) => (
          <li key={`${m}-${i}`} className="flex items-center gap-2 px-2 py-1">
            <span className="w-5 text-right text-xs tabular-nums text-[var(--muted)]">{i + 1}</span>
            <span className={cn('flex-1 truncate font-mono text-[13px]', !options.includes(m) && 'text-red-500')} title={!options.includes(m) ? 'Does not exist' : undefined}>
              {m}
            </span>
            <IconBtn label={`Move ${m} up`} disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="size-3.5" />
            </IconBtn>
            <IconBtn label={`Move ${m} down`} disabled={i === value.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="size-3.5" />
            </IconBtn>
            <IconBtn label={`Remove ${m}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <X className="size-3.5" />
            </IconBtn>
          </li>
        ))}
        {value.length === 0 && <li className="px-2 py-1.5 text-xs text-[var(--muted)]">None</li>}
      </ol>
      <div className="flex gap-2 border-t border-[var(--line)] p-1.5">
        <select className={inputCls} value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Member to add">
          <option value="">Add…</option>
          {available.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <Button
          disabled={!adding}
          onClick={() => {
            onChange([...value, adding]);
            setAdding('');
          }}
        >
          <Plus className="size-3.5" /> Add
        </Button>
      </div>
    </div>
  );
}

export function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-6 place-items-center rounded text-[var(--muted)] hover:bg-[var(--line)] hover:text-[var(--ink)] disabled:opacity-30"
    >
      {children}
    </button>
  );
}

export function Pill({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'accent' | 'red' | 'amber' }) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs',
        tone === 'muted' && 'bg-[var(--line)] text-[var(--muted)]',
        tone === 'accent' && 'bg-accent/15 text-[var(--ink)]',
        tone === 'red' && 'bg-red-500/15 text-red-500',
        tone === 'amber' && 'bg-amber-500/15 text-amber-500',
      )}
    >
      {children}
    </span>
  );
}
