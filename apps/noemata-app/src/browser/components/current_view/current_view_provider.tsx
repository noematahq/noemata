import { useState } from 'react';
import { CurrentViewRegistry, CurrentViewRegistryContext } from './current_view_context.ts';

export function CurrentViewProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new CurrentViewRegistry());
  return (
    <CurrentViewRegistryContext.Provider value={registry}>
      {children}
    </CurrentViewRegistryContext.Provider>
  );
}
