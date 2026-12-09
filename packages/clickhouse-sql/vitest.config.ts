import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/shared';

export default mergeConfig(config, {
  test: {
    name: '@noemata/clickhouse-sql',
    // `corpus/` holds a ClickHouse checkout, whose own test files are not ours.
    exclude: ['**/node_modules', 'corpus/**'],
  },
});
