import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/site-url";

export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();

  return ["", "/about", "/privacy"].map((path) => ({
    url: `${siteUrl}${path}`,
  }));
}
