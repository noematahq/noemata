import { Box, chakra, HStack, Icon } from '@chakra-ui/react';
import { LuCircleX, LuSquareMousePointer, LuTriangleAlert, LuX } from 'react-icons/lu';
import type { AgentImageData } from '@noemata/specs/api/agent/agent_image.ts';
import { SessionImage } from '../elements/session/session_image.tsx';
import { HeaderChip } from '../../ui/header_chip.tsx';
import { outlineRule } from '../../ui/rule.ts';
import { type AgentAttachment, attachmentImage } from '../agent_attachments/agent_attachments.ts';

/**
 * The attachments waiting in the composer, in two rows. The first row holds a
 * labelled thumbnail for each image and each block with a screenshot. The
 * second row holds a chip for each block without a screenshot and for each
 * validation finding. Each row scrolls horizontally. A row without
 * attachments is omitted.
 */
export function AttachmentRows({
  attachments,
  onRemove,
}: {
  attachments: readonly AgentAttachment[];
  onRemove(id: string): void;
}) {
  const thumbnails = attachments.flatMap((attachment) => {
    const image = attachmentImage(attachment);
    if (image === null) {
      return [];
    }
    const label = 'block' in attachment ? attachment.block.title : image.name;
    return [{ id: attachment.id, image, label }];
  });
  const chips = attachments.flatMap((attachment) => {
    if ('block' in attachment) {
      return attachment.screenshot === null
        ? [
            {
              id: attachment.id,
              icon: <LuSquareMousePointer />,
              label: attachment.block.title,
              title: attachment.block.file?.workspace_path,
            },
          ]
        : [];
    }
    if ('issue' in attachment) {
      const { issue } = attachment;
      return [
        {
          id: attachment.id,
          icon: issue.severity === 'error' ? <LuCircleX /> : <LuTriangleAlert />,
          label: issue.message,
          title: [
            issue.file.workspace_path,
            issue.pointer,
            issue.line === null ? null : `line ${issue.line}`,
            issue.context,
          ]
            .filter((part) => part !== null)
            .join(' · '),
        },
      ];
    }
    return [];
  });
  return (
    <>
      {thumbnails.length > 0 ? (
        <AttachmentRow>
          {thumbnails.map(({ id, image, label }) => (
            <ImageThumbnail key={id} image={image} label={label} onRemove={() => onRemove(id)} />
          ))}
        </AttachmentRow>
      ) : null}
      {chips.length > 0 ? (
        <AttachmentRow>
          {chips.map(({ id, icon, label, title }) => (
            <Box key={id} flexShrink={0}>
              <HeaderChip icon={icon} label={label} title={title} onClear={() => onRemove(id)} />
            </Box>
          ))}
        </AttachmentRow>
      ) : null}
    </>
  );
}

function AttachmentRow({ children }: { children: React.ReactNode }) {
  return (
    <HStack gap="xs" overflowX="auto" marginBottom="sm" alignItems="flex-start">
      {children}
    </HStack>
  );
}

/**
 * A thumbnail of an attached image with a remove button in its corner and
 * `label` below it. An empty `label` renders no text.
 */
function ImageThumbnail({
  image,
  label,
  onRemove,
}: {
  image: AgentImageData;
  /** A block's title, or the image's file name. Empty for an unnamed image. */
  label: string;
  onRemove(): void;
}) {
  const name = label || 'image';
  return (
    <Box position="relative" flexShrink={0} width="16" title={name}>
      <SessionImage src={`data:${image.media_type};base64,${image.data}`} name={label} compact />
      <chakra.button
        type="button"
        layerStyle="interactive"
        position="absolute"
        top="xs"
        right="xs"
        display="grid"
        placeItems="center"
        boxSize="5"
        bg="bg"
        borderRadius="xs"
        {...outlineRule('border')}
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        <Icon boxSize="3" color="fg.subtle">
          <LuX />
        </Icon>
      </chakra.button>
      {label ? (
        <chakra.span display="block" truncate fontSize="xs" lineHeight="moderate" color="fg.muted">
          {label}
        </chakra.span>
      ) : null}
    </Box>
  );
}
