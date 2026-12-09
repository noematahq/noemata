import { createContext } from 'react';
import type { FileEditorContextValue } from './file_editor_types.ts';

/** @internal Holds the value provided by `FileEditorProvider`. */
export const FileEditorContext = createContext<FileEditorContextValue | null>(null);
