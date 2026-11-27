import { useMemo, useState } from 'react';
import { ArrowRight, Link2, Plus, Unlink } from 'lucide-react';
import { useEditor } from '../state/store';
import type { ChainLink } from '../core/chains';
import { Button, IconBtn, Pill, SectionCard, inputCls } from '../components/ui';
import { cn } from '../lib/cn';

const SCENARIO_HELP: Record<ChainLink['scenario'], string> = {
  A: 'dialer-proxy on the node',
  B1: 'override.dialer-proxy on its providers',
  B2: 'generated inline provider with clones',
  'B1+B2': 'provider override plus generated clones',
  provider: 'override on a provider',
};

/** List and edit chain links (plan section 2, P2). */
export function ChainsPanel({ onToast }: { onToast: (m: string) => void }) {
  const { ir, chains, apply, select } = useEditor();
  const [down, setDown] = useState('');
  const [up, setUp] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const run = (cmd: Parameters<typeof apply>[0]) => {
    const e = apply(cmd);
    if (e) onToast(e);
    return e;
  };
  const downstreams = useMemo(
    () => [
      ...ir.proxies.map((p) => ({ key: `proxy:${p.name}`, label: p.name, kind: 'proxy' as const })),
      ...ir.groups.map((g) => ({ key: `group:${g.name}`, label: g.name, kind: 'group' as const })),
    ],
    [ir],
  );
  const upstreams = useMemo(() => [...ir.proxies.map((p) => p.name), ...ir.groups.map((g) => g.name)], [ir]);
  const [dk, dn] = down ? [down.slice(0, down.indexOf(':')), down.slice(down.indexOf(':') + 1)] : ['', ''];
  const existing = dk === 'proxy' ? (ir.proxies.find((p) => p.name === dn)?.value['dialer-proxy'] as string | undefined) : undefined;

  const doChain = () => {
    if (!dn || !up) return;
    if (dk === 'proxy' && existing && existing !== up && confirm !== down) {
      setConfirm(down);
      return;
    }
    const err = dk === 'proxy' ? run({ op: 'chainNode', node: dn, upstream: up, label: `Chain ${dn} via ${up}` }) : run({ op: 'chainGroup', group: dn, upstream: up, label: `Chain ${dn} via ${up}` });
    if (!err) {
      onToast(`${dn} now dials through ${up}`);
      setDown('');
      setUp('');
      setConfirm(null);
    }
  };

  const unchain = (l: ChainLink) => {
    if (l.downstream.kind === 'proxy') run({ op: 'chainNode', node: l.downstream.name, upstream: null, label: `Unchain ${l.downstream.name}` });
    else if (l.downstream.kind === 'group') run({ op: 'chainGroup', group: l.downstream.name, upstream: null, label: `Unchain ${l.downstream.name}` });
    else {
      const pr = ir.providers.find((p) => p.name === l.downstream.name);
      if (pr) run({ op: 'set', path: [...pr.path, 'override', 'dialer-proxy'], value: undefined, label: `Unchain ${pr.name}` });
    }
  };

  return (
    <SectionCard title="Chains" subtitle="Traffic leaving the left side is dialed through the right side. Groups compile to provider overrides, never to relay.">
      <form
        className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          doChain();
        }}
      >
        <select className={cn(inputCls, 'w-56')} value={down} onChange={(e) => (setDown(e.target.value), setConfirm(null))} aria-label="Downstream">
          <option value="">Proxy or group…</option>
          <optgroup label="Proxies">
            {downstreams.filter((d) => d.kind === 'proxy').map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Groups">
            {downstreams.filter((d) => d.kind === 'group').map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </optgroup>
        </select>
        <span className="text-[var(--muted)]">dials through</span>
        <select className={cn(inputCls, 'w-56')} value={up} onChange={(e) => (setUp(e.target.value), setConfirm(null))} aria-label="Upstream">
          <option value="">Upstream…</option>
          {upstreams.filter((u) => u !== dn).map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
        <Button type="submit" variant="primary" disabled={!dn || !up} className="ml-auto">
          <Link2 className="size-4" /> {confirm ? `Replace ${existing}` : 'Chain'}
        </Button>
        {confirm && (
          <p className="w-full text-xs text-amber-500">
            {dn} already dials through {existing}. Press the button again to replace it.
          </p>
        )}
      </form>
      {chains.links.length === 0 ? (
        <p className="px-4 py-3 text-[var(--muted)]">No chains. Everything dials out directly.</p>
      ) : (
        <ul className="divide-y divide-[var(--line)]">
          {chains.links.map((l) => (
            <li key={`${l.downstream.kind}:${l.downstream.name}`} className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px]">
              <Pill>{l.downstream.kind}</Pill>
              <button
                className="font-mono hover:underline"
                onClick={() => select(l.downstream.kind === 'proxy' ? 'proxy' : l.downstream.kind === 'group' ? 'group' : 'provider', l.downstream.name)}
              >
                {l.downstream.name}
              </button>
              <ArrowRight className="size-4 text-[var(--muted)]" aria-label="dials through" />
              <span className="font-mono font-medium">{l.upstream}</span>
              <span className="text-xs text-[var(--muted)]" title={SCENARIO_HELP[l.scenario]}>
                {l.scenario === 'provider' ? 'provider override' : `scenario ${l.scenario}: ${SCENARIO_HELP[l.scenario]}`}
              </span>
              {l.managed.length > 0 && <span className="font-mono text-xs text-[var(--muted)]">owns {l.managed.join(', ')}</span>}
              <span className="ml-auto">
                <IconBtn label={`Remove chain of ${l.downstream.name}`} onClick={() => unchain(l)}>
                  <Unlink className="size-3.5" />
                </IconBtn>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="flex items-center gap-1.5 border-t border-[var(--line)] px-4 py-2 text-xs text-[var(--muted)]">
        <Plus className="size-3" /> Chaining a group never edits other groups: shared providers are copied, and inline nodes are cloned into a provider the editor manages.
      </p>
    </SectionCard>
  );
}
