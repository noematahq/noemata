import { base64ToUint8Array, uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import type { FileContents } from '@noemata/cwd/file_system';
import type { FileContentsDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';

/**
 * Serializes file contents for the working-directory HTTP API, together with
 * `fileContentsFromDTO`. Text is sent unchanged, and binary contents are sent
 * as base64. `HTTPFileLayer` and the server routes both use this pair.
 */
export function fileContentsToDTO(contents: FileContents): FileContentsDTO {
  return 'string' in contents ? contents : { binary: uint8ArrayToBase64(contents.binary) };
}

export function fileContentsFromDTO(dto: FileContentsDTO): FileContents {
  return 'string' in dto ? dto : { binary: base64ToUint8Array(dto.binary) };
}
