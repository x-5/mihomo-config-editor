import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportConfig, parseConfig } from '../src/core/document';
import { loadManifest, readFixture } from './fixtures';

/**
 * Runs the real mihomo binary on every exported fixture. Set MIHOMO_BIN to
 * the binary path (CI downloads a pinned release); skipped otherwise.
 */
const BIN = process.env['MIHOMO_BIN'];
const valid = loadManifest().filter((f) => f.mihomoValid);

describe.skipIf(!BIN)('P0 gate: exported fixtures pass `mihomo -t`', () => {
  it.each(valid.map((f) => [f.file]))('%s', (file) => {
    const dir = mkdtempSync(join(tmpdir(), 'mihomo-t-'));
    try {
      const cfg = join(dir, 'config.yaml');
      writeFileSync(cfg, exportConfig(parseConfig(readFixture(file))), 'utf8');
      let out = '';
      try {
        out = execFileSync(BIN!, ['-t', '-d', dir, '-f', cfg], { encoding: 'utf8', timeout: 60_000, stdio: 'pipe' });
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`mihomo -t failed for ${file}:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
      }
      expect(out).toMatch(/test is successful/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
