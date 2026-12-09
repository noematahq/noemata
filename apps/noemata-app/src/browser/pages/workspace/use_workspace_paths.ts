import { useEffect, useState } from 'react';
import { PACK_MANIFEST_PATTERN } from '@noemata/frames-store/pack_manifest.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';

/**
 * Returns the workspace's file paths, or `null` before the first listing. The
 * listing leaves out published pack manifests, which the integration install
 * writes, and is read again after each working-directory change.
 */
export function useWorkspacePaths(): readonly string[] | null {
  const { workingDirectory } = useWorkspaceContext();
  const [paths, setPaths] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let disposed = false;
    const list = () =>
      void workingDirectory.find({ patterns: ['**/*'], exclude: [PACK_MANIFEST_PATTERN] }).then(
        ({ items }) => {
          if (!disposed) {
            setPaths(items.map((item) => item.entry.path));
          }
        },
        () => {
          // The previous listing stays until a later change lists again.
        },
      );
    list();
    const unsubscribe = workingDirectory.subscribe({}, list);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [workingDirectory]);
  return paths;
}
