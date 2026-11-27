import * as monaco from './monacoEntry';
import EditorWorker from '@monaco/editor/editor.worker.js?worker';
import { loader } from '@monaco-editor/react';

// Bundle Monaco locally instead of letting @monaco-editor/react pull it from a
// CDN: the app must work offline and never contact third parties.
self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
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
