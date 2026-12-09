import { Fragment, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Badge,
  Box,
  Button,
  Card,
  Code,
  Heading,
  HStack,
  Input,
  Kbd,
  Separator,
  SimpleGrid,
  Spinner,
  Stack,
  Table,
  Text,
  VStack,
} from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { IconType } from 'react-icons';
import {
  LuBan,
  LuBell,
  LuChevronUp,
  LuCopy,
  LuEllipsis,
  LuEllipsisVertical,
  LuFilter,
  LuSearch,
  LuSettings,
  LuSun,
} from 'react-icons/lu';
import { animationStyles, layerStyles, textStyles } from '@noemata/ui';
import { DataIcon } from '../components/elements/util/data_icon.tsx';
import { IconButton } from './icon_button.tsx';
import { outlineRule } from './rule.ts';

/**
 * Living style guide for the Noemata design system. Every section renders the
 * `@noemata/ui` `system` through the Storybook `ChakraProvider`, so it always
 * reflects the current tokens/recipes. The text/layer/animation style sections
 * iterate the exported style maps directly — add a style and it shows up here
 * with no edits to this file.
 */

const BRAND_SCALE = [
  '50',
  '100',
  '200',
  '300',
  '400',
  '500',
  '600',
  '700',
  '800',
  '900',
  '950',
] as const;
const SURFACES = [
  'bg',
  'bg.subtle',
  'bg.muted',
  'bg.emphasized',
  'bg.panel',
  'bg.inverted',
] as const;
const FOREGROUNDS = [
  'fg',
  'fg.muted',
  'fg.subtle',
  'fg.error',
  'fg.warning',
  'fg.success',
] as const;
const PALETTES = ['gray', 'blue', 'brand'] as const;
const PALETTE_ROLES = ['solid', 'contrast', 'fg', 'muted', 'subtle', 'emphasized'] as const;
const FONT_SIZES = ['xs', 'sm', 'md', 'lg', 'xl'] as const;
/** Weights the mono face actually ships (see packages/ui/src/fonts/google-sans-code.css). */
const FONT_WEIGHTS = [
  { token: 'light', value: 300 },
  { token: 'normal', value: 400 },
  { token: 'medium', value: 500 },
  { token: 'semibold', value: 600 },
  { token: 'bold', value: 700 },
] as const;
const CARD_VARIANTS = ['elevated', 'outline', 'subtle', 'plain'] as const;
const CARD_SIZES = ['sm', 'md', 'lg'] as const;
const TABLE_VARIANTS = ['line', 'outline'] as const;
const BADGE_VARIANTS = ['solid', 'subtle', 'surface', 'outline'] as const;

/**
 * Status palettes a colored badge actually uses in the product, paired with a
 * representative status label so the contrast comparison reads like real
 * success/info/warning chips rather than abstract swatches.
 */
const STATUS_BADGES = [
  { palette: 'gray', label: 'Neutral' },
  { palette: 'red', label: 'Error' },
  { palette: 'orange', label: 'Warning' },
  { palette: 'yellow', label: 'Degraded' },
  { palette: 'green', label: 'Success' },
  { palette: 'teal', label: 'Healthy' },
  { palette: 'blue', label: 'Info' },
  { palette: 'cyan', label: 'Running' },
  { palette: 'purple', label: 'Beta' },
  { palette: 'pink', label: 'New' },
] as const;

/**
 * Candidate treatments for colored-badge readability, none relying on a bold
 * weight. `props` is per-palette so the "darker text" lever can deepen the
 * foreground one step. Side-by-side so success/info/warning legibility can be
 * judged against the current `surface` default.
 */
const BADGE_TREATMENTS: ReadonlyArray<{
  key: string;
  label: string;
  hint: string;
  props: (palette: string) => ComponentProps<typeof Badge>;
}> = [
  {
    key: 'surface',
    label: 'Surface',
    hint: 'current default',
    props: () => ({ variant: 'surface' }),
  },
  {
    key: 'solid',
    label: 'Solid',
    hint: 'contrast text on solid',
    props: () => ({ variant: 'solid' }),
  },
  {
    key: 'tracking',
    label: 'Tracking',
    hint: 'surface + wide letter-spacing',
    props: () => ({ variant: 'surface', letterSpacing: 'wide' }),
  },
  {
    key: 'larger',
    label: 'Larger',
    hint: 'surface + size lg',
    props: () => ({ variant: 'surface', size: 'lg' }),
  },
  {
    key: 'darker',
    label: 'Darker text',
    hint: 'surface + .800 foreground',
    props: (palette) => ({ variant: 'surface', color: `${palette}.800` }),
  },
  {
    key: 'semibold',
    label: 'Semibold',
    hint: 'surface + semibold (for reference)',
    props: () => ({ variant: 'surface', fontWeight: 'semibold' }),
  },
];

function Page({ children }: { children: ReactNode }) {
  return (
    <Box padding="2xl" maxW="5xl">
      <Stack gap="2xl" separator={<Separator />}>
        {children}
      </Stack>
    </Box>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Box>
      <Heading size="sm" textTransform="uppercase" letterSpacing="wide" color="fg.muted" mb="xs">
        {title}
      </Heading>
      {hint ? (
        <Text textStyle="caption" mb="md">
          {hint}
        </Text>
      ) : null}
      <Box mt={hint ? '0' : '3'}>{children}</Box>
    </Box>
  );
}

function Swatch({ color, label, bordered }: { color: string; label: string; bordered?: boolean }) {
  return (
    <VStack gap="xs" align="stretch" minW="0">
      <Box
        bg={color}
        height="12"
        borderRadius="md"
        borderWidth={bordered ? '1px' : undefined}
        borderColor="border"
      />
      <Text textStyle="caption" truncate title={label}>
        {label}
      </Text>
    </VStack>
  );
}

function ColorsView() {
  return (
    <Page>
      <Section title="Brand scale">
        <SimpleGrid columns={{ base: 4, md: 6, lg: 11 }} gap="md">
          {BRAND_SCALE.map((step) => (
            <Swatch key={step} color={`brand.${step}`} label={`brand.${step}`} />
          ))}
        </SimpleGrid>
      </Section>

      <Section title="Surfaces">
        <SimpleGrid columns={{ base: 3, md: 6 }} gap="md">
          {SURFACES.map((token) => (
            <Swatch key={token} color={token} label={token} bordered />
          ))}
        </SimpleGrid>
      </Section>

      <Section title="Foreground / text">
        <HStack gap="md" wrap="wrap">
          {FOREGROUNDS.map((token) => (
            <Box
              key={token}
              bg="bg.panel"
              {...outlineRule('border')}
              borderRadius="md"
              px="md"
              py="sm"
            >
              <Text color={token}>{token}</Text>
            </Box>
          ))}
        </HStack>
      </Section>

      <Section
        title="colorPalette surface roles"
        hint="The semantic roles each palette resolves to."
      >
        <Stack gap="md">
          {PALETTES.map((palette) => (
            <HStack key={palette} colorPalette={palette} gap="md" align="center">
              <Text textStyle="label" width="16" flexShrink={0}>
                {palette}
              </Text>
              {PALETTE_ROLES.map((role) => (
                <VStack key={role} gap="xs" minW="0" flex="1">
                  <Box
                    bg={`colorPalette.${role}`}
                    height="10"
                    width="full"
                    borderRadius="md"
                    borderWidth="1px"
                    borderColor="border"
                  />
                  <Text textStyle="caption" truncate>
                    {role}
                  </Text>
                </VStack>
              ))}
            </HStack>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

function TypographyView() {
  const textStyleNames = Object.keys(textStyles);
  return (
    <Page>
      <Section title="Font size scale">
        <Stack gap="sm">
          {FONT_SIZES.map((size) => (
            <HStack key={size} gap="lg" align="baseline">
              <Text textStyle="caption" width="12" flexShrink={0}>
                {size}
              </Text>
              <Text fontSize={size}>The quick brown fox — 1234567890</Text>
            </HStack>
          ))}
        </Stack>
      </Section>

      <Section
        title="Font weights"
        hint="Each weight is a real loaded face — with font-synthesis disabled, a missing weight would fall back to regular rather than fake a bold."
      >
        <Stack gap="sm">
          {FONT_WEIGHTS.map(({ token, value }) => (
            <HStack key={token} gap="lg" align="baseline">
              <Text textStyle="caption" width="20" flexShrink={0}>
                {token} · {value}
              </Text>
              <Text fontWeight={token} fontSize="lg">
                The quick brown fox — 1234567890
              </Text>
            </HStack>
          ))}
        </Stack>
      </Section>

      <Section title="Text styles" hint="Iterated from the exported textStyles map.">
        <Stack gap="md" separator={<Separator />}>
          {textStyleNames.map((name) => (
            <HStack key={name} gap="lg" align="baseline">
              <Text textStyle="caption" width="20" flexShrink={0}>
                {name}
              </Text>
              <Text textStyle={name}>The quick brown fox — 1234567890</Text>
            </HStack>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

function LayerStylesView() {
  const names = Object.keys(layerStyles);
  return (
    <Page>
      <Section
        title="Layer styles"
        hint="Hover, click, and Tab to each box to see the interaction states."
      >
        <Stack gap="md" maxW="md">
          {names.map((name) => (
            <Box
              key={name}
              as="button"
              layerStyle={name}
              textAlign="start"
              {...outlineRule('border')}
              borderRadius="md"
              px="lg"
              py="md"
            >
              <Text as="span" display="block" textStyle="label">
                {name}
              </Text>
              <Text as="span" display="block" textStyle="caption">
                hover · focus · active
              </Text>
            </Box>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

function AnimationDemo({ name }: { name: string }) {
  const [tick, setTick] = useState(0);
  return (
    <VStack gap="sm" align="stretch">
      <Button size="xs" variant="subtle" onClick={() => setTick((value) => value + 1)}>
        Replay
      </Button>
      <Box
        key={tick}
        animationStyle={name}
        bg="bg.emphasized"
        {...outlineRule('border')}
        borderRadius="md"
        px="lg"
        py="xl"
        textAlign="center"
      >
        <Text textStyle="label">{name}</Text>
      </Box>
    </VStack>
  );
}

function AnimationStylesView() {
  const names = Object.keys(animationStyles);
  return (
    <Page>
      <Section title="Animation styles" hint="Press Replay to re-trigger the entrance animation.">
        <SimpleGrid columns={{ base: 2, md: 3 }} gap="lg" maxW="lg">
          {names.map((name) => (
            <AnimationDemo key={name} name={name} />
          ))}
        </SimpleGrid>
      </Section>
    </Page>
  );
}

function RecipesView() {
  return (
    <Page>
      <Section title="Card recipe (variant × size)">
        <Stack gap="xl">
          {CARD_VARIANTS.map((variant) => (
            <HStack key={variant} gap="lg" align="stretch" wrap="wrap">
              {CARD_SIZES.map((size) => (
                <Card.Root key={size} variant={variant} size={size} width="60">
                  <Card.Header>
                    <Card.Title>
                      {variant} · {size}
                    </Card.Title>
                  </Card.Header>
                  <Card.Body>
                    <Text textStyle="caption">Body text in the {variant} variant.</Text>
                  </Card.Body>
                </Card.Root>
              ))}
            </HStack>
          ))}
        </Stack>
      </Section>

      <Section title="Table recipe (variant)">
        <Stack gap="xl">
          {TABLE_VARIANTS.map((variant) => (
            <Table.Root key={variant} variant={variant} size="sm" maxW="md">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeader>Service</Table.ColumnHeader>
                  <Table.ColumnHeader>Requests</Table.ColumnHeader>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                <Table.Row>
                  <Table.Cell>api-gateway</Table.Cell>
                  <Table.Cell>12,402</Table.Cell>
                </Table.Row>
                <Table.Row>
                  <Table.Cell>auth-service</Table.Cell>
                  <Table.Cell>8,110</Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

function ComponentsView() {
  return (
    <Page>
      <Section title="Badges">
        <HStack gap="md" wrap="wrap">
          {BADGE_VARIANTS.map((variant) => (
            <Badge key={variant} variant={variant}>
              {variant}
            </Badge>
          ))}
          <Badge colorPalette="brand">brand</Badge>
        </HStack>
      </Section>

      <Section title="Inputs">
        <Stack gap="md" maxW="sm">
          <Input placeholder="Default input" />
          <Input placeholder="Disabled" disabled />
        </Stack>
      </Section>

      <Section title="Misc">
        <HStack gap="lg" align="center">
          <Spinner size="sm" />
          <Kbd>⌘K</Kbd>
          <Code>const x = 1;</Code>
        </HStack>
      </Section>
    </Page>
  );
}

/**
 * Side-by-side comparison of colored-badge readability treatments. Rows are the
 * status palettes; columns are candidate levers (none using a bold weight). Use
 * it to pick how success/info/warning chips should read against the `surface`
 * default — both light and dark mode (toggle the Storybook background).
 */
function BadgeContrastView() {
  return (
    <Page>
      <Section
        title="Badge contrast"
        hint="Colored status badges across candidate readability treatments. Compare against the first column (current default)."
      >
        <Box
          display="grid"
          gridTemplateColumns={`auto repeat(${BADGE_TREATMENTS.length}, max-content)`}
          gap="lg"
          alignItems="center"
        >
          <Box />
          {BADGE_TREATMENTS.map((treatment) => (
            <Stack key={treatment.key} gap="xs">
              <Text textStyle="label">{treatment.label}</Text>
              <Text textStyle="caption" color="fg.muted">
                {treatment.hint}
              </Text>
            </Stack>
          ))}
          {STATUS_BADGES.map(({ palette, label }) => (
            <Fragment key={palette}>
              <Text textStyle="caption" color="fg.muted">
                {palette}
              </Text>
              {BADGE_TREATMENTS.map((treatment) => (
                <Box key={treatment.key}>
                  <Badge colorPalette={palette} {...treatment.props(palette)}>
                    {label}
                  </Badge>
                </Box>
              ))}
            </Fragment>
          ))}
        </Box>
      </Section>
    </Page>
  );
}

/**
 * Buttons & icon buttons share one vocabulary. Both run on the `button` recipe,
 * so a variant means the same fill/hover/active/focus on either. A regular
 * `Button` and the shared `IconButton` (`./icon_button`) differ only in shape —
 * the icon button is circular with a glyph sized to fill it. This story shows
 * them side by side per variant so the alignment stays honest.
 */
const BUTTON_SIZES = ['xs', 'sm', 'md'] as const;
type ButtonSize = (typeof BUTTON_SIZES)[number];

/** Variants shared 1:1 by `Button` and the shared `IconButton`. */
type SharedButtonVariant =
  'solid' | 'subtle' | 'surface' | 'outline' | 'ghost' | 'plain' | 'primary' | 'secondary';

const SHARED_BUTTON_VARIANTS: ReadonlyArray<{ variant: SharedButtonVariant; note: string }> = [
  { variant: 'solid', note: 'high-emphasis neutral fill' },
  { variant: 'subtle', note: 'soft neutral fill' },
  { variant: 'surface', note: 'subtle fill + hairline border' },
  { variant: 'outline', note: 'border only, fills on hover' },
  { variant: 'ghost', note: 'transparent until hover — the chrome default' },
  { variant: 'plain', note: 'no surface, icon/label only' },
  { variant: 'primary', note: 'brand CTA — at most one per view' },
  { variant: 'secondary', note: 'neutral companion to primary' },
];

const ICON_BUTTON_ICONS: ReadonlyArray<{ label: string; Icon: IconType }> = [
  { label: 'Settings', Icon: LuSettings },
  { label: 'Search', Icon: LuSearch },
  { label: 'Notifications', Icon: LuBell },
  { label: 'Toggle theme', Icon: LuSun },
  { label: 'More', Icon: LuEllipsis },
];

function IconButtonRow({ variant, size }: { variant: SharedButtonVariant; size: ButtonSize }) {
  return (
    <HStack gap="xs">
      {ICON_BUTTON_ICONS.map(({ label, Icon: IconComponent }) => (
        <IconButton key={label} aria-label={label} variant={variant} size={size}>
          <IconComponent />
        </IconButton>
      ))}
    </HStack>
  );
}

function ButtonsView() {
  return (
    <Page>
      <Section
        title="Variants"
        hint="One vocabulary, two shapes. Each row is a single variant as a regular Button and as the shared circular IconButton — same recipe-driven fill, hover, active, and focus. Hover and Tab to compare states."
      >
        <Stack gap="lg" separator={<Separator />}>
          {SHARED_BUTTON_VARIANTS.map(({ variant, note }) => (
            <HStack key={variant} gap="lg" align="center" wrap="wrap">
              <VStack gap="xs" align="start" width="48" flexShrink={0}>
                <Code>{variant}</Code>
                <Text textStyle="caption">{note}</Text>
              </VStack>
              <Button variant={variant} size="sm">
                Button
              </Button>
              <Separator orientation="vertical" height="6" />
              <IconButtonRow variant={variant} size="sm" />
            </HStack>
          ))}
        </Stack>
      </Section>

      <Section title="Sizes" hint="Button and icon button track the same size scale.">
        <Stack gap="lg">
          {BUTTON_SIZES.map((size) => (
            <HStack key={size} gap="lg" align="center" wrap="wrap">
              <Text textStyle="caption" width="12" flexShrink={0}>
                {size}
              </Text>
              <Button variant="subtle" size={size}>
                Button
              </Button>
              <Separator orientation="vertical" height="6" />
              <IconButtonRow variant="subtle" size={size} />
            </HStack>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

/**
 * The same glyph drawn by each of the app's two icon paths, so a divergence
 * between them is visible rather than something you notice in production.
 *
 * They are separate packages on purpose (see `dynamic_lucide_icon.tsx`): fixed
 * chrome names tree-shake out of `react-icons/lu`, while the data-driven
 * resolver namespace-imports `lucide-react` into its own lazy chunk. Nothing
 * makes them agree except the theme's global icon rule, and for a while they
 * didn't — chrome at stroke 2, data-driven at 1.5.
 */
const PAIRED_ICONS: ReadonlyArray<{ chrome: IconType; authored: string }> = [
  { chrome: LuChevronUp, authored: 'chevron-up' },
  { chrome: LuEllipsisVertical, authored: 'ellipsis-vertical' },
  { chrome: LuFilter, authored: 'funnel' },
  { chrome: LuBan, authored: 'ban' },
  { chrome: LuCopy, authored: 'copy' },
  { chrome: LuSearch, authored: 'search' },
];

function IconsView() {
  return (
    <Page>
      <Section
        title="Both icon paths"
        hint="Top row: static react-icons/lu, how app chrome draws a fixed name. Bottom row: DataIcon, how a frame's authored icon_type resolves at runtime. The two must be indistinguishable — same weight, same size, same optical density."
      >
        <Stack gap="lg">
          {(
            [
              ['react-icons/lu (chrome)', (icon: (typeof PAIRED_ICONS)[number]) => <icon.chrome />],
              [
                'DataIcon (authored)',
                (icon: (typeof PAIRED_ICONS)[number]) => <DataIcon name={icon.authored} />,
              ],
            ] as const
          ).map(([label, render]) => (
            <HStack key={label} gap="lg" align="center" wrap="wrap">
              <Text textStyle="caption" width="48" flexShrink={0}>
                {label}
              </Text>
              {PAIRED_ICONS.map((icon) => (
                <Box key={icon.authored} fontSize="2xl">
                  {render(icon)}
                </Box>
              ))}
            </HStack>
          ))}
        </Stack>
      </Section>

      <Section
        title="Scaling"
        hint="Icons are sized in `em`, so both paths track the surrounding font size."
      >
        <Stack gap="md">
          {(['sm', 'md', 'lg', 'xl', '2xl'] as const).map((size) => (
            <HStack key={size} gap="lg" align="center">
              <Text textStyle="caption" width="12" flexShrink={0}>
                {size}
              </Text>
              <Box fontSize={size}>
                <LuEllipsisVertical />
              </Box>
              <Box fontSize={size}>
                <DataIcon name="ellipsis-vertical" />
              </Box>
            </HStack>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

const meta = preview.meta({
  title: 'Design System',
  parameters: { layout: 'fullscreen' },
});

export const Colors = meta.story({ name: 'Colors', render: () => <ColorsView /> });
export const Typography = meta.story({ name: 'Typography', render: () => <TypographyView /> });
export const LayerStyles = meta.story({ name: 'Layer styles', render: () => <LayerStylesView /> });
export const AnimationStyles = meta.story({
  name: 'Animation styles',
  render: () => <AnimationStylesView />,
});
export const Icons = meta.story({ name: 'Icons', render: () => <IconsView /> });
export const Recipes = meta.story({ name: 'Recipes', render: () => <RecipesView /> });
export const Buttons = meta.story({ name: 'Buttons', render: () => <ButtonsView /> });
export const Components = meta.story({ name: 'Components', render: () => <ComponentsView /> });
export const BadgeContrast = meta.story({
  name: 'Badge contrast',
  render: () => <BadgeContrastView />,
});
