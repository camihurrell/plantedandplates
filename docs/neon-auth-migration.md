# Neon Auth SDK migration

**Status:** implemented using `@neon/auth@0.8.2`.

## Changes

- Replaced deprecated `@neondatabase/auth@0.7.0-beta` with `@neon/auth@0.8.2`.
- Updated the browser import in `auth.js`. The application continues to use
  the default Better Auth vanilla client and the same `createAuthClient(url)`,
  `signUp.email`, `signIn.email`, `signOut`, and `getSession` methods.
- Kept the JWT extraction helper: the JWT plugin response uses
  `data.token`, while the cached Better Auth session exposes the JWT at
  `data.session.token`.
- Kept server-side JWT verification in `server.mjs` unchanged. It verifies
  Neon-issued EdDSA tokens against Neon JWKS with `jose`; this is independent
  of the browser SDK package name.
- Removed root-level Better Auth and Zod overrides. The successor SDK declares
  compatible Better Auth dependency ranges; npm should resolve its supported
  dependency tree without forcing versions outside the SDK's declarations.
- Regenerated `package-lock.json` with Node 22/npm in CI rather than editing
  resolved dependency records by hand.

## Compatibility requirement

The `@neon/auth@0.8.1+` release line requires a Neon Auth server running
Better Auth 1.7.12 or later. Confirm the Neon Auth deployment meets that
minimum before promoting this build to production. A successful package build
does not prove that a live managed-auth server has the required version.

## Verification

The repository CI workflow runs:

1. `npm ci` against the regenerated lockfile.
2. `npm test`, including the JWT extraction regression tests and backend
   authentication/payment tests.
3. `npm run build`.

After the preview deploy, manually verify signup, email verification (if
enabled), login, session restoration after reload, token retrieval, a protected
API request, and logout against the configured Neon Auth project. Confirm the
preview origin is included in Neon Auth trusted domains. Do not promote to
production until these live checks pass.

## Upstream references

- [Successor SDK README](https://github.com/neondatabase/neon-pkgs/tree/main/packages/auth)
- [Successor SDK changelog](https://github.com/neondatabase/neon-pkgs/blob/main/packages/auth/CHANGELOG.md)
- [Deprecated SDK migration notice](https://github.com/neondatabase/neon-js)
