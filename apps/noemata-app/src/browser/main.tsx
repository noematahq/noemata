/* eslint-disable import/order */

// Define the disposal symbols before importing modules that use them.
import '@noemata/std/dispose_symbols.ts';
// init browser telemetry before requiring any other module
import { initBrowserTelemetry } from '@noemata/telemetry/browser';
import { ATTR_NOEMATA_USER_ID } from '@noemata/telemetry/semconv';
import { readBootstrapData } from './bootstrap/read_bootstrap_data.ts';
import { deleteStoredPages } from './delete_stored_pages.ts';
import { ignoreUnhandledCancellations } from './telemetry/ignore_unhandled_cancellations.ts';
import { installTelemetryFlush, readInjectedRunId } from './telemetry/render_run_bridge.ts';
import { CHANGE_STREAM_URL } from './workspace/http_change_source.ts';

const bootstrap = readBootstrapData();
const telemetryConfig = {
  ...bootstrap.telemetry,
  attributes: {
    ...bootstrap.telemetry?.attributes,
    ...(bootstrap.user_id ? { [ATTR_NOEMATA_USER_ID]: bootstrap.user_id } : {}),
  },
};
const telemetry = initBrowserTelemetry(telemetryConfig, {
  runId: readInjectedRunId,
  untracedURLs: [CHANGE_STREAM_URL],
});
installTelemetryFlush(telemetry);
// Patches zone.js, so it has to follow the ZoneContextManager above.
ignoreUnhandledCancellations();
deleteStoredPages();
// Start the SQL workers while the app renders and loads its first data, instead
// of when the DB engine provider mounts; the pool's gauges need telemetry above.
getBrowserInMemoryRuntime();

import { createRoot } from 'react-dom/client';
import { HTTPClient } from './client/http_client.ts';
import { getBrowserInMemoryRuntime } from './db/browser_worker_pool.ts';
import App from './app.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App http={new HTTPClient()} />);
