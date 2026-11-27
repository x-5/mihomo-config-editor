import { useMemo } from 'react';
import { useEditor } from '../state/store';
import { BUILTINS } from '../core/rules';
import { asList, policyNames } from '../core/ir';
import { GLOBAL_INBOUND_FIELDS, PROXY_TYPES } from '../core/schema';
import { EntityTable, uniqueName } from '../components/EntityTable';
import { Field, Pill, SectionCard } from '../components/ui';
import { ChainsPanel } from './ChainsPanel';

type Toast = (msg: string) => void;

function useRun(onToast: Toast) {
  const apply = useEditor((s) => s.apply);
  return (cmd: Parameters<typeof apply>[0]) => {
    const e = apply(cmd);
    if (e) onToast(e);
    return e;
  };
}

function Page({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-[var(--muted)]">{intro}</p>
      </header>
      {children}
    </div>
  );
}

const mono = (s: unknown) => <span className="font-mono">{s === undefined ? '' : String(s)}</span>;

// ---------------------------------------------------------------- inbounds

export function InboundsView({ onToast }: { onToast: Toast }) {
  const { ir, diagnostics, select } = useEditor();
  const run = useRun(onToast);
  const taken = ir.listeners.map((l) => l.name);
  const usedPorts = new Set<number>([
    ...ir.listeners.map((l) => Number(l.value['port'])),
    ...['port', 'socks-port', 'mixed-port', 'redir-port', 'tproxy-port'].map((k) => Number(ir.global[k])),
  ]);
  let port = 10808;
  while (usedPorts.has(port)) port++;
  return (
    <Page title="Inbounds" intro="Global ports and access control, plus named listeners with their own routing.">
      <SectionCard title="Global inbound" subtitle="Ports share one collision space with listeners, external-controller and dns.listen">
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          {GLOBAL_INBOUND_FIELDS.map((def) => (
            <Field
              key={def.key}
              def={def}
              value={ir.global[def.key]}
              diags={diagnostics.filter((d) => d.ref?.kind === 'global' && d.field === def.key)}
              onChange={(v) => run({ op: 'set', path: [def.key], value: v, label: `Set ${def.key}` })}
              policyOptions={[]}
              providerOptions={[]}
              subRuleOptions={[]}
            />
          ))}
        </div>
      </SectionCard>
      <EntityTable
        title="Listeners"
        kind="listener"
        rows={ir.listeners}
        empty="No listeners. The global ports above are the only inbounds."
        onAdd={() => {
          const name = uniqueName('socks-in', taken);
          if (!run({ op: 'addEntity', kind: 'listener', value: { name, type: 'socks', port, listen: '127.0.0.1', udp: true }, label: `Add listener ${name}` })) {
            select('listener', name);
          }
        }}
        columns={[
          { label: 'Type', cell: (e) => <Pill>{String(e.value['type'] ?? '?')}</Pill>, text: (e) => String(e.value['type'] ?? '') },
          { label: 'Listen', cell: (e) => mono(`${e.value['listen'] ?? '0.0.0.0'}:${e.value['port'] ?? ''}`) },
          {
            label: 'Routing',
            cell: (e) =>
              e.value['proxy'] ? (
                <span>
                  proxy <span className="font-mono">{String(e.value['proxy'])}</span>
                </span>
              ) : e.value['rule'] ? (
                <span>
                  sub-rule <span className="font-mono">{String(e.value['rule'])}</span>
                </span>
              ) : (
                <span className="text-[var(--muted)]">global rules</span>
              ),
          },
        ]}
      />
    </Page>
  );
}

// --------------------------------------------------------------- outbounds

export function OutboundsView({ onToast }: { onToast: Toast }) {
  const { ir, select, chains } = useEditor();
  const run = useRun(onToast);
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of ir.groups) for (const x of asList(g.value['proxies'])) m.set(x, (m.get(x) ?? 0) + 1);
    for (const r of [...ir.rules, ...ir.subRules.flatMap((s) => s.rules)]) {
      const t = r.parsed.target?.text;
      if (t) m.set(t, (m.get(t) ?? 0) + 1);
    }
    return m;
  }, [ir]);
  return (
    <Page title="Outbounds" intro="Proxy nodes, the providers that supply more of them, and the chains that dial one through another.">
      <EntityTable
        title="Proxies"
        kind="proxy"
        rows={ir.proxies}
        empty="No proxies defined in this file."
        onAdd={() => {
          const name = uniqueName('new-proxy', [...policyNames(ir), ...BUILTINS]);
          if (!run({ op: 'addEntity', kind: 'proxy', value: { name, type: 'ss', server: 'example.com', port: 8388, cipher: 'aes-128-gcm', password: 'change-me', udp: true }, label: `Add proxy ${name}` })) {
            select('proxy', name);
          }
        }}
        columns={[
          {
            label: 'Type',
            cell: (e) => <Pill tone={PROXY_TYPES[String(e.value['type'])] ? 'accent' : 'muted'}>{String(e.value['type'] ?? '?')}</Pill>,
            text: (e) => String(e.value['type'] ?? ''),
          },
          {
            label: 'Server',
            cell: (e) => mono(e.value['server'] !== undefined ? `${e.value['server']}:${e.value['port'] ?? ''}` : ''),
            text: (e) => String(e.value['server'] ?? ''),
            className: 'max-w-64 truncate',
          },
          { label: 'UDP', cell: (e) => (e.value['udp'] === true ? 'yes' : '') },
          { label: 'Chain', cell: (e) => (e.value['dialer-proxy'] ? mono(`via ${e.value['dialer-proxy']}`) : '') },
          { label: 'Used by', cell: (e) => <span className="tabular-nums">{usage.get(e.name) ?? 0}</span>, className: 'text-right' },
        ]}
      />
      <ChainsPanel onToast={onToast} />
      <EntityTable
        title="Proxy providers"
        kind="provider"
        rows={ir.providers}
        empty="No proxy providers."
        onAdd={() => {
          const name = uniqueName('provider', ir.providers.map((p) => p.name));
          if (
            !run({
              op: 'addEntity',
              kind: 'provider',
              name,
              value: { type: 'http', url: 'https://example.com/sub.yaml', path: `./proxy_providers/${name}.yaml`, interval: 3600, 'health-check': { enable: true, url: 'https://cp.cloudflare.com/generate_204', interval: 300 } },
              label: `Add provider ${name}`,
            })
          ) {
            select('provider', name);
          }
        }}
        columns={[
          {
            label: 'Type',
            cell: (e) => (
              <span className="flex gap-1">
                <Pill>{String(e.value['type'] ?? '?')}</Pill>
                {chains.managed.has(e.name) && <Pill tone="accent">managed</Pill>}
              </span>
            ),
          },
          {
            label: 'Source',
            cell: (e) =>
              mono(e.value['type'] === 'inline' ? `${Array.isArray(e.value['payload']) ? e.value['payload'].length : 0} inline nodes` : (e.value['url'] ?? e.value['path'] ?? '')),
            className: 'max-w-72 truncate',
          },
          { label: 'Used by', cell: (e) => ir.groups.filter((g) => asList(g.value['use']).includes(e.name)).length, className: 'text-right tabular-nums' },
        ]}
      />
    </Page>
  );
}

// ------------------------------------------------------------------ groups

export function GroupsView({ onToast }: { onToast: Toast }) {
  const { ir, select } = useEditor();
  const run = useRun(onToast);
  return (
    <Page title="Groups" intro="Policy groups pick a member by hand (select) or by health checks. Members can be proxies, other groups or built-ins.">
      <EntityTable
        title="Proxy groups"
        kind="group"
        rows={ir.groups}
        empty="No proxy groups."
        onAdd={() => {
          const name = uniqueName('New Group', [...policyNames(ir), ...BUILTINS]);
          const first = ir.proxies[0]?.name;
          if (!run({ op: 'addEntity', kind: 'group', value: { name, type: 'select', proxies: first ? [first, 'DIRECT'] : ['DIRECT'] }, label: `Add group ${name}` })) {
            select('group', name);
          }
        }}
        columns={[
          { label: 'Type', cell: (e) => <Pill>{String(e.value['type'] ?? '?')}</Pill>, text: (e) => String(e.value['type'] ?? '') },
          {
            label: 'Members',
            cell: (e) => {
              const ps = asList(e.value['proxies']);
              return (
                <span className="font-mono text-xs" title={ps.join(', ')}>
                  {ps.slice(0, 4).join(', ')}
                  {ps.length > 4 ? ` +${ps.length - 4}` : ''}
                </span>
              );
            },
            text: (e) => asList(e.value['proxies']).join(' '),
            className: 'max-w-72 truncate',
          },
          {
            label: 'Providers',
            cell: (e) => {
              const u = asList(e.value['use']);
              const inc = ['include-all', 'include-all-proxies', 'include-all-providers'].filter((k) => e.value[k] === true);
              return <span className="font-mono text-xs">{[...u, ...inc].join(', ')}</span>;
            },
          },
          { label: 'Filter', cell: (e) => mono(e.value['filter'] ?? ''), className: 'max-w-40 truncate' },
        ]}
      />
    </Page>
  );
}
