// Builds the URL that hands the app's login to the web dashboard.
//
// The token goes in the URL FRAGMENT (#app_token=...), not the query string.
// A fragment is never sent to the server, so it stays out of Cloudflare and
// Render request logs, proxy logs and Referer headers; the dashboard
// (src/main.jsx) reads it client-side and strips it from the address bar.
// Any existing query string is preserved (e.g. a cache-buster).
export function buildDashboardHandoffUrl(base: string, token: string | null | undefined): string {
  if (!token) return base;
  const hashAt = base.indexOf('#');
  const clean = hashAt === -1 ? base : base.slice(0, hashAt);
  return `${clean}#app_token=${encodeURIComponent(token)}`;
}
