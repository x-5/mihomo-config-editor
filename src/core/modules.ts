/**
 * Mapping of mihomo top-level keys to editor modules, from section 1 of the
 * architecture plan (docs/config.yaml on the Meta branch, mihomo v1.19.x).
 * Keys not listed here are still preserved byte-for-byte; they are shown as
 * "preserved" so the user can see that nothing was dropped.
 */
export type ModuleId =
  | 'inbounds'
  | 'outbounds'
  | 'groups'
  | 'rules'
  | 'dns'
  | 'advanced'
  | 'preserved';

export interface ModuleInfo {
  id: ModuleId;
  label: string;
  /** Phase in which the structured editor for this module lands. */
  phase: 'P1' | 'P2' | 'P3' | 'P4' | '—';
}

export const MODULES: Record<ModuleId, ModuleInfo> = {
  inbounds: { id: 'inbounds', label: 'Inbounds', phase: 'P1' },
  outbounds: { id: 'outbounds', label: 'Outbounds', phase: 'P1' },
  groups: { id: 'groups', label: 'Groups', phase: 'P1' },
  rules: { id: 'rules', label: 'Rules', phase: 'P1' },
  dns: { id: 'dns', label: 'DNS', phase: 'P1' },
  advanced: { id: 'advanced', label: 'Advanced', phase: 'P1' },
  preserved: { id: 'preserved', label: 'Preserved as-is', phase: '—' },
};

const KEY_TO_MODULE: Record<string, ModuleId> = {
  // Inbounds (global ports, auth, LAN access, listeners, TUN)
  port: 'inbounds',
  'socks-port': 'inbounds',
  'mixed-port': 'inbounds',
  'redir-port': 'inbounds',
  'tproxy-port': 'inbounds',
  'allow-lan': 'inbounds',
  'bind-address': 'inbounds',
  authentication: 'inbounds',
  'skip-auth-prefixes': 'inbounds',
  'lan-allowed-ips': 'inbounds',
  'lan-disallowed-ips': 'inbounds',
  listeners: 'inbounds',
  tun: 'inbounds',
  // Outbounds
  proxies: 'outbounds',
  'proxy-providers': 'outbounds',
  // Groups
  'proxy-groups': 'groups',
  // Rules
  rules: 'rules',
  'sub-rules': 'rules',
  'rule-providers': 'rules',
  // DNS
  dns: 'dns',
  hosts: 'dns',
  // Advanced (schema-aware YAML panels)
  mode: 'advanced',
  'log-level': 'advanced',
  ipv6: 'advanced',
  'find-process-mode': 'advanced',
  'geox-url': 'advanced',
  'geo-auto-update': 'advanced',
  'geo-update-interval': 'advanced',
  'geodata-mode': 'advanced',
  'geodata-loader': 'advanced',
  'geosite-matcher': 'advanced',
  tls: 'advanced',
  'external-controller': 'advanced',
  'external-controller-tls': 'advanced',
  'external-controller-cors': 'advanced',
  'external-controller-unix': 'advanced',
  'external-controller-pipe': 'advanced',
  'external-controller-routing-mark': 'advanced',
  'external-ui': 'advanced',
  'external-ui-name': 'advanced',
  'external-ui-url': 'advanced',
  'external-doh-server': 'advanced',
  secret: 'advanced',
  experimental: 'advanced',
  profile: 'advanced',
  sniffer: 'advanced',
  tunnels: 'advanced',
  ntp: 'advanced',
  'tcp-concurrent': 'advanced',
  'unified-delay': 'advanced',
  'interface-name': 'advanced',
  'routing-mark': 'advanced',
  'disable-keep-alive': 'advanced',
  'keep-alive-idle': 'advanced',
  'keep-alive-interval': 'advanced',
  'global-client-fingerprint': 'advanced',
  'global-ua': 'advanced',
  'etag-support': 'advanced',
};

export function moduleForKey(key: string): ModuleId {
  return KEY_TO_MODULE[key] ?? 'preserved';
}

export function isKnownKey(key: string): boolean {
  return key in KEY_TO_MODULE;
}
