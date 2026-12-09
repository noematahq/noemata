import { useMemo, useState } from 'react';
import { CurrentFrameContext, type CurrentFrame } from './current_frame_context.ts';

/** Provides the reactive {@link CurrentFrameContext} to the component tree. */
export function CurrentFrameProvider({ children }: { children: React.ReactNode }) {
  const [frame, setFrame] = useState<CurrentFrame | null>(null);
  const value = useMemo(() => ({ frame, setFrame }), [frame]);
  return <CurrentFrameContext.Provider value={value}>{children}</CurrentFrameContext.Provider>;
}
