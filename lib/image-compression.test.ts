import { describe, expect, it } from "vitest";
import { fitWithin, MAX_IMAGE_DIMENSION, webpFileName } from "./image-compression";

describe("fitWithin", () => {
  it("giữ nguyên ảnh đã đủ nhỏ", () => {
    expect(fitWithin(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(fitWithin(MAX_IMAGE_DIMENSION, 500)).toEqual({ width: MAX_IMAGE_DIMENSION, height: 500 });
  });

  it("thu nhỏ ảnh ngang theo đúng tỷ lệ", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500 });
  });

  it("thu nhỏ ảnh dọc theo đúng tỷ lệ", () => {
    expect(fitWithin(3024, 4032)).toEqual({ width: 1500, height: 2000 });
  });

  it("không trả về kích thước bằng 0", () => {
    expect(fitWithin(10000, 1)).toEqual({ width: 2000, height: 1 });
  });
});

describe("webpFileName", () => {
  it("đổi phần mở rộng sang .webp", () => {
    expect(webpFileName("anh-san-pham.JPG")).toBe("anh-san-pham.webp");
    expect(webpFileName("a.b.png")).toBe("a.b.webp");
    expect(webpFileName("khong-duoi")).toBe("khong-duoi.webp");
    expect(webpFileName(".png")).toBe("anh.webp");
  });
});
