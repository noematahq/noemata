import { useEffect } from 'react';
import * as Y from 'yjs';
import type * as Monaco from 'monaco-editor';

class RelativeSelection {
  start: Y.RelativePosition;
  end: Y.RelativePosition;
  direction: Monaco.SelectionDirection;

  constructor(
    start: Y.RelativePosition,
    end: Y.RelativePosition,
    direction: Monaco.SelectionDirection,
  ) {
    this.start = start;
    this.end = end;
    this.direction = direction;
  }
}

const createRelativeSelection = (
  editor: Monaco.editor.IStandaloneCodeEditor,
  monacoModel: Monaco.editor.ITextModel,
  type: Y.Text,
) => {
  const sel = editor.getSelection();
  if (sel !== null) {
    const startPos = sel.getStartPosition();
    const endPos = sel.getEndPosition();
    const start = Y.createRelativePositionFromTypeIndex(type, monacoModel.getOffsetAt(startPos));
    const end = Y.createRelativePositionFromTypeIndex(type, monacoModel.getOffsetAt(endPos));
    return new RelativeSelection(start, end, sel.getDirection());
  }
  return null;
};

const createMonacoSelectionFromRelativeSelection = (
  monaco: typeof Monaco,
  editor: Monaco.editor.IEditor,
  type: Y.Text,
  relSel: RelativeSelection,
  doc: Y.Doc,
) => {
  const start = Y.createAbsolutePositionFromRelativePosition(relSel.start, doc);
  const end = Y.createAbsolutePositionFromRelativePosition(relSel.end, doc);
  if (start !== null && end !== null && start.type === type && end.type === type) {
    const model = editor.getModel() as Monaco.editor.ITextModel;
    const startPos = model.getPositionAt(start.index);
    const endPos = model.getPositionAt(end.index);
    return monaco.Selection.createWithDirection(
      startPos.lineNumber,
      startPos.column,
      endPos.lineNumber,
      endPos.column,
      relSel.direction,
    );
  }
  return null;
};

export function useYjsDoc({
  doc,
  editor,
  monaco,
  textPath = 'root',
}: {
  doc: Y.Doc | null | undefined;
  editor: Monaco.editor.IStandaloneCodeEditor | null;
  monaco: typeof Monaco | null;
  textPath?: string;
}) {
  useEffect(() => {
    if (!doc || !editor || !monaco) return;

    const monacoModel = editor.getModel();
    if (!monacoModel) return;

    const ytext = doc.getText(textPath);

    const editors = new Set([editor]);
    let savedSelections = new Map<Monaco.editor.IStandaloneCodeEditor, RelativeSelection>();
    let isMuxing = false;

    const mux = (f: () => void) => {
      if (!isMuxing) {
        isMuxing = true;
        try {
          f();
        } finally {
          isMuxing = false;
        }
      }
    };

    const beforeTransaction = () => {
      mux(() => {
        savedSelections = new Map();
        editors.forEach((ed) => {
          if (ed.getModel() === monacoModel) {
            const rsel = createRelativeSelection(ed, monacoModel, ytext);
            if (rsel !== null) {
              savedSelections.set(ed, rsel);
            }
          }
        });
      });
    };
    doc.on('beforeAllTransactions', beforeTransaction);

    const ytextObserver = (event: Y.YTextEvent) => {
      mux(() => {
        let index = 0;
        event.delta.forEach((op) => {
          if (op.retain !== undefined) {
            index += op.retain;
          } else if (op.insert !== undefined) {
            const pos = monacoModel.getPositionAt(index);
            const range = new monaco.Selection(
              pos.lineNumber,
              pos.column,
              pos.lineNumber,
              pos.column,
            );
            const insert = op.insert as string;
            monacoModel.applyEdits([{ range, text: insert }]);
            index += insert.length;
          } else if (op.delete !== undefined) {
            const pos = monacoModel.getPositionAt(index);
            const endPos = monacoModel.getPositionAt(index + op.delete);
            const range = new monaco.Selection(
              pos.lineNumber,
              pos.column,
              endPos.lineNumber,
              endPos.column,
            );
            monacoModel.applyEdits([{ range, text: '' }]);
          } else {
            throw new Error('Unexpected case');
          }
        });
        savedSelections.forEach((rsel, ed) => {
          const sel = createMonacoSelectionFromRelativeSelection(monaco, ed, ytext, rsel, doc);
          if (sel !== null) {
            ed.setSelection(sel);
          }
        });
      });
    };
    ytext.observe(ytextObserver);

    const ytextValue = ytext.toString();
    if (monacoModel.getValue() !== ytextValue) {
      monacoModel.setValue(ytextValue);
    }

    const monacoChangeHandler = monacoModel.onDidChangeContent((event) => {
      mux(() => {
        doc.transact(() => {
          event.changes
            .sort((change1, change2) => change2.rangeOffset - change1.rangeOffset)
            .forEach((change) => {
              ytext.delete(change.rangeOffset, change.rangeLength);
              ytext.insert(change.rangeOffset, change.text);
            });
        }, 'monaco-edit');
      });
    });

    const destroy = () => {
      monacoChangeHandler.dispose();
      ytext.unobserve(ytextObserver);
      doc.off('beforeAllTransactions', beforeTransaction);
    };

    const monacoDisposeHandler = monacoModel.onWillDispose(destroy);

    return () => {
      destroy();
      monacoDisposeHandler.dispose();
    };
  }, [doc, editor, monaco, textPath]);
}
