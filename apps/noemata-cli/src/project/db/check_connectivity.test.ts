import { describe, expect, test } from 'vitest';
import { checkConnectivity } from './check_connectivity.ts';

describe('checkConnectivity', () => {
  test('ok when the ping succeeds', async () => {
    await expect(checkConnectivity(async () => ({ success: true }))).resolves.toEqual({ ok: true });
  });

  test('reports the reason the channel gave when the ping fails', async () => {
    const result = await checkConnectivity(async () => ({
      success: false,
      error: 'connect ECONNREFUSED 127.0.0.1:8123',
    }));
    expect(result).toEqual({ ok: false, reason: 'connect ECONNREFUSED 127.0.0.1:8123' });
  });

  test('times out a ping that hangs on connect', async () => {
    const result = await checkConnectivity(() => new Promise(() => {}), 20);
    expect(result).toEqual({ ok: false, reason: 'timed out after 20ms' });
  });

  test('treats a thrown ping as a failure', async () => {
    const result = await checkConnectivity(async () => {
      throw new Error('socket hang up');
    });
    expect(result).toEqual({ ok: false, reason: 'socket hang up' });
  });
});
