/**
 * Field schemas for the structured editors (plan section 1, P1 scope).
 * Each entity type lists the fields its drawer edits; any other key on the
 * entity is shown read-only as "other keys" and is never rewritten.
 */

export type FieldKind =
  | 'string'
  | 'secret'
  | 'int'
  | 'port'
  | 'ports'
  | 'bool'
  | 'enum'
  | 'list'
  | 'uuid'
  | 'regex'
  | 'policy'
  | 'policies'
  | 'providers'
  | 'subrule';

export interface FieldDef {
  /** Dotted path inside the entity, e.g. reality-opts.public-key. */
  key: string;
  kind: FieldKind;
  label?: string;
  options?: readonly string[];
  required?: boolean;
  help?: string;
  placeholder?: string;
}

const f = (key: string, kind: FieldKind, extra: Partial<FieldDef> = {}): FieldDef => ({ key, kind, ...extra });

// ------------------------------------------------------------------ proxies

export const SS_CIPHERS = [
  'aes-128-gcm',
  'aes-192-gcm',
  'aes-256-gcm',
  'aes-128-cfb',
  'aes-192-cfb',
  'aes-256-cfb',
  'aes-128-ctr',
  'aes-192-ctr',
  'aes-256-ctr',
  'rc4-md5',
  'chacha20-ietf',
  'xchacha20',
  'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'none',
] as const;

const FINGERPRINTS = ['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random'] as const;
const NETWORKS = ['tcp', 'ws', 'http', 'h2', 'grpc', 'xhttp'] as const;

const COMMON_HEAD = [f('server', 'string', { required: true }), f('port', 'port', { required: true })];
const COMMON_TAIL = [
  f('udp', 'bool'),
  f('tfo', 'bool', { label: 'TCP fast open' }),
  f('ip-version', 'enum', { options: ['dual', 'ipv4', 'ipv6', 'ipv4-prefer', 'ipv6-prefer'] }),
  f('interface-name', 'string'),
  f('dialer-proxy', 'policy', { label: 'dialer-proxy (dial through)', help: 'Traffic from this node is dialed through the chosen proxy or group.' }),
];
const TLS = [
  f('skip-cert-verify', 'bool'),
  f('client-fingerprint', 'enum', { options: FINGERPRINTS }),
  f('alpn', 'list'),
];

export const PROXY_TYPES: Record<string, { label: string; fields: FieldDef[] }> = {
  ss: {
    label: 'Shadowsocks',
    fields: [
      ...COMMON_HEAD,
      f('cipher', 'enum', { options: SS_CIPHERS, required: true }),
      f('password', 'secret', { required: true, help: 'SS-2022 ciphers need a base64 key of 16 or 32 bytes.' }),
      f('udp-over-tcp', 'bool'),
      f('plugin', 'enum', { options: ['obfs', 'v2ray-plugin', 'shadow-tls', 'restls', 'kcptun', 'gost-plugin'] }),
      ...COMMON_TAIL,
    ],
  },
  vmess: {
    label: 'VMess',
    fields: [
      ...COMMON_HEAD,
      f('uuid', 'uuid', { required: true }),
      f('alterId', 'int', { required: true, placeholder: '0' }),
      f('cipher', 'enum', { options: ['auto', 'none', 'zero', 'aes-128-gcm', 'chacha20-poly1305'], required: true }),
      f('tls', 'bool'),
      f('servername', 'string'),
      f('network', 'enum', { options: NETWORKS }),
      ...TLS,
      ...COMMON_TAIL,
    ],
  },
  vless: {
    label: 'VLESS',
    fields: [
      ...COMMON_HEAD,
      f('uuid', 'uuid', { required: true }),
      f('flow', 'enum', { options: ['xtls-rprx-vision'] }),
      f('tls', 'bool'),
      f('servername', 'string'),
      f('network', 'enum', { options: NETWORKS }),
      f('reality-opts.public-key', 'string', { label: 'REALITY public-key', help: 'Required when REALITY is used.' }),
      f('reality-opts.short-id', 'string', { label: 'REALITY short-id' }),
      f('packet-encoding', 'enum', { options: ['xudp', 'packetaddr'] }),
      ...TLS,
      ...COMMON_TAIL,
    ],
  },
  trojan: {
    label: 'Trojan',
    fields: [
      ...COMMON_HEAD,
      f('password', 'secret', { required: true }),
      f('sni', 'string'),
      f('network', 'enum', { options: ['tcp', 'ws', 'grpc'] }),
      ...TLS,
      ...COMMON_TAIL,
    ],
  },
  hysteria2: {
    label: 'Hysteria2',
    fields: [
      ...COMMON_HEAD,
      f('ports', 'ports', { help: 'Port hopping, e.g. 443,8443-8500' }),
      f('password', 'secret', { required: true }),
      f('up', 'string', { placeholder: '30 Mbps' }),
      f('down', 'string', { placeholder: '200 Mbps' }),
      f('obfs', 'enum', { options: ['salamander'] }),
      f('obfs-password', 'secret'),
      f('sni', 'string'),
      ...TLS,
      ...COMMON_TAIL,
    ],
  },
  tuic: {
    label: 'TUIC',
    fields: [
      ...COMMON_HEAD,
      f('uuid', 'uuid', { help: 'TUIC v5 needs uuid and password; v4 uses token.' }),
      f('password', 'secret'),
      f('token', 'secret'),
      f('congestion-controller', 'enum', { options: ['cubic', 'new_reno', 'bbr'] }),
      f('udp-relay-mode', 'enum', { options: ['native', 'quic'] }),
      f('reduce-rtt', 'bool'),
      f('sni', 'string'),
      ...TLS,
      ...COMMON_TAIL,
    ],
  },
  wireguard: {
    label: 'WireGuard',
    fields: [
      ...COMMON_HEAD,
      f('ip', 'string', { placeholder: '172.16.0.2' }),
      f('ipv6', 'string'),
      f('private-key', 'secret', { required: true }),
      f('public-key', 'string', { help: 'Required unless peers are listed.' }),
      f('pre-shared-key', 'secret'),
      f('mtu', 'int'),
      f('allowed-ips', 'list'),
      ...COMMON_TAIL,
    ],
  },
  socks5: {
    label: 'SOCKS5',
    fields: [...COMMON_HEAD, f('username', 'string'), f('password', 'secret'), f('tls', 'bool'), f('skip-cert-verify', 'bool'), ...COMMON_TAIL],
  },
  http: {
    label: 'HTTP',
    fields: [
      ...COMMON_HEAD,
      f('username', 'string'),
      f('password', 'secret'),
      f('tls', 'bool'),
      f('sni', 'string'),
      f('skip-cert-verify', 'bool'),
      ...COMMON_TAIL.filter((x) => x.key !== 'udp'),
    ],
  },
  snell: {
    label: 'Snell',
    fields: [...COMMON_HEAD, f('psk', 'secret', { required: true }), f('version', 'enum', { options: ['1', '2', '3'] }), ...COMMON_TAIL],
  },
};

/** Generic fields for proxy types without a dedicated P1 form. */
export const GENERIC_PROXY_FIELDS: FieldDef[] = [...COMMON_HEAD, ...COMMON_TAIL];

export function proxyFields(type: string): FieldDef[] {
  return PROXY_TYPES[type]?.fields ?? GENERIC_PROXY_FIELDS;
}

/** Fields that are required for a proxy type, including conditional ones. */
export function requiredProxyFields(p: Record<string, unknown>): string[] {
  const type = String(p['type'] ?? '');
  const req = (PROXY_TYPES[type]?.fields ?? []).filter((x) => x.required).map((x) => x.key);
  if (type === 'vless' && p['reality-opts'] !== undefined) req.push('reality-opts.public-key');
  if (type === 'tuic' && p['token'] === undefined) req.push('uuid', 'password');
  if (type === 'wireguard' && p['peers'] === undefined) req.push('public-key');
  return [...new Set(req)];
}

// ---------------------------------------------------------------- listeners

export const LISTENER_TYPES = [
  'socks',
  'http',
  'mixed',
  'redir',
  'tproxy',
  'shadowsocks',
  'snell',
  'vmess',
  'vless',
  'trojan',
  'tuic',
  'hysteria2',
  'hysteria2-realm',
  'anytls',
  'mieru',
  'sudoku',
  'shadowquic',
  'trusttunnel',
  'tunnel',
  'tun',
] as const;

const LISTENER_COMMON = [
  f('port', 'ports', { required: true, help: 'A port, or a list such as 200,204,401-429' }),
  f('listen', 'string', { placeholder: '0.0.0.0' }),
  f('udp', 'bool'),
  f('proxy', 'policy', { help: 'Send everything from this inbound to one proxy or group, skipping rules.' }),
  f('rule', 'subrule', { help: 'Route with a sub-rule set. A missing name silently falls back to global rules.' }),
];

export function listenerFields(type: string): FieldDef[] {
  const extra: FieldDef[] = [];
  if (type === 'shadowsocks') extra.push(f('cipher', 'enum', { options: SS_CIPHERS, required: true }), f('password', 'secret', { required: true }));
  if (type === 'tunnel') extra.push(f('target', 'string', { required: true, placeholder: 'host:port' }), f('network', 'list'));
  if (type === 'snell') extra.push(f('psk', 'secret', { required: true }));
  if (type === 'tproxy' || type === 'redir') extra.push();
  if (type === 'tun') return [f('stack', 'enum', { options: ['system', 'gvisor', 'mixed'] }), f('proxy', 'policy'), f('rule', 'subrule')];
  return [...LISTENER_COMMON, ...extra];
}

// ------------------------------------------------------------------- groups

export const GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance'] as const;

export function groupFields(type: string): FieldDef[] {
  const health = [
    f('url', 'string', { placeholder: 'https://cp.cloudflare.com/generate_204' }),
    f('interval', 'int'),
    f('timeout', 'int'),
    f('lazy', 'bool'),
    f('max-failed-times', 'int'),
    f('expected-status', 'string'),
  ];
  const out: FieldDef[] = [
    f('proxies', 'policies', { label: 'Members' }),
    f('use', 'providers', { label: 'Use providers' }),
    f('include-all', 'bool'),
    f('include-all-proxies', 'bool'),
    f('include-all-providers', 'bool'),
    f('filter', 'regex', { help: 'Regexes split on backticks; applies to use and include-all members.' }),
    f('exclude-filter', 'regex'),
    f('exclude-type', 'string', { placeholder: 'Shadowsocks|Http' }),
  ];
  if (type === 'url-test') out.push(...health, f('tolerance', 'int'));
  if (type === 'fallback') out.push(...health);
  if (type === 'load-balance') {
    out.push(
      f('strategy', 'enum', { options: ['consistent-hashing', 'round-robin', 'sticky-sessions'] }),
      f('hash-key', 'enum', { options: ['in-user'], help: 'Only consistent-hashing and sticky-sessions support it.' }),
      ...health,
    );
  }
  if (type === 'select') out.push(f('default-selected', 'policy'));
  out.push(
    f('empty-fallback', 'policy', { help: 'Must name a proxy, not a group.' }),
    f('disable-udp', 'bool'),
    f('hidden', 'bool'),
    f('icon', 'string'),
  );
  return out;
}

// --------------------------------------------------------------- providers

export function proxyProviderFields(type: string): FieldDef[] {
  const out: FieldDef[] = [f('type', 'enum', { options: ['http', 'file', 'inline'], required: true })];
  if (type === 'http') out.push(f('url', 'string', { required: true }), f('path', 'string'), f('interval', 'int'), f('proxy', 'policy', { help: 'Download through this proxy or group.' }));
  if (type === 'file') out.push(f('path', 'string', { required: true }));
  out.push(
    f('filter', 'regex'),
    f('exclude-filter', 'regex'),
    f('exclude-type', 'string'),
    f('health-check.enable', 'bool'),
    f('health-check.url', 'string'),
    f('health-check.interval', 'int'),
    f('health-check.lazy', 'bool'),
    f('override.additional-prefix', 'string'),
    f('override.additional-suffix', 'string'),
    f('override.udp', 'bool'),
  );
  return out;
}

export function ruleProviderFields(type: string): FieldDef[] {
  const out: FieldDef[] = [
    f('type', 'enum', { options: ['http', 'file', 'inline'], required: true }),
    f('behavior', 'enum', { options: ['domain', 'ipcidr', 'classical'], required: true }),
    f('format', 'enum', { options: ['yaml', 'text', 'mrs'], help: 'mrs supports only domain and ipcidr.' }),
  ];
  if (type === 'http') out.push(f('url', 'string', { required: true }), f('path', 'string'), f('interval', 'int'), f('proxy', 'policy'));
  if (type === 'file') out.push(f('path', 'string', { required: true }));
  if (type === 'inline') out.push(f('payload', 'list'));
  return out;
}

// ---------------------------------------------------------- global inbounds

export const GLOBAL_INBOUND_FIELDS: FieldDef[] = [
  f('mixed-port', 'port'),
  f('port', 'port', { label: 'HTTP port' }),
  f('socks-port', 'port'),
  f('redir-port', 'port'),
  f('tproxy-port', 'port'),
  f('allow-lan', 'bool'),
  f('bind-address', 'string', { placeholder: '*' }),
  f('authentication', 'list', { help: 'user:password, one per line' }),
  f('skip-auth-prefixes', 'list'),
  f('lan-allowed-ips', 'list'),
  f('lan-disallowed-ips', 'list', { help: 'Wins over the allow list.' }),
];

/** Keys handled by a form; other keys on an entity are "other keys". */
export function knownKeys(fields: FieldDef[], extra: string[] = []): Set<string> {
  return new Set([...fields.map((x) => x.key.split('.')[0]!), ...extra]);
}
