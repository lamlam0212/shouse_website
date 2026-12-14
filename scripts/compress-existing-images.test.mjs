import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compressBuffer, compressedPath, formatBytes, MAX_DIMENSION } from "./compress-existing-images.mjs";

const NEW_ID = "11111111-2222-4333-8444-555555555555";

describe("compressedPath", () => {
  it("giữ thư mục, thay UUID cũ bằng UUID mới và đổi đuôi .webp", () => {
    expect(compressedPath("products/p1/images/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg", NEW_ID))
      .toBe(`products/p1/images/${NEW_ID}.webp`);
    expect(compressedPath("categories/c1/cover-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png", NEW_ID))
      .toBe(`categories/c1/cover-${NEW_ID}.webp`);
    expect(compressedPath("site/hero-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.JPEG", NEW_ID))
      .toBe(`site/hero-${NEW_ID}.webp`);
  });

  it("thêm UUID nếu tên cũ không có", () => {
    expect(compressedPath("site/hero.jpg", NEW_ID)).toBe(`site/hero-${NEW_ID}.webp`);
  });
});

describe("compressBuffer", () => {
  it("thu nhỏ ảnh lớn về tối đa 2000px và chuyển sang WebP", async () => {
    const input = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#5B963B" } }).jpeg().toBuffer();
    const result = await compressBuffer(sharp, input);
    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(MAX_DIMENSION);
    expect(metadata.height).toBe(1500);
    expect(result.before).toBe("4000×3000");
    expect(result.after).toBe("2000×1500");
  });

  it("giữ nền trong suốt của ảnh PNG", async () => {
    const input = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const result = await compressBuffer(sharp, input);
    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.hasAlpha).toBe(true);
    expect(metadata.width).toBe(300);
  });

  it("bỏ qua ảnh động", async () => {
    const frame = (background) => sharp({ create: { width: 20, height: 20, channels: 4, background } }).png().toBuffer();
    const input = await sharp([await frame("#ffffff"), await frame("#000000")], { join: { animated: true } }).webp().toBuffer();
    expect((await compressBuffer(sharp, input)).skipped).toBeTruthy();
  });
});

describe("formatBytes", () => {
  it("hiển thị KB và MB dễ đọc", () => {
    expect(formatBytes(512 * 1024)).toBe("512 KB");
    expect(formatBytes(4.2 * 1024 * 1024)).toBe("4.2 MB");
  });
});
