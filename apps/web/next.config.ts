import type { NextConfig } from "next";

// Security headers sent with every response (MVP-001 D-5). They are the same
// in every environment: nothing here depends on how the app is run.
//
// The Content-Security-Policy loads scripts, styles, images, fonts and
// connections from this origin only, and nothing may frame the app, embed a
// plugin, change the base URL, or post a form elsewhere. The browser never
// calls the identity provider itself, so connections stay on this origin.
// The App Router streams each page's hydration data in inline scripts whose
// content changes with every request, so they cannot be allowed by hash;
// 'unsafe-inline' for scripts is the minimal policy that hydrates without a
// per-request nonce, which would require every page to render dynamically.
// No 'unsafe-eval' and no inline style is allowed.
//
// Referrer-Policy is same-origin: no referrer ever leaves this origin. With
// no-referrer, browsers send "Origin: null" on a same-origin form post made
// before hydration, and Next.js refuses that as a cross-site Server Action.
//
// A header set here replaces the same header set by a route handler. The
// email confirmation handler sends its own stricter policy, framing,
// referrer and sniffing headers on every response, so it receives only the
// transport security header from here and keeps its own.
//
// MVP-001 S3: a voice memo plays through a short-lived signed URL that the
// server issues on the configured Supabase origin, so media loads only on
// exactly that origin: the public project URL the build already inlines,
// when it is a hosted project's HTTPS origin or the local stack's loopback
// origin. Any other value, or none, admits no media source at all.
const SUPABASE_ORIGIN =
  /^(?:https:\/\/[a-z]{20}\.supabase\.co|http:\/\/(?:127\.0\.0\.1|localhost):54321)$/;

function mediaSource(url: string | undefined): string {
  const origin = typeof url === "string" ? url.replace(/\/$/, "") : "";
  return SUPABASE_ORIGIN.test(origin) ? origin : "'none'";
}

// MVP-001 S9: the consultation room is the media provider's prebuilt page in
// a frame, so frames load only from exactly the configured provider origin,
// https://<label>.daily.co, where <label> is the server-side
// ROSUNO_DAILY_DOMAIN setting (read when the configuration loads) when it is
// a strict DNS label. Any other value, or none, admits no frame at all.
const DAILY_DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function frameSource(label: string | undefined): string {
  return typeof label === "string" && DAILY_DOMAIN_LABEL.test(label)
    ? `https://${label}.daily.co`
    : "'none'";
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  `media-src ${mediaSource(process.env.NEXT_PUBLIC_SUPABASE_URL)}`,
  `frame-src ${frameSource(process.env.ROSUNO_DAILY_DOMAIN)}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const TRANSPORT_SECURITY = {
  key: "Strict-Transport-Security",
  value: "max-age=31536000; includeSubDomains",
};

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  TRANSPORT_SECURITY,
];

// DEV-001 website and appearance studio: an appearance image
// (/appearance/assets/<sha256>.<png|jpg|webp>) is served with a policy that
// allows nothing at all and sandboxes the response, no framing, no sniffing
// and same-origin resource loading only. It replaces the page set for
// exactly the paths the image route answers (one segment under
// /appearance/assets/); every other path, any deeper or empty one included,
// keeps the full page set. DEV-001 pass 5 (Feature 4): an attorney's profile
// photo (/attorneys/<attorney>/photo/<sha256>.<png|jpg|webp>, exactly one
// segment under photo/) is served with the same set, for exactly the paths
// its route answers. DEV-001 release 5, pass 16c: a supporting document's
// staff preview (/staff/verification/documents/<resource>/preview, exactly
// one segment between documents/ and preview) likewise.
const ASSET_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: "default-src 'none'; frame-ancestors 'none'; sandbox",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  TRANSPORT_SECURITY,
];

// DEV-001 website and appearance studio: the studio's live preview. D3
// pending owner decision. Same-origin framing for the preview, and nothing
// more, in two rules kept together in this one constant:
// - the studio page itself (exactly /staff/appearance) may load frames of
//   this origin only (frame-src 'self' instead of the page policy's frame
//   source; the studio embeds no provider page); it stays unframeable;
// - a page response to an address with ?rz-preview=1 may be framed by this
//   origin only (frame-ancestors 'self' and X-Frame-Options SAMEORIGIN).
// Every other directive is unchanged, every other response keeps
// frame-src as configured, frame-ancestors 'none' and DENY, and nothing
// under /appearance/ (the stylesheets, the editor status, the images) is
// ever frameable. The preview loader blocks every activation inside the
// frame. If the owner declines D3, remove this constant and its one spread
// below: the studio then offers the preview in a new window instead.
const PREVIEW_FRAMING_RULES = [
  {
    source: "/staff/appearance",
    headers: [
      {
        key: "Content-Security-Policy",
        value: CONTENT_SECURITY_POLICY.replace(
          /frame-src [^;]+/,
          "frame-src 'self'",
        ),
      },
    ],
  },
  {
    source: "/((?!auth/confirm$|appearance/).*)",
    has: [{ type: "query" as const, key: "rz-preview", value: "1" }],
    headers: [
      {
        key: "Content-Security-Policy",
        value: CONTENT_SECURITY_POLICY.replace(
          "frame-ancestors 'none'",
          "frame-ancestors 'self'",
        ),
      },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
    ],
  },
];

// DEV-001 pass 7 (PASS6-SPEC §5; PASS3 N-P2, G3 §5.10): a deployment whose
// configured environment class is a non-production one (exactly
// "development" or "staging", read when the configuration loads, like the
// frame source above) asks crawlers not to index or follow anything it
// serves. Production, and a configuration naming no class, send no such
// header, so it is never sent by production. (The Staging access gate also
// marks every gated response at run time; app/robots.ts disallows crawling
// outside production.)
const NOT_INDEXED_CLASSES: readonly string[] = ["development", "staging"];
const NOT_INDEXED_RULES = NOT_INDEXED_CLASSES.includes(
  process.env.ROSUNO_ENVIRONMENT_CLASS ?? "",
)
  ? [
      {
        source: "/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ]
  : [];

const nextConfig: NextConfig = {
  // next dev writes AGENTS.md and CLAUDE.md into the app whenever it detects a
  // coding agent, and Replit's REPL_ID counts as one. Keep that generation off
  // so generated files never become repository state.
  agentRules: false,
  // Build and dev output goes to dist/, which the root .gitignore already
  // ignores. Prettier reads that file too, so format:check never scans output.
  distDir: "dist",
  // DEV-001 (hosted E2E r116 R2): a Server Action request body may be at
  // most 2 MB instead of the 1 MB default, so a file over an upload's own
  // ceiling (1,000,000 bytes for documents and evidence, 900,000 for images)
  // still reaches its action and gets that field's own message; the rest is
  // room for the multipart boundaries, part headers and the form's other
  // fields. Each action still checks its own ceiling before reading a file,
  // and Next.js refuses a larger body before any action runs.
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  async headers() {
    return [
      {
        source:
          "/((?!auth/confirm$|appearance/assets/[^/]+$|attorneys/[^/]+/photo/[^/]+$|staff/verification/documents/[^/]+/preview$).*)",
        headers: SECURITY_HEADERS,
      },
      { source: "/auth/confirm", headers: [TRANSPORT_SECURITY] },
      { source: "/appearance/assets/:asset", headers: ASSET_HEADERS },
      ...PREVIEW_FRAMING_RULES,
      // DEV-001 pass 5 (Feature 4): the profile photo route, last, so a
      // photo keeps exactly the image set even at a preview address.
      {
        source: "/attorneys/:attorney/photo/:asset",
        headers: ASSET_HEADERS,
      },
      // DEV-001 pass 16c: a supporting document's staff preview, last too,
      // so it keeps exactly the image set even at a preview address.
      {
        source: "/staff/verification/documents/:resource/preview",
        headers: ASSET_HEADERS,
      },
      // DEV-001 pass 7: non-production only (see NOT_INDEXED_RULES).
      ...NOT_INDEXED_RULES,
    ];
  },
};

export default nextConfig;
