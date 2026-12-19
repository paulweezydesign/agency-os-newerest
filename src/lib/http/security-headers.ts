/**
 * Response headers. Each one only limits what another site or the browser may do
 * with a response.
 *
 * Every page gets its Content-Security-Policy from src/middleware.ts, with a nonce
 * made for that request: the policy lets a script or style run only if it carries
 * the nonce, and Next.js writes it on its own scripts while it renders the request
 * (https://nextjs.org/docs/15/app/guides/content-security-policy). API routes and
 * the files Next.js serves itself are not pages; next.config.ts sends them a policy
 * that only forbids framing.
 *
 * Strict-Transport-Security is not set here because Vercel sends it:
 * https://vercel.com/docs/cdn-security/encryption#support-for-hsts
 */
export type ResponseHeader = { key: string; value: string };

/** Sent with every response, besides a Content-Security-Policy. */
export const SECURITY_HEADERS: readonly ResponseHeader[] = [
  // No site may frame AgencyOS, so the approval queue cannot be clickjacked.
  // Browsers that support frame-ancestors use it and ignore X-Frame-Options.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const FRAME_POLICY: ResponseHeader = { key: "Content-Security-Policy", value: "frame-ancestors 'none'" };

// The paths that get no page policy: API routes, which the middleware leaves alone, and
// the paths its matcher leaves out. `/api` alone is not an API route but a page that
// is not found.
const NOT_PAGES = ["/api/:path+", "/_next/static/:path*", "/_next/image", "/favicon.ico"];

/**
 * The Content-Security-Policy of a page. `next dev` needs eval for its debugging aids
 * and adds inline styles of its own, so development allows both.
 * upgrade-insecure-requests is left out: every source is 'self', which Vercel serves
 * over HTTPS only, so it would upgrade nothing.
 */
export const pageContentSecurityPolicy = (nonce: string, development: boolean) =>
  [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

/**
 * The value of `headers()` in next.config.ts.
 * https://nextjs.org/docs/15/app/api-reference/config/next-config-js/headers
 */
export const securityHeaderRules = () => [
  { source: "/:path*", headers: SECURITY_HEADERS.map((header) => ({ ...header })) },
  ...NOT_PAGES.map((source) => ({ source, headers: [{ ...FRAME_POLICY }] })),
];
