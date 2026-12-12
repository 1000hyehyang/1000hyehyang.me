import type { NextConfig } from "next";

import { DEFAULT_SITE_URL, IMAGE_HOST } from "./src/lib/config";

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: IMAGE_HOST,
        port: "",
        pathname: "/**",
      },
    ],
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [
          {
            type: "host",
            value: "1000hyehyang.me",
          },
        ],
        destination: `${DEFAULT_SITE_URL}/:path*`,
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
