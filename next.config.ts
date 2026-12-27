import { readFileSync } from "node:fs";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
const config: NextConfig = {
  poweredByHeader: false,
  // Only the explicit local Gym launcher supplies LAN hosts; no wildcard trust.
  ...(process.env.AMBERLY_GYM_LAB_ENABLED === "true"
    ? {
        allowedDevOrigins: (process.env.GYM_PREVIEW_HOSTS ?? "")
          .split(",")
          .filter((host) => /^\d+\.\d+\.\d+\.\d+$/.test(host)),
      }
    : {}),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};
export default function nextConfig(phase: string): NextConfig {
  if (phase !== PHASE_PRODUCTION_BUILD) return config;
  // Inline exactly the bytes served by this build, even on dynamic family routes.
  return {
    ...config,
    env: {
      AMBERLY_PUBLIC_RELEASE: readFileSync(
        "public/amberly-release.json",
        "utf8",
      ).trim(),
    },
  };
}
