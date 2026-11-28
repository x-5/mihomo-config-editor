import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIHOMO } from './helpers';

/**
 * Local stubs for runtime tests. A stub is a SOCKS5 server: CONNECT to
 * another stub is forwarded (so dialer-proxy chains really traverse every
 * hop), anything else gets a success reply and the socket is held open, so
 * the connection stays listed in mihomo's GET /connections.
 */
export class Stubs {
  servers: net.Server[] = [];
  ports = new Set<number>();
  sockets = new Set<net.Socket>();

  async start(n: number): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const srv = net.createServer((s) => this.handle(s));
      await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
      const port = (srv.address() as net.AddressInfo).port;
      this.servers.push(srv);
      this.ports.add(port);
      out.push(port);
    }
    return out;
  }

  private handle(s: net.Socket) {
    this.sockets.add(s);
    s.on('error', () => undefined);
    s.on('close', () => this.sockets.delete(s));
    let buf = Buffer.alloc(0);
    let stage = 0;
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]!) {
        buf = buf.subarray(2 + buf[1]!);
        s.write(Buffer.from([5, 0]));
        stage = 1;
      }
      if (stage === 1 && buf.length >= 5) {
        const atyp = buf[3]!;
        let host = '';
        let off = 4;
        if (atyp === 1) {
          if (buf.length < 10) return;
          host = [...buf.subarray(4, 8)].join('.');
          off = 8;
        } else if (atyp === 3) {
          const l = buf[4]!;
          if (buf.length < 5 + l + 2) return;
          host = buf.subarray(5, 5 + l).toString();
          off = 5 + l;
        } else if (atyp === 4) {
          if (buf.length < 22) return;
          host = 'ipv6';
          off = 20;
        }
        const port = buf.readUInt16BE(off);
        const rest = buf.subarray(off + 2);
        stage = 2;
        s.off('data', onData);
        const ok = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
        if ((host === '127.0.0.1' || host === 'localhost') && this.ports.has(port)) {
          const up = net.connect(port, '127.0.0.1', () => {
            s.write(ok);
            if (rest.length) up.write(rest);
            s.pipe(up);
            up.pipe(s);
          });
          up.on('error', () => s.destroy());
          this.sockets.add(up);
        } else {
          s.write(ok); // hold the connection open
        }
      }
    };
    s.on('data', onData);
  }

  /** A plain TCP server that accepts and holds (target for DIRECT). */
  async hold(): Promise<number> {
    const srv = net.createServer((s) => {
      this.sockets.add(s);
      s.on('error', () => undefined);
    });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
    this.servers.push(srv);
    return (srv.address() as net.AddressInfo).port;
  }

  async stop() {
    for (const s of this.sockets) s.destroy();
    await Promise.all(this.servers.map((s) => new Promise((res) => s.close(() => res(null)))));
  }
}

export interface Mihomo {
  api: string;
  child: ChildProcess;
  dir: string;
  stop: () => void;
}

export async function bootMihomo(text: string, apiPort: number): Promise<Mihomo> {
  const dir = mkdtempSync(join(tmpdir(), 'mihomo-sim-'));
  writeFileSync(join(dir, 'config.yaml'), text);
  const child = spawn(MIHOMO!, ['-d', dir, '-f', join(dir, 'config.yaml')], { stdio: 'ignore' });
  const api = `http://127.0.0.1:${apiPort}`;
  const stop = () => {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  };
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${api}/version`);
      if (r.ok) return { api, child, dir, stop };
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  stop();
  throw new Error('mihomo did not start');
}

/** SOCKS5 CONNECT through an inbound. Resolves with the socket and whether the CONNECT succeeded. */
export function socksConnect(port: number, host: string, dport: number, auth?: { user: string; pass: string }): Promise<{ sock: net.Socket; ok: boolean }> {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    let stage = 0;
    let buf = Buffer.alloc(0);
    const done = (ok: boolean) => {
      sock.removeAllListeners('data');
      resolve({ sock, ok });
    };
    sock.on('error', () => done(false));
    sock.on('close', () => done(false));
    sock.setTimeout(4000, () => done(false));
    sock.on('connect', () => sock.write(auth ? Buffer.from([5, 1, 2]) : Buffer.from([5, 1, 0])));
    const sendConnect = () => {
      const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host);
      const addr = isIp ? Buffer.from([1, ...host.split('.').map(Number)]) : Buffer.concat([Buffer.from([3, host.length]), Buffer.from(host)]);
      const p = Buffer.alloc(2);
      p.writeUInt16BE(dport);
      sock.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, p]));
      stage = 3;
    };
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        const method = buf[1]!;
        buf = buf.subarray(2);
        if (method === 2 && auth) {
          const u = Buffer.from(auth.user);
          const pw = Buffer.from(auth.pass);
          sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([pw.length]), pw]));
          stage = 1;
        } else if (method === 0) sendConnect();
        else done(false);
      }
      if (stage === 1 && buf.length >= 2) {
        const ok = buf[1] === 0;
        buf = buf.subarray(2);
        if (!ok) return done(false);
        sendConnect();
      }
      if (stage === 3 && buf.length >= 2) done(buf[1] === 0);
    });
  });
}

export interface Conn {
  chains: string[];
  rule: string;
  rulePayload: string;
  metadata: { host: string; destinationIP: string; destinationPort: string; inboundName: string; inboundUser?: string };
}

export async function connections(api: string): Promise<Conn[]> {
  const r = await fetch(`${api}/connections`);
  const j = (await r.json()) as { connections: Conn[] | null };
  return j.connections ?? [];
}
