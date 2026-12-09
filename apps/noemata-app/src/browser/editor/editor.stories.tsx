import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import * as Y from 'yjs';
import type { JSONSchemaType } from '@noemata/tinyschema';
import type { NoemataEditorTheme } from './editor.tsx';
import { Editor } from './editor.tsx';
import { editorLightTheme, editorDarkTheme } from './themes.ts';

const meta = preview.meta({
  title: '@editor/editor',
  component: Editor,
  parameters: { layout: 'centered', docs: { source: { type: 'auto' } } },
});

/** A Yjs doc seeded once with pretty-printed JSON. */
function useJsonDoc(value: unknown): Y.Doc {
  return useMemo(() => {
    const doc = new Y.Doc();
    doc.getText('root').insert(0, JSON.stringify(value, null, 2));
    return doc;
  }, []);
}

const OPTIONS_DOC = { name: 'checkout', enabled: true, retries: 3, tags: ['web', 'api'] };

function EditorShell(props: { children: React.ReactNode; theme?: NoemataEditorTheme }) {
  const dark = props.theme?.base === 'vs-dark' || props.theme?.base === 'hc-black';
  return (
    <div style={{ width: 720, maxWidth: '100%', padding: 16 }}>
      <div
        style={{
          border: `1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'}`,
          background: dark ? '#1e1e1e' : '#ffffff',
          height: 320,
          borderRadius: 0,
          overflow: 'hidden',
          padding: 8,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

export const Basic = meta.story({
  name: 'Basic',
  render() {
    function Story() {
      const doc = useMemo(() => {
        const d = new Y.Doc();
        d.getText('root').insert(
          0,
          JSON.stringify({ hello: 'world', count: 3, enabled: true }, null, 2),
        );
        return d;
      }, []);

      return (
        <EditorShell theme={editorLightTheme}>
          <Editor language="json" theme={editorLightTheme} doc={doc} />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

export const BasicDark = meta.story({
  name: 'Basic (Dark)',
  render() {
    function Story() {
      const doc = useMemo(() => {
        const d = new Y.Doc();
        d.getText('root').insert(
          0,
          JSON.stringify({ hello: 'world', count: 3, enabled: true }, null, 2),
        );
        return d;
      }, []);

      return (
        <EditorShell theme={editorDarkTheme}>
          <Editor language="json" theme={editorDarkTheme} doc={doc} />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

const DEMO_SCHEMA: JSONSchemaType = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', description: 'Display name' },
    enabled: { type: 'boolean' },
    retries: { type: 'number', minimum: 0, maximum: 10 },
  },
};

export const WithSchema = meta.story({
  name: 'With Schema',
  render() {
    function Story() {
      const doc = useMemo(() => {
        const d = new Y.Doc();
        d.getText('root').insert(
          0,
          JSON.stringify({ name: 'api-gateway', enabled: true }, null, 2),
        );
        return d;
      }, []);

      return (
        <EditorShell theme={editorLightTheme}>
          <Editor language="json" theme={editorLightTheme} schema={DEMO_SCHEMA} doc={doc} />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

export const WithSchemaDark = meta.story({
  name: 'With Schema (Dark)',
  render() {
    function Story() {
      const doc = useMemo(() => {
        const d = new Y.Doc();
        d.getText('root').insert(
          0,
          JSON.stringify({ name: 'api-gateway', enabled: true }, null, 2),
        );
        return d;
      }, []);

      return (
        <EditorShell theme={editorDarkTheme}>
          <Editor language="json" theme={editorDarkTheme} schema={DEMO_SCHEMA} doc={doc} />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

export const ReadOnly = meta.story({
  name: 'Read-only',
  render() {
    function Story() {
      const doc = useJsonDoc(OPTIONS_DOC);
      return (
        <EditorShell theme={editorLightTheme}>
          <Editor language="json" theme={editorLightTheme} doc={doc} readOnly />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

export const Minimal = meta.story({
  name: 'Minimal (embedded source)',
  render() {
    function Story() {
      const doc = useJsonDoc(OPTIONS_DOC);
      return (
        <EditorShell theme={editorLightTheme}>
          <Editor language="json" theme={editorLightTheme} doc={doc} minimal />
        </EditorShell>
      );
    }

    return <Story />;
  },
});

export const ReadOnlyMinimal = meta.story({
  name: 'Read-only · minimal',
  render() {
    function Story() {
      const doc = useJsonDoc(OPTIONS_DOC);
      return (
        <EditorShell theme={editorLightTheme}>
          <Editor language="json" theme={editorLightTheme} doc={doc} readOnly minimal />
        </EditorShell>
      );
    }

    return <Story />;
  },
});
