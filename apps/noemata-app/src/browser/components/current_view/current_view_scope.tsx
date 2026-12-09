import { useContext, useEffect, useState } from 'react';
import { CurrentViewDepthContext, type AgentView } from './current_view_context.ts';
import { useCurrentViewRegistry } from './use_current_view.ts';

/** Registers `view` and gives child scopes a greater nesting depth. */
export function CurrentViewScope({
  view,
  children,
}: {
  view: AgentView | null;
  children: React.ReactNode;
}) {
  const registry = useCurrentViewRegistry();
  const depth = useContext(CurrentViewDepthContext);
  const [id] = useState(() => Symbol('current-view'));

  useEffect(() => {
    registry.set(id, { depth, view });
    return () => registry.delete(id);
  }, [registry, id, depth, view]);

  return (
    <CurrentViewDepthContext.Provider value={depth + 1}>
      {children}
    </CurrentViewDepthContext.Provider>
  );
}
