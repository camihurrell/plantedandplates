# Neon Auth SDK migration plan

**Status:** planned; this change does not alter the installed SDK or lockfile.

## Why migrate

The application currently depends on `@neondatabase/auth@0.7.0-beta`. Neon marked
`@neondatabase/auth` deprecated in its final `0.7.1-beta` release and directs
consumers to the successor package, `@neon/auth`. The successor package has
continued versioning from the previous package and is currently `0.8.2`.

References:

- [Successor SDK README](https://github.com/neondatabase/neon-pkgs/tree/main/packages/auth)
- [Successor SDK changelog](https://github.com/neondatabase/neon-pkgs/blob/main/packages/auth/CHANGELOG.md)
- [Previous SDK final changelog](https://github.com/neondatabase/neon-js/blob/main/packages/auth/CHANGELOG.md)

## Expected application changes

1. Replace the `@neondatabase/auth` dependency with `@neon/auth` at a reviewed
   release (the repository was checked against `0.8.2`).
2. Change the import in `auth.js` from `@neondatabase/auth` to `@neon/auth`.
   The app uses the default Better Auth client, so its existing
   `createAuthClient(url)`, `signUp.email`, `signIn.email`, `signOut`,
   `getSession`, and JWT plugin usage should remain on the Better Auth API.
3. Regenerate `package-lock.json` with the repository's npm version; do not
   hand-edit resolved package entries.
4. Remove the current root overrides for `better-auth` and
   `@better-auth/drizzle-adapter`. The successor SDK declares compatible
   Better Auth dependency ranges and explicitly advises against exact pins or
   overrides for Better Auth and its plugins. Review the separate `zod`
   override against the resolved dependency tree before removing or retaining it.
5. Run `npm ls @neon/auth better-auth @better-auth/core
   @better-auth/oauth-provider @better-auth/utils @better-fetch/fetch
   better-call zod` and resolve duplicate or incompatible Better Auth packages.
6. Run the full test suite and build. In a Vercel preview, verify signup,
   email verification (if enabled), login, logout, returning sessions, JWT
   retrieval, and a protected API request. Confirm the configured Neon Auth
   trusted origin and test both tokens with and without `aud`.
7. Deploy only after preview verification; keep the existing server-side JWKS
   verification independent of the browser SDK migration.

## Important API detail

The successor package's `createAuthClient(url)` returns the default Better Auth
client. Its Neon JWT plugin is included by the SDK. The backend token helper
must continue to accept the JWT plugin response at `data.token` and the cached
session value at `data.session.token`; do not substitute Better Auth's generic
`access_token` field.

The current `server.mjs` verifies Neon JWTs directly with `jose` and Neon JWKS.
That server-side verification does not depend on the browser SDK package name
and should not be rewritten as part of the dependency migration.

## Why this is a separate change

This repository currently pins an older beta SDK and has root-level dependency
overrides. A package-name swap without regenerating and inspecting the lockfile
could leave mixed Better Auth versions or break the build. Keep this migration
isolated from the JWT fallback/documentation fix so it can be reviewed and
tested as its own compatibility change.
