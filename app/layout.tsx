import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import { SectionLink } from "@/components/scrutinix/section-link";

import "@/app/globals.css";
import "@/app/scrutinix.css";
import { ThemeProvider } from "next-themes";
import { ScannerVisitScope } from "@/components/scrutinix/scanner-visit";
import { Announcer } from "@/components/ui/announcer";
import { LazyToaster } from "@/components/ui/lazy-toaster";
import { getSiteUrl } from "@/lib/site-url";

const siteUrl = getSiteUrl();

// Newsreader (SIL OFL 1.1), built by scripts/build-display-fonts.sh.
const newsreader = localFont({
  src: [
    {
      path: "../fonts/newsreader/newsreader-400-opsz16.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../fonts/newsreader/newsreader-600-opsz60.woff2",
      weight: "600",
      style: "normal",
    },
  ],
  variable: "--font-newsreader",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
  adjustFontFallback: "Times New Roman",
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "Scrutinix — Is this link what it says it is?",
  description:
    "See which site a link belongs to. Check it for phishing, malware and other threats before you open it.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: [
      {
        url: "/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  manifest: "/site.webmanifest",
  // No `images` here: app/opengraph-image.tsx supplies the default card on
  // every page (hashed URL, alt, size), and Next copies it to twitter:image.
  // Setting `images` would replace it with a bare URL and no alt text.
  openGraph: {
    title: "Scrutinix — Is this link what it says it is?",
    description: "Eight separate checks, one plain verdict.",
    url: siteUrl,
    siteName: "Scrutinix",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#08182d" },
    { media: "(prefers-color-scheme: light)", color: "#ddf2ff" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Reading headers forces dynamic render so Next can apply the proxy nonce.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={newsreader.variable} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <SectionLink targetId="main-content" className="sx-skip-link">
          Skip to content
        </SectionLink>
        <ThemeProvider
          attribute="class"
          disableTransitionOnChange
          nonce={nonce}
        >
          <div className="scrutinix-theme">
            <ScannerVisitScope>{children}</ScannerVisitScope>
          </div>
          <Announcer />
          <LazyToaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
