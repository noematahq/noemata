import type { ClickHouseClientLike } from '../../../shared/db/clickhouse_client_like.ts';
import { INTERVAL_MS, startTime, windowCount, type SoakConfig } from './config.ts';

/** Sixteen services and four operations per service, with repeating error and traffic changes. */
export async function seed(client: ClickHouseClientLike, config: SoakConfig): Promise<void> {
  const from = startTime(config) - 26 * 3_600_000;
  const to = startTime(config) + (windowCount(config) + 1) * INTERVAL_MS;
  const groups = config.services * 4;
  const rows = Math.ceil((to - from) / 15_000) * groups;
  await client.command({ query: 'TRUNCATE TABLE otel_traces' });
  await client.command({
    query: `INSERT INTO otel_traces
    (Timestamp,TraceId,SpanId,ServiceName,SpanName,Duration,StatusCode,SpanKind,ResourceAttributes,SpanAttributes)
    SELECT fromUnixTimestamp64Milli(${from}+toInt64(intDiv(number,${groups}))*15000),
      toString(number),toString(number),concat('service-',toString(intDiv(number%${groups},4))),
      concat('operation-',toString(number%4)),(number%100+1)*10000000,
      if(intDiv(intDiv(number,${groups}),120)%4=0 AND number%5=0,'Error','Ok'),'Server',
      map('service.version','1.0','telemetry.sdk.language','nodejs','deployment.environment.name','production'),
      map('http.request.method','GET','http.route','/api/items')
    FROM numbers(${rows})
    WHERE intDiv(intDiv(number,${groups}),120)%4!=2 OR number%3=0`,
  });
}
