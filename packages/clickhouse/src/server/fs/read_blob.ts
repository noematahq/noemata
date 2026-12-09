import type { KeyID } from '@noemata/cwd/file_store/encryption';

/** Stored contents and the key needed to decode them. */
export interface ReadBlob {
  key_id: KeyID;
  contents: string;
}
