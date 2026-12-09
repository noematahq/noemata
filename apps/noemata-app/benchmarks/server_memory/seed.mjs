import { writeFile } from 'node:fs/promises';
import {
  COLLECTOR_TABLES,
  createCollectorTablesAt,
} from '@noemata/clickhouse/shared/testing/collector_tables.ts';
const url = 'http://127.0.0.1:18163/';
/** @param {string} query */
async function command(query) {
  const response = await fetch(url, { method: 'POST', body: query });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  await response.arrayBuffer();
}
await Promise.all(COLLECTOR_TABLES.map((table) => command(`DROP TABLE IF EXISTS ${table}`)));
await createCollectorTablesAt(url, {
  database: 'default',
  owner: null,
  engine: 'Memory',
  tables: COLLECTOR_TABLES,
});
const epoch = Math.floor(Date.now() / 300000) * 300000;
const from = epoch - 26 * 3600000;
const to = epoch + 3 * 3600000;
const groups = 16 * 4;
await command(`INSERT INTO otel_traces
(Timestamp,TraceId,SpanId,ServiceName,SpanName,Duration,StatusCode,SpanKind,ResourceAttributes,SpanAttributes)
SELECT fromUnixTimestamp64Milli(${from}+toInt64(intDiv(number,${groups}))*15000),
 toString(number),toString(number),concat('service-',toString(intDiv(number%${groups},4))),
 concat('operation-',toString(number%4)),(number%100+1)*10000000,
 if(intDiv(intDiv(number,${groups}),120)%4=0 AND number%5=0,'Error','Ok'),'Server',
 map('service.version','1.0','telemetry.sdk.language','nodejs','deployment.environment.name','production'),
 map('http.request.method','GET','http.route','/api/items')
FROM numbers(${Math.ceil((to - from) / 15000) * groups})
WHERE intDiv(intDiv(number,${groups}),120)%4!=2 OR number%3=0`);
await command(`INSERT INTO otel_metrics_gauge (ResourceAttributes,MetricName,TimeUnix,Value,Attributes)
SELECT map('host.name',concat('host-',toString(number%4))), 'system.cpu.logical.count',
fromUnixTimestamp64Milli(${from}+toInt64(intDiv(number,4))*60000),8,map()
FROM numbers(${Math.ceil((to - from) / 60000) * 4})`);
await command(`INSERT INTO otel_metrics_gauge (ResourceAttributes,MetricName,TimeUnix,Value,Attributes)
SELECT ResourceAttributes,'system.uptime',TimeUnix,3600,map() FROM otel_metrics_gauge WHERE MetricName='system.cpu.logical.count'`);
await command(`INSERT INTO otel_metrics_sum (ResourceAttributes,MetricName,StartTimeUnix,TimeUnix,Value,Attributes,AggregationTemporality,IsMonotonic)
SELECT ResourceAttributes,'system.cpu.time',fromUnixTimestamp64Milli(${from}),TimeUnix,
 toFloat64(toInt64(toUnixTimestamp(TimeUnix))*1000-${from})/1000*0.3,map('cpu','0','state','user'),2,true
FROM otel_metrics_gauge WHERE MetricName='system.cpu.logical.count'`);
await writeFile(
  'test-output/server-memory/seed.json',
  JSON.stringify({ epoch, from, to, services: 16, operations: 4, hosts: 4 }),
);
