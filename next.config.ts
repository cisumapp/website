import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    async rewrites() {
        return [
            {
                source: "/ingest/static/:path*",
                destination: "https://eu-assets.i.posthog.com/static/:path*",
            },
            {
                source: "/ingest/array/:path*",
                destination: "https://eu-assets.i.posthog.com/array/:path*",
            },
            {
                source: "/ingest/:path*",
                destination: "https://eu.i.posthog.com/:path*",
            },
        ];
    },
    // The wasm module is opened with fs.readFile from a computed path, which file tracing can't see:
    // without this the Vercel function has no ProviderSDKWasm.wasm and every search fails with ENOENT.
    outputFileTracingIncludes: {
        "/api/music/**": ["./src/wasm/**"],
    },
    skipTrailingSlashRedirect: true,
    allowedDevOrigins: ["192.168.31.191"],
    images: {
        qualities: [75, 90],
    },
};

export default nextConfig;