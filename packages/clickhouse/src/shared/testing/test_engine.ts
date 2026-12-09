/**
 * Which database the integration tests should run against.
 *
 * Toggled by the `NOEMATA_CH_ENGINE` env var, read by `setup_ch.ts` and
 * the {@link createTestClient}/{@link createTestConnection} factories.
 * Default is `chdb` for fast in-process runs; CI can flip to `docker`
 * to validate against a real ClickHouse server.
 */
type TestEngine = 'chdb' | 'docker';

function getTestEngine(): TestEngine {
  const value = process.env.NOEMATA_CH_ENGINE;
  if (value === 'docker') return 'docker';
  if (value === 'chdb' || value === undefined || value === '') return 'chdb';
  throw new Error(`Unsupported NOEMATA_CH_ENGINE='${value}' (expected 'chdb' or 'docker')`);
}

export function isChDBEngine(): boolean {
  return getTestEngine() === 'chdb';
}
