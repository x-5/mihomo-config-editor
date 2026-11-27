import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_DIR = join(ROOT, 'fixtures');
export const OUTPUT_DIR = join(ROOT, 'test-output');

export interface FixtureEntry {
  file: string;
  mihomoValid: boolean;
  reason?: string;
}

export function loadManifest(): FixtureEntry[] {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, 'manifest.json'), 'utf8')) as { fixtures: FixtureEntry[] };
  return raw.fixtures;
}

/** Read as UTF-8 text without any normalisation (BOM and CRLF kept). */
export function readFixture(file: string): string {
  return readFileSync(join(FIXTURE_DIR, file), 'utf8');
}
