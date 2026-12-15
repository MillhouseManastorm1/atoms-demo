import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Blueprint v4.1 §2.1: Docker images are built from the standalone server bundle.
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // postgres.js is a Node-only driver: keep it out of the webpack server bundle
  // so the (edge) instrumentation pass never tries to resolve `net` / `tls`.
  serverExternalPackages: ['postgres', 'drizzle-orm'],
  // `src/instrumentation.ts` is compiled for BOTH the node and edge runtimes.
  // The migration path it imports on demand reaches `drizzle-orm/migrator`, which
  // requires `node:crypto` — unbundleable for the edge pass. That import is
  // guarded by `NEXT_RUNTIME === 'nodejs'` at runtime, so resolving these as
  // externals for the non-node passes is safe and keeps `next dev` working.
  webpack: (config, { isServer, nextRuntime }) => {
    if (!isServer || nextRuntime === 'edge') {
      const nodeOnly = new Set([
        'drizzle-orm/migrator',
        'drizzle-orm/postgres-js/migrator',
        'postgres',
      ]);
      const previous = Array.isArray(config.externals) ? config.externals : [];
      config.externals = [
        ...previous,
        (data: { request?: string }, callback: (err?: Error | null, result?: string) => void) => {
          const request = data.request ?? '';
          // Node builtins are unresolvable in the edge pass; the module that uses
          // them is only ever executed under the node runtime.
          if (request.startsWith('node:') || nodeOnly.has(request)) {
            callback(null, `commonjs ${request}`);
            return;
          }
          callback();
        },
      ];
    }
    return config;
  },
  logging: {
    fetches: { fullUrl: false },
  },
};

export default nextConfig;
