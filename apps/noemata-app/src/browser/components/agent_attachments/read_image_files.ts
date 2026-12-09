import {
  isAgentImageMediaType,
  type AgentImageData,
  type AgentImageMediaType,
} from '@noemata/specs/api/agent/agent_image.ts';

/** Returns image files from a paste or drop, in the browser's order. */
export function imageFilesOf(transfer: DataTransfer | null): File[] {
  return [...(transfer?.files ?? [])].filter((file) => isAgentImageMediaType(file.type));
}

/** Returns base64 image data for the image files among `files`, in input order. */
export async function readImageFiles(files: readonly File[]): Promise<AgentImageData[]> {
  return await Promise.all(
    files.flatMap((file) => {
      const mediaType = file.type;
      if (!isAgentImageMediaType(mediaType)) {
        return [];
      }
      return [readImage(file, file.name, mediaType)];
    }),
  );
}

/** Encodes `blob` as base64 image data with the given name and media type. */
export async function readImage(
  blob: Blob,
  name: string,
  mediaType: AgentImageMediaType,
): Promise<AgentImageData> {
  return { name, media_type: mediaType, data: toBase64(await blob.arrayBuffer()) };
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  // In chunks: one `String.fromCharCode` call takes a limited number of arguments.
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
