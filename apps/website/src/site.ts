type SiteVariant = 'preview' | 'public';

/**
 * Which build of the site this is, from `NOEMATA_SITE_VARIANT` (default
 * `preview`).
 *
 * - `preview` — the full canary site (preview.noemata.sh): nav, GitHub, docs,
 *   blog, and the `npm install` command.
 * - `public` — the coming-soon site (noemata.sh): none of the above; the install
 *   command is replaced by an email signup, and `/docs` and `/blog` redirect to
 *   `/`.
 */
const variant: SiteVariant = process.env.NOEMATA_SITE_VARIANT === 'public' ? 'public' : 'preview';

export const isPublicSite = variant === 'public';
