import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useEffectEvent } from 'react';
import { useFileEditorContext } from '../../components/editor_panel/use_file_editor_context.ts';
import { fileOfSearch } from './file_href.ts';

/**
 * Opens the file the URL names in the editor panel, or the panel's file
 * browser when the URL names no file, then replaces the URL with the home
 * page. A file link opened in a new tab lands here; a plain click on a file
 * link opens the file in place and never loads this route.
 */
export function FilesRedirect() {
  const search = useSearch({ strict: false }) as Record<string, string>;
  const navigate = useNavigate();
  const { openFile, openEntry, showBrowser } = useFileEditorContext();
  const file = fileOfSearch(new URLSearchParams(search));
  const path = file?.path;
  const entry = file?.entry;
  // The effect event reads the current editor callbacks without rerunning the
  // effect when opening the panel changes them.
  const redirect = useEffectEvent(() => {
    if (path === undefined) {
      showBrowser();
    } else if (entry === null || entry === undefined) {
      openFile(path);
    } else {
      openEntry(path, entry);
    }
    void navigate({ to: '/', search: {}, replace: true });
  });
  useEffect(() => {
    redirect();
  }, [path, entry]);
  return null;
}
