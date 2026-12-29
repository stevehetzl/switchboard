import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // LangSmith, which LangGraph brings along, imports the optional `ws` if it is there. Bundling that
  // import fails; left to Node, it works without the package.
  serverExternalPackages: ["langsmith"],
};

export default nextConfig;
