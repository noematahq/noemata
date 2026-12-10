# @noemata/website

The marketing site for [noemata.sh](https://noemata.sh), built with **Astro + Tailwind v4**
and deployed to **Cloudflare Pages**. The same build serves **noemata.sh** / www and
**preview.noemata.sh**.

## Commands

| Command               | Action                                                           |
| --------------------- | ---------------------------------------------------------------- |
| `pnpm dev`            | Start the dev server with hot reload                             |
| `pnpm build`          | Build the site to `dist/`                                        |
| `pnpm preview`        | Serve the last `dist/` locally                                   |
| `pnpm check`          | Type-check (`astro check`)                                       |
| `pnpm deploy:preview` | Build the site and deploy to the `noemata-preview` Pages project |
| `pnpm deploy:public`  | Build the site and deploy to the `noemata` Pages project         |

Both deploy scripts pass `--branch main`, so Wrangler creates a production deployment
regardless of the checked-out branch.

Run them from this directory, or with `pnpm --filter @noemata/website <command>` from
the repo root. `dev`/`preview` listen on `4321 + <worktree offset>` (`4321` in the main
tree).

## Layout

| Path                     | What                                                      |
| ------------------------ | --------------------------------------------------------- |
| `src/pages/`             | Routes — `/` (landing), `/docs`, `/blog`                  |
| `src/components/`        | Landing-page components                                   |
| `src/layouts/base.astro` | HTML shell: fonts, `global.css`, copy-to-clipboard script |
| `src/styles/global.css`  | Tailwind import + brand `@theme` tokens                   |

Icons are [`@lucide/astro`](https://lucide.dev/guide/packages/lucide-astro) components;
the GitHub mark is `src/components/BrandGithub.astro` (Lucide has no brand icons).

## One-time Cloudflare setup

```sh
wrangler pages project create noemata-preview --production-branch main
wrangler pages project create noemata --production-branch main
```

Add the custom domains under each project (preview.noemata.sh → `noemata-preview`;
noemata.sh + www.noemata.sh → `noemata`); since the DNS zone is on Cloudflare, the CNAMEs
and TLS certs are provisioned automatically.

The D1 database `noemata-subscribers` contains email addresses collected by the former
coming-soon site in its `subscribers` table. No code in this repository reads or writes
that database.

## Type-checking

`pnpm check` runs `astro check` over `src/`.
