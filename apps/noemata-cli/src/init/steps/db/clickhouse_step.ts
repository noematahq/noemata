import * as clack from '@clack/prompts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  DEFAULT_CLICKHOUSE_NATIVE_PORT,
  DEFAULT_CLICKHOUSE_SECURE_NATIVE_PORT,
  type ProjectClickHouseConfig,
} from '@noemata/project-config/db/db_clickhouse_config.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { promptPort } from '../../../util/prompt_port.ts';
import { promptText } from '../../../util/prompt_text.ts';

const DEFAULT_EXTERNAL_HOSTS = 'http://localhost:8123';

/**
 * Asks how ClickHouse runs and where it is. `runClickHouseAccountStep` asks
 * which account connects to it.
 */
export async function runClickHouseStep(
  existing?: ProjectClickHouseConfig,
): Promise<ProjectClickHouseConfig> {
  const existingType = existing ? fromExternalVariant(existing.clickhouse).type : 'binary';
  // The wizard only offers binary/external; a forward-compat `docker` config
  // falls back to highlighting `binary` in the picker.
  const current = existingType === 'external' ? 'external' : 'binary';

  const variant = answerOrExit(
    await clack.select<'binary' | 'external'>({
      message: 'How should ClickHouse be run?',
      options: [
        {
          value: 'binary' as const,
          label: 'Binary',
          hint: 'Manages a local install via clickhousectl',
        },
        {
          value: 'external' as const,
          label: 'External',
          hint: 'Connects to an existing ClickHouse instance',
        },
      ],
      initialValue: current,
    }),
  );

  const matched = existing ? fromExternalVariant(existing.clickhouse) : undefined;

  switch (variant) {
    case 'binary': {
      const prev = matched?.type === 'binary' ? matched.value : undefined;
      return { clickhouse: { binary: { ...prev } } };
    }
    case 'external': {
      const prev = matched?.type === 'external' ? matched.value : undefined;
      const hosts = await promptText(
        'ClickHouse HTTP endpoint(s)',
        prev?.hosts ?? DEFAULT_EXTERNAL_HOSTS,
      );
      // ClickHouse Cloud uses native port 9440 for TLS connections.
      const secure = URL.canParse(hosts) && new URL(hosts).protocol === 'https:';
      const nativePort = await promptPort(
        'Native (TCP) port',
        prev?.native_port ??
          (secure ? DEFAULT_CLICKHOUSE_SECURE_NATIVE_PORT : DEFAULT_CLICKHOUSE_NATIVE_PORT),
      );
      return { clickhouse: { external: { ...prev, hosts, native_port: nativePort } } };
    }
  }
}
