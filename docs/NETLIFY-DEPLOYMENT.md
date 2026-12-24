# HSF ERP — Netlify Deployment

## Existing frontend

This repository is a pnpm monorepo. The deployable frontend is `apps/web`.

## Recommended repository configuration

Keep the following files at the repository root:

- `package.json`
- `pnpm-lock.yaml`
- `pnpm-workspace.yaml`
- `netlify.toml`

Do not upload only the `apps/web` folder. Netlify needs the workspace files at the repository root so pnpm can resolve the monorepo correctly.

## Netlify settings

Connect the GitHub repository and use the `main` branch.

The repository already includes `netlify.toml`, so the Netlify UI should not override it.

```text
Production branch:   main
Base directory:      blank
Package directory:   blank
Build command:       blank in the UI
Publish directory:   blank in the UI
Functions directory: blank
```

Turbo builds the auth and database workspace exports before Next.js. Prisma
Client generation and the frontend build require no database connection or
`DATABASE_URL`. The committed frontend configuration still supplies a
credential-free loopback placeholder for historical compatibility; the API
build no longer needs one. The frontend configuration runs

```text
corepack pnpm exec turbo run build --filter=@hsf/web
```

and publishes:

```text
apps/web/.next
```

## Required runtime versions

```text
Node.js: 24.18.0
pnpm:    11.10.0
```

The repository pins these versions through `package.json`, `.node-version`, `.nvmrc`, and `netlify.toml`.

## First deployment checklist

1. Confirm `index` and application source files are under `apps/web`.
2. Confirm `pnpm-lock.yaml` is committed.
3. Confirm no `node_modules`, `.next`, `.turbo`, local environment files, or real HSF data are committed.
4. Push the repository root to GitHub.
5. Connect the GitHub repository in Netlify.
6. Leave UI build fields blank so `netlify.toml` remains authoritative.
7. Use **Clear cache and deploy site** after changing build settings.

## Expected install and build behavior

Netlify should detect the root `packageManager` value and install with pnpm. A successful build should include the Next.js build for `@hsf/web`.

If Netlify uses npm instead of pnpm, check that:

- `packageManager` remains `pnpm@11.10.0` in the root `package.json`;
- `pnpm-lock.yaml` is present at the repository root;
- Base directory and Package directory are blank;
- no conflicting build settings remain in the Netlify UI.

## Environment variables

The complete UI blueprint does not require live Supabase, database, or API credentials. Do not add production credentials merely to deploy the UI preview.

Functional milestones will document their own required environment variables before they are introduced.

## Local pre-deployment validation

Run with Node 24.18.0 and pnpm 11.10.0. `DATABASE_URL` is not required for
generation or builds; database-dependent commands still require it.

```powershell
pnpm install --frozen-lockfile
pnpm verify:structure
pnpm verify:sensitive
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:run
pnpm exec turbo run build --filter=@hsf/web
```

Only claim a production-ready build after these commands complete successfully in a correctly provisioned environment.

## G1-I4H-A backend health rehearsal

On 3 December 2026 the owner reported that the separate `hsferp-api`
project is Private on the institutional credit-based Free team, with
Git builds stopped. Its initial deployment used the frontend build
settings. The root 404 alone cannot verify the NestJS entry.

Use the settings below for the backend only, after separate approval.
The API-specific configuration takes precedence when the project selects
`apps/api` as its package directory. The root build base preserves the
shared pnpm workspace. Keep the existing frontend's project configuration.

| Backend setting   | Value                                                  |
| ----------------- | ------------------------------------------------------ |
| Repository        | `SaifulIslamDS/HSF_ERP`                                |
| Production branch | `main`                                                 |
| Base directory    | Repository root                                        |
| Package directory | `apps/api`                                             |
| Build command     | `corepack pnpm exec turbo run build --filter=@hsf/api` |
| Publish directory | `apps/api/public`                                      |
| Server entry      | `apps/api/netlify/server/index.mjs`                    |

The backend config pins Node.js 24.18.0 for the build and uses the root
pnpm 11.10.0 pin with a frozen lockfile. The backend-only hoisted install
lets the Server bundler include NestJS peer dependencies. Netlify binds the exported Node
server to its assigned port. The native route is `/api/v1/health`, in
`cmh` (Ohio), with `small` instances and scale 0–1. The only published
static file is `robots.txt`. The Server archive explicitly includes the
two compiled health files and the API package's ESM metadata.

### One draft after approval

1. The owner verifies the site ID, `Private` visibility for production
   and previews, stopped builds, remaining credits, and the current
   published deployment's ID. For the backend publication lock, use
   the Deploys list and look for **Lock** or the locked state. Stopped
   builds and a publishing lock are separate controls. Record the
   lock status and keep the published deployment in place.
2. Work from the exact reviewed source. Verify that the API-specific
   config resolves to the API build, the static path above and the
   health-only Server entry. Keep provider and database settings absent.
   Use a Netlify CLI version with native Server support. Version
   27.21.0 includes shared Server entry resolution with Netlify Build.
3. With separate deployment approval, the signed-in Team Owner can
   build from a fresh Linux checkout and upload one draft while Git
   builds stay stopped. The CLI builds locally using the installed
   workspace dependencies:

   ```bash
   corepack pnpm install --frozen-lockfile --config.node-linker=hoisted
   netlify deploy --filter @hsf/api --site "VERIFIED_HSFERP_API_SITE_ID" --context deploy-preview
   ```

   Use the returned draft permalink. Omit publication and remote build
   flags. If the CLI offers to create a site, resolve a different
   configuration, or requires enabling builds, stop and review.

4. In the owner's signed-in session, verify that the draft returns
   `200` and `Cache-Control: no-store` for `GET /api/v1/health`. Expect
   `404` for the root, the ordinary API greeting and functional COM
   routes. Confirm that an unsigned-in request is denied by Netlify
   visibility. Confirm the published deploy ID and build status are
   unchanged, and record the draft's logs and health timing. A separate
   approval is required for publishing.

On Free, Team Owner access limits this to a single-owner rehearsal.
Functional integration still requires a separately verified access
path from the frontend and runtime-only secret controls. Keep the
Netlify draft free of credentials, OAuth, Supabase and institutional
records.

[Netlify monorepos](https://docs.netlify.com/build/configure-builds/monorepos/) ·
[Server configuration](https://docs.netlify.com/build/server/configuration/) ·
[Stopped builds](https://docs.netlify.com/build/configure-builds/stop-or-activate-builds/) ·
[CLI draft deploy](https://cli.netlify.com/commands/deploy/) ·
[Publishing lock](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/#lock-a-published-deploy) ·
[Project visibility](https://docs.netlify.com/manage/security/secure-access-to-sites/project-visibility/)
