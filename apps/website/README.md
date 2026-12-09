# @noemata/website

The marketing site for [noemata.sh](https://noemata.sh): a static **Astro + Tailwind v4**
site deployed to **Cloudflare Pages**. It builds in two variants:

- **`preview`** (default) — the full canary site → **preview.noemata.sh**.
- **`public`** — the coming-soon site → **noemata.sh** / www: logo only (no nav,
  GitHub, docs, or blog), and the run command replaced by an email signup.

The variant comes from `NOEMATA_SITE_VARIANT` (`preview` | `public`); components
branch on it via `src/site.ts`.

## Commands

| Command               | Action                                                          |
| --------------------- | --------------------------------------------------------------- |
| `pnpm dev`            | Preview dev server, hot-reload                                  |
| `pnpm dev:public`     | Public dev server                                               |
| `pnpm build`          | Build the preview site to `dist/`                               |
| `pnpm build:public`   | Build the public site to `dist/`                                |
| `pnpm preview`        | Serve the last `dist/` locally                                  |
| `pnpm check`          | Type-check (`astro check`)                                      |
| `pnpm deploy:preview` | Build preview and deploy to the `noemata-preview` Pages project |
| `pnpm deploy:public`  | Build public and deploy to the `noemata` Pages project          |

Run them from this directory, or with `pnpm --filter @noemata/website <command>` from
the repo root. `dev`/`preview` listen on `4321 + <worktree offset>` (`4321` in the main
tree).

## Layout

| Path                              | What                                                      |
| --------------------------------- | --------------------------------------------------------- |
| `src/site.ts`                     | The `preview` / `public` variant flag                     |
| `src/pages/`                      | Routes — `/` (landing), `/docs`, `/blog`                  |
| `src/components/`                 | Landing-page components                                   |
| `src/components/SignupForm.astro` | Public email signup (Turnstile + posts to the function)   |
| `functions/api/subscribe.ts`      | Cloudflare Pages Function: email → D1 (public site only)  |
| `src/layouts/base.astro`          | HTML shell: fonts, `global.css`, copy-to-clipboard script |
| `src/styles/global.css`           | Tailwind import + brand `@theme` tokens                   |

Icons are [`@lucide/astro`](https://lucide.dev/guide/packages/lucide-astro) components;
the GitHub mark is `src/components/BrandGithub.astro` (Lucide has no brand icons).

## Public site: email signup

The public hero and CTA show an email form that POSTs to the `/api/subscribe` Pages
Function, which verifies an invisible **Cloudflare Turnstile** token and inserts the
email into a D1 `subscribers` table (`schema.sql`).

`astro dev` / `astro preview` don't run Pages Functions, so the form only stores
submissions on a deployed site or under `wrangler pages dev` (see below).

### One-time Cloudflare setup

```sh
# 1. Create both Pages projects.
wrangler pages project create noemata-preview --production-branch main
wrangler pages project create noemata --production-branch main

# 2. Create the subscribers D1 database and apply the schema.
wrangler d1 create noemata-subscribers
wrangler d1 execute noemata-subscribers --remote --file=./schema.sql

# 3. On the `noemata` project (dashboard → Settings → Functions):
#    - bind the D1 database as `DB`
#    - add the Turnstile secret: wrangler pages secret put TURNSTILE_SECRET_KEY --project-name noemata
```

Create the Turnstile sitekey as a **Managed** (or Invisible) widget — the form renders it
with `appearance: 'interaction-only'` + `execution: 'execute'`, so it stays hidden and only
runs on submit. Set `PUBLIC_TURNSTILE_SITEKEY` (the sitekey) in the build environment —
e.g. `apps/website/.env` or exported before `pnpm deploy:public`. Without it the build uses
Cloudflare's always-passing test key — fine for local UI work, **not** for production.

Finally, add the custom domains under each project (preview.noemata.sh → `noemata-preview`;
noemata.sh + www.noemata.sh → `noemata`); since the DNS zone is on Cloudflare, the CNAMEs
and TLS certs are provisioned automatically.

### Testing the signup function locally

```sh
pnpm build:public
wrangler d1 execute noemata-subscribers --local --file=./schema.sql   # once
# Cloudflare's published always-passing Turnstile test secret key, for local testing only.
echo 'TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA' > .dev.vars
wrangler pages dev dist --d1 DB=noemata-subscribers
```

## Type-checking

`pnpm check` runs `astro check` over `src/`. The Pages Functions in `functions/` use
Cloudflare worker globals and have their own `functions/tsconfig.json` (editor-checked);
they're excluded from `astro check`.
