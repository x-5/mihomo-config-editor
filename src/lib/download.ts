/** Save text as a file entirely in the browser (no network). */
export function downloadText(text: string, fileName: string) {
  const blob = new Blob([text], { type: 'application/yaml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Read a dropped or picked file as UTF-8 without normalising line endings or the BOM. */
export async function readFileText(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);
}
