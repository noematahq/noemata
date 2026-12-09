import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { docsSchema } from '@astrojs/starlight/schema';
import { docsContentDir } from '@noemata/docs/node/docs_content_dir.ts';

/**
 * Documentation guides sourced from the `@noemata/docs` package and rendered by
 * Starlight under `/docs/*`.
 *
 * Each guide is a Markdown file under `<docsContentDir>/docs/` with
 * `title`/`description` frontmatter that `docsSchema()` validates. Sourcing
 * through the package's `docsContentDir` export (rather than a hardcoded path)
 * keeps `@noemata/docs` a real dependency.
 */
const docs = defineCollection({
  loader: glob({ pattern: 'docs/**/*.md', base: docsContentDir }),
  schema: docsSchema(),
});

/**
 * Blog posts under `src/content/blog/`, listed at `/blog` and rendered at
 * `/blog/<file name>`.
 *
 * - `description`: the summary shown in the list and under the post title.
 * - `thumbnail`: a 2× image, shown in the list at half its pixel size.
 * - `hero`: an optional 2× image shown below the post title.
 */
const blog = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/blog' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      description: z.string(),
      date: z.coerce.date(),
      thumbnail: image(),
      hero: image().optional(),
    }),
});

export const collections = { docs, blog };
