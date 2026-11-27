/**
 * Text-level facts about a config file that YAML parsers throw away.
 * We record them so that anything we re-print later (P1 patch layer) can be
 * written back with the same byte conventions as the file the user loaded.
 */
export interface TextFormat {
  /** Line ending used by the majority of lines. */
  eol: '\n' | '\r\n';
  /** File started with a UTF-8 byte order mark. */
  bom: boolean;
  /** Indent width of the first indented block line (2 if nothing is indented). */
  indent: number;
  /** File ends with a line break. */
  finalNewline: boolean;
}

const BOM = '﻿';

export function detectFormat(text: string): TextFormat {
  const bom = text.startsWith(BOM);
  const body = bom ? text.slice(1) : text;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lf = (body.match(/\n/g) ?? []).length - crlf;
  let indent = 2;
  for (const line of body.split(/\r?\n/)) {
    const m = /^( +)\S/.exec(line);
    if (m && !line.trimStart().startsWith('#')) {
      indent = m[1]!.length;
      break;
    }
  }
  return {
    eol: crlf > lf ? '\r\n' : '\n',
    bom,
    indent: Math.min(Math.max(indent, 1), 8),
    finalNewline: /\r?\n$/.test(body) || body.length === 0,
  };
}

export function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/** Re-apply recorded conventions to text produced with "\n" line endings. */
export function applyFormat(lfText: string, format: TextFormat): string {
  let out = lfText;
  if (!format.finalNewline) out = out.replace(/\n+$/, '');
  else if (!out.endsWith('\n')) out += '\n';
  if (format.eol === '\r\n') out = out.replace(/\r?\n/g, '\r\n');
  return format.bom ? BOM + out : out;
}
