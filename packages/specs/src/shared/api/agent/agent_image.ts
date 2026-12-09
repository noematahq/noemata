import { ts } from '@noemata/tinyschema';

/** Image media types accepted by agent prompts. */
export const AGENT_IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const;

export type AgentImageMediaType = (typeof AGENT_IMAGE_MEDIA_TYPES)[number];

export function isAgentImageMediaType(value: string): value is AgentImageMediaType {
  return (AGENT_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

/**
 * Maximum combined base64 length for images in one prompt. The API accepts an
 * 8 MB JSON body.
 */
export const AGENT_IMAGES_MAX_BASE64_LENGTH = 6_000_000;

/** Base64 image data sent with a prompt. */
export interface AgentImageData {
  /** File name of the image, or a generated name for a pasted image. */
  name: string;
  media_type: AgentImageMediaType;
  /** The image bytes, base64-encoded. */
  data: string;
}

export const agentImageDataSchema = ts.exact<AgentImageData>()(
  ts.robject({
    name: ts.string(),
    media_type: ts.string({ enum: ts.enum(...AGENT_IMAGE_MEDIA_TYPES) }),
    data: ts.string(),
  }),
);

/**
 * Reference to an image stored in a session. `id` is used in the image URL.
 */
export interface AgentImageRef {
  id: string;
  /** File name of the image, or empty for a pasted image without a name. */
  name: string;
  media_type: AgentImageMediaType;
}

/** Name, media type, and path of an image stored in a session. */
export interface AgentImage {
  name: string;
  media_type: AgentImageMediaType;
  /** Absolute path of the stored image file. */
  path: string;
}
