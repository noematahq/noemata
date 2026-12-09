// @ts-check
import { unified } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { remarkRewriteMdLinks } from './src/lib/remark_rewrite_md_links.ts';

// Static marketing site for noemata.sh. Default static output (no adapter) —
// `astro build` emits a plain `dist/` that Cloudflare Pages serves from the CDN.
// Tailwind v4 runs through its Vite plugin, which also processes Starlight's
// customCss.
//
// The `public` build (coming-soon noemata.sh) has no docs, so Starlight is only
// added for the `preview` build. Marketing routes (`/`, `/blog`) are file-based
// pages and take precedence over Starlight's injected `/[...slug]` routes;
// Starlight only owns `/docs/*` (its content ids are all `docs/…`).
const isPublicSite = process.env.NOEMATA_SITE_VARIANT === 'public';

// https://astro.build/config
export default defineConfig({
  site: 'https://noemata.sh',
  vite: { plugins: [tailwindcss()] },
  markdown: {
    // Rewrite relative `.md` links (authored for the raw source / agent pack) to
    // their rendered routes so the site doesn't 404 on them.
    processor: unified({ remarkPlugins: [remarkRewriteMdLinks] }),
  },
  integrations: isPublicSite
    ? []
    : [
        starlight({
          title: 'Noemata',
          customCss: ['./src/styles/starlight.css'],
          // Sharp-cornered code blocks, matching the rest of the shell.
          expressiveCode: { styleOverrides: { borderRadius: '0' } },
          components: {
            Head: './src/components/starlight/Head.astro',
            Header: './src/components/starlight/Header.astro',
            ThemeProvider: './src/components/starlight/ThemeProvider.astro',
            ThemeSelect: './src/components/starlight/ThemeSelect.astro',
          },
          social: [
            { icon: 'github', label: 'GitHub', href: 'https://github.com/noematahq/noemata' },
          ],
          sidebar: [
            { label: 'What is Noemata?', link: '/docs/' },
            {
              label: 'Getting started',
              items: [
                { label: 'Overview', link: '/docs/getting-started/' },
                { label: 'Quickstart', link: '/docs/getting-started/quickstart/' },
                { label: 'Run the demo', link: '/docs/getting-started/demo/' },
              ],
            },
            {
              label: 'Frames',
              items: [
                { label: 'Overview', link: '/docs/frames/' },
                { label: 'Views', link: '/docs/frames/views/' },
                { label: 'Measures', link: '/docs/frames/measures/' },
              ],
            },
            {
              label: 'Pages',
              items: [
                { label: 'Overview', link: '/docs/pages/' },
                { label: 'Designing pages', link: '/docs/pages/designing-pages/' },
                {
                  label: 'Blocks',
                  items: [
                    { label: 'Overview', link: '/docs/pages/blocks/' },
                    {
                      label: 'Layout & containers',
                      link: '/docs/pages/blocks/layout-and-containers/',
                    },
                    { label: 'Visualization', link: '/docs/pages/blocks/visualization/' },
                    {
                      label: 'Inputs & controls',
                      link: '/docs/pages/blocks/inputs-and-controls/',
                    },
                    {
                      label: 'Content & media',
                      link: '/docs/pages/blocks/content-and-media/',
                    },
                    {
                      label: 'Composition & reuse',
                      link: '/docs/pages/blocks/composition-and-reuse/',
                    },
                    { label: 'Control flow', link: '/docs/pages/blocks/control-flow/' },
                  ],
                },
                {
                  label: 'Expressions',
                  items: [
                    { label: 'Overview', link: '/docs/pages/expressions/' },
                    { label: 'Queries', link: '/docs/pages/expressions/queries/' },
                    {
                      label: 'State & context',
                      link: '/docs/pages/expressions/state-and-context/',
                    },
                    { label: 'Transforms', link: '/docs/pages/expressions/transforms/' },
                    {
                      label: 'Combinators & templates',
                      link: '/docs/pages/expressions/combinators-and-templates/',
                    },
                    { label: 'Composition', link: '/docs/pages/expressions/composition/' },
                  ],
                },
                { label: 'Templates & context', link: '/docs/pages/templates/' },
                { label: 'Notebooks', link: '/docs/pages/notebooks/' },
              ],
            },
            {
              label: 'Alerts & workflows',
              items: [
                { label: 'Overview', link: '/docs/workflows/' },
                { label: 'Authoring workflows', link: '/docs/workflows/authoring/' },
                {
                  label: 'Set up and test connectors',
                  link: '/docs/workflows/test-connectors/',
                },
                {
                  label: 'Manage credentials',
                  link: '/docs/workflows/manage-credentials/',
                },
                {
                  label: 'Schedules & windows',
                  link: '/docs/workflows/schedules-and-windows/',
                },
                {
                  label: 'Operating workflows',
                  link: '/docs/workflows/operations/',
                },
              ],
            },
            {
              label: 'Integrations',
              items: [
                { label: 'Overview', link: '/docs/integrations/' },
                { label: 'OpenTelemetry', link: '/docs/integrations/opentelemetry/' },
                { label: 'Claude Code', link: '/docs/integrations/claude_code/' },
                { label: 'Codex', link: '/docs/integrations/codex/' },
                { label: 'OTel Collector', link: '/docs/integrations/otel_collector/' },
                { label: 'Vitest', link: '/docs/integrations/vitest/' },
                { label: 'Noemata', link: '/docs/integrations/noemata/' },
              ],
            },
            {
              label: 'Accelerators',
              items: [
                { label: 'Overview', link: '/docs/accelerators/' },
                { label: 'Database resources', link: '/docs/accelerators/database-resources/' },
              ],
            },
            {
              label: 'Using agents',
              items: [
                { label: 'Overview', link: '/docs/agents/' },
                {
                  label: 'Verification & debugging',
                  link: '/docs/agents/verification-and-debugging/',
                },
              ],
            },
            {
              label: 'Workspace',
              items: [
                { label: 'Overview', link: '/docs/workspace/' },
                { label: 'Projects', link: '/docs/workspace/projects/' },
                { label: 'Storage modes', link: '/docs/workspace/storage-modes/' },
                {
                  label: 'Ownership, overlays & git',
                  link: '/docs/workspace/ownership-and-git/',
                },
                {
                  label: 'Publishing & fetching',
                  link: '/docs/workspace/publishing-and-fetching/',
                },
                { label: 'Resolving conflicts', link: '/docs/workspace/resolving-conflicts/' },
                { label: 'Upgrading workspaces', link: '/docs/workspace/upgrading/' },
              ],
            },
            {
              label: 'Connect your data',
              items: [
                { label: 'Overview', link: '/docs/connect-data/' },
                { label: 'Connect a database', link: '/docs/connect-data/connect-a-database/' },
                { label: 'Send telemetry', link: '/docs/connect-data/send-telemetry/' },
              ],
            },
            {
              label: 'Reference',
              items: [
                { label: 'Overview', link: '/docs/reference/' },
                { label: 'CLI commands', link: '/docs/reference/cli-commands/' },
                { label: 'Project config (noemata.json)', link: '/docs/reference/project-config/' },
                { label: 'Frame, view & page schema', link: '/docs/reference/frame-schema/' },
                { label: 'Block reference', link: '/docs/reference/block-reference/' },
                { label: 'Expression reference', link: '/docs/reference/expression-reference/' },
                { label: 'Record conventions', link: '/docs/reference/record-conventions/' },
              ],
            },
          ],
        }),
      ],
});
