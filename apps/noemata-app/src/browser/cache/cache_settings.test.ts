import { afterEach, describe, expect, it } from 'vitest';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { cacheSetting$, TIMERANGE_ROUNDING_SETTING, writeCacheSetting } from './cache_settings.ts';

afterEach(() => {
  localStorageStore.remove(TIMERANGE_ROUNDING_SETTING.key);
});

describe('cacheSetting$', () => {
  it('emits the default, then each written value, until unsubscribed', () => {
    const seen: boolean[] = [];
    const subscription = cacheSetting$(TIMERANGE_ROUNDING_SETTING).subscribe((value) => {
      seen.push(value);
    });
    writeCacheSetting(TIMERANGE_ROUNDING_SETTING, false);
    writeCacheSetting(TIMERANGE_ROUNDING_SETTING, true);
    subscription.unsubscribe();
    writeCacheSetting(TIMERANGE_ROUNDING_SETTING, false);
    expect(seen).toEqual([true, false, true]);
  });
});
