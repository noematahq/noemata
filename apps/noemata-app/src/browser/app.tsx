import type { HTTPClient } from './client/http_client.ts';
import { Provider } from './provider.tsx';
import PWABadge from './pwa_badge.tsx';

function App({ http }: { http: HTTPClient }) {
  return (
    <>
      <Provider http={http} />
      <PWABadge />
    </>
  );
}

export default App;
