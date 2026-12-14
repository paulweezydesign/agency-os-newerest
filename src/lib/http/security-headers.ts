/**
 * Response headers sent with every route. Each one only limits what another
 * site or the browser may do with a response. None changes how AgencyOS's own
 * pages load or run.
 *
 * The Content-Security-Policy has one directive on purpose. A policy that
 * limits scripts needs a nonce for the inline scripts Next.js writes:
 * https://nextjs.org/docs/15/app/guides/content-security-policy
 *
 * Strict-Transport-Security is not set here because Vercel sends it:
 * https://vercel.com/docs/cdn-security/encryption#support-for-hsts
 */
export type ResponseHeader = { key: string; value: string };

export const SECURITY_HEADERS: readonly ResponseHeader[] = [
  // No site may frame AgencyOS, so the approval queue cannot be clickjacked.
  // Browsers that support frame-ancestors use it and ignore X-Frame-Options.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/**
 * The value of `headers()` in next.config.ts: one rule that matches every path.
 * https://nextjs.org/docs/15/app/api-reference/config/next-config-js/headers
 */
export const securityHeaderRules = () => [
  { source: "/:path*", headers: SECURITY_HEADERS.map((header) => ({ ...header })) },
];
