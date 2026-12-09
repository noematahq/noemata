import { useContext } from 'react';
import { FileEditorContext } from './file_editor_context.ts';
import type { FileEditorContextValue } from './file_editor_types.ts';

/** Returns the nearest `FileEditorProvider`'s context value. */
export function useFileEditorContext(): FileEditorContextValue {
  const ctx = useContext(FileEditorContext);
  if (!ctx) {
    throw new Error('useFileEditorContext must be used within a FileEditorProvider');
  }
  return ctx;
}
