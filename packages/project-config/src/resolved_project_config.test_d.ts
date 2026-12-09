import { expectTypeOf, test } from 'vitest';
import type { ResolvedProjectConfig } from './resolved_project_config.ts';

type Configuration = ResolvedProjectConfig['configuration'];
type LocalApp = Extract<Configuration['app'], { local: object }>['local'];
type BinaryDB = Extract<Configuration['db']['clickhouse'], { binary: object }>['binary'];

test('resolved variants expose concrete ports and retain authored settings', () => {
  expectTypeOf<LocalApp['port']>().toEqualTypeOf<number>();
  expectTypeOf<BinaryDB['http_port']>().toEqualTypeOf<number>();
  expectTypeOf<BinaryDB['request_timeout']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<'auto'>().not.toExtend<LocalApp['port']>();
});
