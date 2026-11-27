import * as monaco from './monacoEntry';
import { loader } from '@monaco-editor/react';

// Bundle Monaco locally instead of letting @monaco-editor/react pull it from a
// CDN: the app must work offline and never contact third parties.
// `new Worker(new URL(...))` works the same in dev and in the build; a
// `?worker` import of a dependency breaks under Vite's dev pre-bundling.
self.MonacoEnvironment = {
  getWorker: () => new Worker(new URL('./editor.worker.ts', import.meta.url), { type: 'module' }),
};
// The subset entry exposes the same `editor` and `languages` namespaces.
loader.config({ monaco: monaco as unknown as typeof import('monaco-editor') });

monaco.editor.defineTheme('ops-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b7785', fontStyle: 'italic' },
    { token: 'type', foreground: '7dd3fc' },
    { token: 'string', foreground: 'a7f3d0' },
    { token: 'number', foreground: 'fcd34d' },
  ],
  colors: {
    'editor.background': '#0f1318',
    'editor.lineHighlightBackground': '#161c23',
    'editorLineNumber.foreground': '#3b4552',
    'editorGutter.background': '#0f1318',
  },
});

export { monaco };
