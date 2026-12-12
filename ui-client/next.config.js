/** @type {import('next').NextConfig} */
const nextConfig = {
  // If we are using a reverse proxy, we might need to trust proxies or set assetPrefix
  // For now, simpler is better.
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: process.env.API_URL
          ? `${process.env.API_URL}/api/:path*`
          : "http://localhost:4000/api/:path*", // Proxy API requests to backend
      },
      {
        // Next.js acts as the single public gateway (port 3000): the LMS hits
        // /lti/* on the tunnel and we proxy it to the backend. Must use API_URL
        // so this resolves to the lti-server service inside Docker, not localhost.
        source: "/lti/:path*",
        destination: process.env.API_URL
          ? `${process.env.API_URL}/lti/:path*`
          : "http://localhost:4000/lti/:path*",
      },
    ];
  },
};

module.exports = nextConfig;
