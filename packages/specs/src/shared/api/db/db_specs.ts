import { oats } from '@noemata/tinyschema/oats';
import { CLICKHOUSE_PROXY_PATH, ClickHouseProxySpec } from './clickhouse_proxy_specs.ts';

export const DBSpecs = oats.paths({
  [CLICKHOUSE_PROXY_PATH]: ClickHouseProxySpec,
});
