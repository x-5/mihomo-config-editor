import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Lexer } from 'yaml';
import { exportConfig, hasErrors, parseConfig, printDocument, toPlain, astStats } from '../src/core/document';
import { loadManifest, readFixture, OUTPUT_DIR, FIXTURE_DIR } from './fixtures';

const fixtures = loadManifest();
mkdirSync(OUTPUT_DIR, { recursive: true });

describe('P0 gate: lossless round-trip', () => {
  it.each(fixtures.map((f) => [f.file]))('%s parses without errors', (file) => {
    const pc = parseConfig(readFixture(file));
    expect(pc.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it.each(fixtures.map((f) => [f.file]))('%s exports byte-identical with no edits', (file) => {
    const original = readFileSync(join(FIXTURE_DIR, file)); // raw bytes
    const out = exportConfig(parseConfig(original.toString('utf8')));
    const outBytes = Buffer.from(out, 'utf8');
    writeFileSync(join(OUTPUT_DIR, file), outBytes);
    expect(outBytes.equals(original)).toBe(true);
  });

  it.each(fixtures.map((f) => [f.file]))('%s: AST re-print keeps every value', (file) => {
    const pc = parseConfig(readFixture(file));
    const reprinted = parseConfig(printDocument(pc.doc!, pc.format));
    expect(hasErrors(reprinted)).toBe(false);
    expect(toPlain(reprinted)).toEqual(toPlain(pc));
  });

  it.each(fixtures.map((f) => [f.file]))('%s: AST re-print keeps every comment and anchor', (file) => {
    const pc = parseConfig(readFixture(file));
    const reprinted = parseConfig(printDocument(pc.doc!, pc.format));
    const a = astStats(pc);
    const b = astStats(reprinted);
    expect(b.anchors).toEqual(a.anchors);
    expect(b.aliasCount).toBe(a.aliasCount);
    expect(b.mergeKeyCount).toBe(a.mergeKeyCount);
    // The same multiset of comment tokens before and after re-printing.
    const printed = printDocument(pc.doc!, pc.format);
    expect(commentTokens(printed)).toEqual(commentTokens(pc.text));
  });
});

/** Comment tokens from the YAML lexer, trimmed and sorted (position may move on re-print). */
function commentTokens(text: string): string[] {
  return [...new Lexer().lex(text.replace(/^\uFEFF/, ''))]
    .filter((t) => t.startsWith('#'))
    .map((t) => t.trim())
    .sort();
}
