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
  experimental: {
    // Next 16.5 also writes an upgrade-reminders block into those files
    // unless this is false.
    agentUpgrade: false,
  },
  turbopack: {
    root: rootDir,
  },
  // The local URL classifier: keep the ONNX runtime native and make sure the
  // bundled model weights ride along with the analyze routes.
  serverExternalPackages: ["@huggingface/transformers", "onnxruntime-node"],
  outputFileTracingIncludes: {
    // Share images read Geist from the installed package and the vendored
    // Newsreader cuts from fonts/newsreader (lib/og/fonts.ts).
    "/og/result": [
      "./node_modules/geist/dist/fonts/geist-sans/*.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Medium.ttf",
      "./fonts/newsreader/*.ttf",
    ],
    "/opengraph-image": [
      "./node_modules/geist/dist/fonts/geist-sans/*.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Medium.ttf",
      "./fonts/newsreader/*.ttf",
    ],
    "/api/analyze/**": [
      "./lib/server/ml/model/**",
      // transformers loads the runtime via createRequire(), which file tracing
      // cannot follow. Ship it by hand: JS + the Vercel (linux-x64) CPU
      // binaries only. Name them exactly: on linux-x64 the postinstall also
      // drops ~250MB of CUDA providers into that directory.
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
    ];
  },
};

export default nextConfig;
