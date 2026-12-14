import type { NextConfig } from "next";

function getSupabaseImagePatterns() {
  const value = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!value) return [];

  try {
    const url = new URL(value);
    const protocol = url.protocol.slice(0, -1);
    if (protocol !== "http" && protocol !== "https") return [];

    const source = {
      protocol,
      hostname: url.hostname,
      port: url.port,
    } as const;

    return [
      { ...source, pathname: "/storage/v1/object/sign/product-assets/**" },
      { ...source, pathname: "/storage/v1/object/public/product-assets/**" },
    ];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "52mb" },
  },
  images: {
    // WebP mã hóa nhanh hơn AVIF khoảng 50%, ảnh lần đầu hiện nhanh hơn.
    formats: ["image/webp"],
    // Giữ ảnh đã tối ưu 1 ngày; trước đây 60 giây khiến ảnh bị xử lý lại liên tục.
    minimumCacheTTL: 86400,
    remotePatterns: getSupabaseImagePatterns(),
  },
};

export default nextConfig;
