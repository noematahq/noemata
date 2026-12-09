import { createServer } from 'node:http';

/**
 * Collects OTLP/HTTP JSON exports for the soak benchmark in a separate process.
 * Counts log records and metric data points, responds to exports with an empty
 * success response, and returns counts from `GET /counts`. Prints its port on
 * the first line of stdout.
 */
interface ExportBody {
  resourceLogs?: { scopeLogs?: { logRecords?: unknown[] }[] }[];
  resourceMetrics?: {
    scopeMetrics?: {
      metrics?: Partial<Record<'gauge' | 'sum' | 'histogram', { dataPoints?: unknown[] }>>[];
    }[];
  }[];
}

const counts = { logRequests: 0, metricRequests: 0, logRecords: 0, metricPoints: 0 };

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/counts') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(counts));
    return;
  }
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ExportBody;
    if (request.url === '/v1/logs') {
      counts.logRequests++;
      for (const resource of body.resourceLogs ?? []) {
        for (const scope of resource.scopeLogs ?? []) {
          counts.logRecords += scope.logRecords?.length ?? 0;
        }
      }
    } else if (request.url === '/v1/metrics') {
      counts.metricRequests++;
      for (const resource of body.resourceMetrics ?? []) {
        for (const scope of resource.scopeMetrics ?? []) {
          for (const metric of scope.metrics ?? []) {
            const data = metric.gauge ?? metric.sum ?? metric.histogram;
            counts.metricPoints += data?.dataPoints?.length ?? 0;
          }
        }
      }
    } else {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('OTLP sink has no TCP address');
  }
  process.stdout.write(`${address.port}\n`);
});
process.once('SIGTERM', () => server.close(() => process.exit(0)));
