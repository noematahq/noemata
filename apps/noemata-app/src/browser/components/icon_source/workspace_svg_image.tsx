import { useEffect, useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import { textContents } from '@noemata/cwd/file_system';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';

/**
 * Renders the SVG file at `path` inside a one-`em` square `<svg>`. Width and
 * height classes override the default size, matching Lucide icons. The
 * component reads the file from the workspace and loads it through an
 * `<image>` data URL, so scripts and external resources in the SVG do not run
 * or load. It shows `fallback` while the file loads and when the read fails,
 * then reloads the image when the workspace reports a file change.
 */
export function WorkspaceSvgImage({
  path,
  fallback,
  ...props
}: { path: string; fallback: ReactNode } & ComponentPropsWithRef<'svg'>) {
  const { workingDirectory } = useWorkspaceContext();
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    const load = () =>
      void workingDirectory.read({ path }).then(
        (file) => {
          if (!disposed) {
            setSource(svgDataURL(textContents(file.contents)));
          }
        },
        () => {
          if (!disposed) {
            setSource(null);
          }
        },
      );
    load();
    const unsubscribe = workingDirectory.subscribe({ patterns: [path] }, load);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [workingDirectory, path]);
  return source === null ? (
    fallback
  ) : (
    <svg width="1em" height="1em" {...props}>
      <image href={source} width="100%" height="100%" />
    </svg>
  );
}

/** Returns an image data URL containing the encoded SVG text. */
function svgDataURL(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
