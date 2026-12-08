/** @type {import('next').NextConfig} */
const nextConfig = {
  // tiktoken loads tiktoken_bg.wasm from its own directory at runtime. Bundled by webpack, that
  // path points into .next/server/chunks and production failed every /api/v1 route that embeds a
  // query with "Missing tiktoken_bg.wasm" (2026-12-08). Keep it a runtime require from
  // node_modules, and make sure the wasm ships in the serverless bundle.
  serverExternalPackages: ['tiktoken'],
  outputFileTracingIncludes: {
    '/api/**/*': ['./node_modules/tiktoken/tiktoken_bg.wasm'],
  },
  experimental: {
    webpackBuildWorker: true,
    parallelServerCompiles: true,
    parallelServerBuildTraces: true,
  },
  typescript: {
    // Skip type checking during build to speed things up
    ignoreBuildErrors: true,
  },
  eslint: {
    // Skip linting during build
    ignoreDuringBuilds: true,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'i.ytimg.com',
        port: '',
        pathname: '/vi/**',
      },
      {
        protocol: 'https',
        hostname: 'yt3.ggpht.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;