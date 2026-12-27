import type { NextConfig } from "next";

// Keep the isolated local demonstration build cache away from the ordinary
// production `.next` output so a management demo never reuses or overwrites it.
const localSyntheticDemo =
  process.env.NODE_ENV !== "production" && process.env.HSF_DEMO_MODE?.trim() === "local-synthetic";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The institutional pilot reads PostgreSQL from the server runtime only.
  serverExternalPackages: ["@prisma/client", "@prisma/adapter-pg", "pg"],
  // Verified TLS loads the official Supabase root CA from the server bundle.
  // Keep the public certificate in the route trace as packaged evidence too.
  outputFileTracingIncludes: {
    "/auth/com/**": ["./public/certs/supabase-prod-ca-2021.crt"],
  },
  ...(localSyntheticDemo ? { distDir: ".next-demo" } : {}),
};

export default nextConfig;
