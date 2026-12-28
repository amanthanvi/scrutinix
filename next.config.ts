import path from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// CSP (script-src nonce + narrow connect-src) is set per-request in proxy.ts.
// Static headers() cannot supply a fresh nonce, so CSP lives only there.
const securityHeaders = [
  {
    key: "Permissions-Policy",
    value: "camera=(), geolocation=(), microphone=()",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // `next dev` otherwise rewrites AGENTS.md/CLAUDE.md with a managed
  // agent-rules block on every run; this repo curates those files by hand.
  agentRules: false,
  // The same for its upgrade reminders, which also stop an agent's first
  // `next dev` or `next build` when one is due.
  experimental: { agentUpgrade: false },
  turbopack: {
    root: rootDir,
  },
  // The local URL classifier: keep the ONNX runtime native and make sure the
  // bundled model weights ride along with the analyze routes.
  serverExternalPackages: ["onnxruntime-node"],
  outputFileTracingIncludes: {
    // Share images read Geist from the installed package and the vendored
    // Newsreader cuts from fonts/newsreader (lib/og/fonts.ts).
    "/og/result": [
      "./public/waterline.svg",
      "./node_modules/geist/dist/fonts/geist-sans/*.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Medium.ttf",
      "./fonts/newsreader/*.ttf",
    ],
    "/opengraph-image": [
      "./public/harbor.svg",
      "./node_modules/geist/dist/fonts/geist-sans/*.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Medium.ttf",
      "./fonts/newsreader/*.ttf",
    ],
    "/api/analyze/**": [
      "./lib/server/ml/model/**",
      // Trace the Vercel CPU runtime explicitly. The Linux installer also
      // downloads GPU libraries, which the URL model never uses.
      "./node_modules/onnxruntime-node/package.json",
      "./node_modules/onnxruntime-node/dist/**",
      "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node",
      "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1",
      "./node_modules/onnxruntime-common/package.json",
      "./node_modules/onnxruntime-common/dist/cjs/**",
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // Files in public/ are revalidated on every visit by default. The
        // opening view waits for these two decorative drawings.
        source: "/:drawing(harbor|sky).svg",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
