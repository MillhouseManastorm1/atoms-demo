import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Blueprint v4.1 §2.1: Docker images are built from the standalone server bundle.
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // postgres.js is a Node-only driver: keep it out of the webpack server bundle
  // so the (edge) instrumentation pass never tries to resolve `net` / `tls`.
  serverExternalPackages: ['postgres', 'drizzle-orm'],
  // The M0 NDJSON stream must not be buffered/optimised by the framework.
  experimental: {
    // Route handlers stream by default; nothing extra required for M0.
  },
  logging: {
    fetches: { fullUrl: false },
  },
};

export default nextConfig;
