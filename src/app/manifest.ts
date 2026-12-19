import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Anti-Selek",
    short_name: "Anti-Selek",
    description: "Schedule matches, track scores, and maintain player ratings",
    start_url: "/",
    scope: "/",
    related_applications: [{ platform: "webapp", url: "/manifest.webmanifest" }],
    display: "standalone",
    orientation: "any",
    background_color: "#fffaf3",
    theme_color: "#fffaf3",
    categories: ["sports", "utilities"],
    icons: [
      {
        src: "/shuttle-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/shuttle-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
