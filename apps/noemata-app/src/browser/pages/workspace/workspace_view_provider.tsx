import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { WorkspaceViewContext, type WorkspaceView } from './workspace_view_context.ts';

/** Holds the publish page's view state for the lifetime of the workspace layout. */
export function WorkspaceViewProvider({
  paths,
  children,
}: {
  paths: readonly string[] | null;
  children: ReactNode;
}) {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [openRows, setOpenRows] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [sections, setSections] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const setSectionOpen = useCallback((title: string, open: boolean) => {
    setSections((previous) => new Map(previous).set(title, open));
  }, []);
  const value = useMemo<WorkspaceView>(
    () => ({
      paths,
      openPath,
      setOpenPath,
      openRows,
      setOpenRows,
      chosen,
      setChosen,
      sections,
      setSectionOpen,
    }),
    [chosen, openPath, openRows, paths, sections, setSectionOpen],
  );
  return <WorkspaceViewContext value={value}>{children}</WorkspaceViewContext>;
}
