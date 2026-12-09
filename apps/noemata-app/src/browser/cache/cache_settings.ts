import { Observable } from 'rxjs';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';

/** A per-browser caching preference, stored as a boolean in `localStorage`. */
export interface CacheSetting {
  key: string;
  defaultValue: boolean;
}

/** Whether queries expand their window to the bucket grid. */
export const TIMERANGE_ROUNDING_SETTING: CacheSetting = {
  key: 'noemata:cache:timerange_rounding',
  defaultValue: true,
};

function readCacheSetting(setting: CacheSetting): boolean {
  return localStorageStore.get(setting.key, () => setting.defaultValue);
}

export function writeCacheSetting(setting: CacheSetting, value: boolean): void {
  localStorageStore.set(setting.key, value);
}

/** The setting's current value, then every change, including one made in another tab. */
export function cacheSetting$(setting: CacheSetting): Observable<boolean> {
  return new Observable<boolean>((subscriber) => {
    subscriber.next(readCacheSetting(setting));
    return localStorageStore.subscribe(setting.key, () => {
      subscriber.next(readCacheSetting(setting));
    });
  });
}
