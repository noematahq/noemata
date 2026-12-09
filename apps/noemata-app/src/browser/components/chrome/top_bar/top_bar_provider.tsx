import { useState } from 'react';
import { StoreContext, createTopBarStores } from './top_bar_context.tsx';

/**
 * Provides the stores used by breadcrumb and page-control registrars. Wrap
 * subtrees containing `TopBarScope`, `TopBarInspect`, `TopBarDebug`, or
 * `TopBarRenderer` in this provider.
 */
export function TopBarProvider({ children }: { children: React.ReactNode }) {
  const [stores] = useState(createTopBarStores);
  return <StoreContext.Provider value={stores}>{children}</StoreContext.Provider>;
}
