/**
 * Extract the Neon JWT from Better Auth's JWT plugin response or cached session.
 * The plugin returns data.token; getSession() stores the same JWT at
 * data.session.token. Better Auth's generic access_token field is not used here.
 */
export function getNeonAuthToken(result) {
  const token = result?.data?.token || result?.data?.session?.token;
  return typeof token === 'string' && token.trim() ? token : null;
}
