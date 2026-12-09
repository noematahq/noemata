import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { describe, expect, it } from 'vitest';
import { mimesis } from '../mimesis.ts';
import { SEVERITY_NUMBER } from '../otlp/log.ts';

const T0 = 1_700_000_000_000;

function logScope() {
  return mimesis({ seed: 0 })
    .resource({ [ATTR_SERVICE_NAME]: 'orders' })
    .scope({ name: 'orders.app' });
}

describe('LogBuilder', () => {
  it('emits a log envelope with severity-name lookup', () => {
    const [env] = logScope()
      .log()
      .timestamp(T0)
      .severity('INFO')
      .body('Request completed')
      .attributes({ 'http.route': '/orders/:id' })
      .serialize();
    if (!('log' in env)) {
      throw new Error('expected log envelope');
    }
    expect(env.log.log.severityText).toBe('INFO');
    expect(env.log.log.severityNumber).toBe(SEVERITY_NUMBER.INFO);
    expect(env.log.log.body).toBe('Request completed');
    expect(env.log.log.attributes).toEqual({ 'http.route': '/orders/:id' });
    expect(env.log.log.timeUnixNano).toBe(BigInt(T0) * 1_000_000n);
  });

  it('treats unknown severity text as UNSPECIFIED unless number is given', () => {
    const [env] = logScope().log().timestamp(T0).severity('NOTICE').serialize();
    if (!('log' in env)) throw new Error('expected log envelope');
    expect(env.log.log.severityText).toBe('NOTICE');
    expect(env.log.log.severityNumber).toBe(SEVERITY_NUMBER.UNSPECIFIED);

    const [env2] = logScope().log().timestamp(T0).severity('NOTICE', 11).serialize();
    if (!('log' in env2)) throw new Error('expected log envelope');
    expect(env2.log.log.severityNumber).toBe(11);
  });

  it('level shortcuts set both severity number and text', () => {
    const [env] = logScope().log().timestamp(T0).error('Database error').serialize();
    if (!('log' in env)) throw new Error('expected log envelope');
    expect(env.log.log.severityText).toBe('ERROR');
    expect(env.log.log.severityNumber).toBe(SEVERITY_NUMBER.ERROR);
    expect(env.log.log.body).toBe('Database error');
  });

  it('binds a span context', () => {
    const [env] = logScope()
      .log()
      .timestamp(T0)
      .info('Done')
      .spanContext('aabb', 'ccdd', 1)
      .serialize();
    if (!('log' in env)) throw new Error('expected log envelope');
    expect(env.log.log.traceId).toBe('aabb');
    expect(env.log.log.spanId).toBe('ccdd');
    expect(env.log.log.flags).toBe(1);
  });

  it('throws when serialized without a timestamp', () => {
    expect(() => logScope().log().info('no time').serialize()).toThrow(/missing timestamp/);
  });
});
