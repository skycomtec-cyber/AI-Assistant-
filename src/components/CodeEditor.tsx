import React, { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

monaco.editor.defineTheme('sky-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#161922',
    'editorGutter.background': '#161922',
  },
});

const LANG: Record<string, string> = {
  javascript: 'javascript',
  typescript: 'typescript',
  python: 'python',
  bash: 'shell',
  json: 'json',
  markdown: 'markdown',
  text: 'plaintext',
};

type Props = { value: string; language: string; onChange: (v: string) => void };

export default function CodeEditor({ value, language, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  useEffect(() => {
    if (!host.current) return;
    const ed = monaco.editor.create(host.current, {
      value,
      language: LANG[language] ?? 'plaintext',
      theme: 'sky-dark',
      automaticLayout: true,
      fontSize: 13,
      fontFamily: 'Consolas, "Cascadia Code", monospace',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      tabSize: 2,
      renderWhitespace: 'selection',
    });
    editor.current = ed;
    const sub = ed.onDidChangeModelContent(() => changeRef.current(ed.getValue()));
    return () => {
      sub.dispose();
      ed.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (ed.getValue() !== value) ed.setValue(value);
    const model = ed.getModel();
    const next = LANG[language] ?? 'plaintext';
    if (model && model.getLanguageId() !== next) monaco.editor.setModelLanguage(model, next);
  }, [value, language]);

  return <div ref={host} style={{ flex: 1, minHeight: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }} />;
}