import { useEffect, useState } from 'react';
import type { FrameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';

/** A standalone runtime with the host and state key it was created for. */
interface CreatedRuntime {
  host: PageRenderHost;
  stateKey: string;
  runtime: FrameRuntime;
}

/**
 * The standalone runtime of `stateKey` on `host`, or `null` until the host's
 * engine has prepared the empty view for it. The page instance of the runtime
 * is disposed when the host or the state key changes and at unmount. A failed
 * preparation throws during render, so the nearest error boundary reports it.
 */
export function useStandaloneRuntime(host: PageRenderHost, stateKey: string): FrameRuntime | null {
  const [created, setCreated] = useState<CreatedRuntime | null>(null);
  useEffect(() => {
    let current = true;
    let page: Disposable | null = null;
    host.standaloneRuntime(stateKey).then(
      (runtime) => {
        if (current) {
          page = runtime.frame;
          setCreated({ host, stateKey, runtime });
        } else {
          runtime.frame[Symbol.dispose]();
        }
      },
      (error: unknown) => {
        if (current) {
          setCreated(() => {
            throw error;
          });
        }
      },
    );
    return () => {
      current = false;
      page?.[Symbol.dispose]();
    };
  }, [host, stateKey]);
  return created !== null && created.host === host && created.stateKey === stateKey
    ? created.runtime
    : null;
}
