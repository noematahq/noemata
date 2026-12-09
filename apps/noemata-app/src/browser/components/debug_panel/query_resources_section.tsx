import { Badge, Button, HStack, Stack, Text } from '@chakra-ui/react';
import { LinkTrailingIcon } from '../elements/link/link_trailing_icon.tsx';
import type { QueryResources, ResourceRead, ResourceSkip } from './query_resources.ts';
import { DetailBlock } from './span_detail_sections.tsx';
import { resourceRefName } from './usage_page_href.ts';

/** Links a declaration name to its resource page. */
export function DeclarationLink({ href, declaration }: { href: string; declaration: string }) {
  return (
    <Button asChild size="xs" variant="link" flexShrink={0}>
      <a href={href} title={declaration}>
        {resourceRefName(declaration)}
        <LinkTrailingIcon icon="chevron" />
      </a>
    </Button>
  );
}

function ReadRow({ read }: { read: ResourceRead }) {
  return (
    <Stack gap="xs" minW="0">
      <HStack gap="sm" minW="0">
        <Badge size="xs" variant="subtle" flexShrink={0}>
          {read.kind === 'rollup' ? 'rollup' : 'stored column'}
        </Badge>
        <Text fontFamily="mono" fontSize="xs" truncate title={read.name}>
          {read.name}
        </Text>
        {read.href === null || read.declaration === null ? null : (
          <DeclarationLink href={read.href} declaration={read.declaration} />
        )}
      </HStack>
      <Text fontSize="xs" color="fg.muted">
        {read.detail === null ? `of ${read.table}` : `of ${read.table}, ${read.detail}`}
      </Text>
    </Stack>
  );
}

function SkipRow({ skip }: { skip: ResourceSkip }) {
  return (
    <Stack gap="xs" minW="0">
      <HStack gap="sm" minW="0">
        <Text fontFamily="mono" fontSize="xs" truncate title={skip.name}>
          {skip.name}
        </Text>
        <Badge size="xs" variant="subtle" colorPalette="orange" flexShrink={0}>
          {skip.code}
        </Badge>
      </HStack>
      <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
        {skip.reason}
      </Text>
    </Stack>
  );
}

/**
 * Lists the rollups and stored columns the executed statement read, then the
 * rollups it skipped with their refusal code and reason. A read links to its
 * declaration's resource page when the use names the declaration.
 */
export function QueryResourcesSection({ resources }: { resources: QueryResources }) {
  return (
    <Stack gap="md" minW="0">
      {resources.reads.length === 0 ? null : (
        <DetailBlock label="Read">
          <Stack gap="sm" minW="0">
            {resources.reads.map((read) => (
              <ReadRow key={`${read.kind}:${read.table}:${read.name}`} read={read} />
            ))}
          </Stack>
        </DetailBlock>
      )}
      {resources.skipped.length === 0 ? null : (
        <DetailBlock label="Skipped rollups">
          <Stack gap="sm" minW="0">
            {resources.skipped.map((skip, index) => (
              <SkipRow key={`${skip.name}:${skip.code}:${index}`} skip={skip} />
            ))}
          </Stack>
        </DetailBlock>
      )}
    </Stack>
  );
}
