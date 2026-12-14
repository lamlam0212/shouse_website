// Nén ảnh ngay trên trình duyệt của quản trị viên trước khi tải lên.
// Ảnh nhẹ hơn giúp website hiển thị nhanh hơn. Nếu nén không được hoặc không nhẹ hơn,
// giữ nguyên ảnh gốc; server vẫn kiểm tra lại định dạng và dung lượng như cũ.

export const MAX_IMAGE_DIMENSION = 2000;
const WEBP_QUALITY = 0.82;

/** Kích thước mới, giữ nguyên tỷ lệ, cạnh dài nhất không vượt quá `max`. */
export function fitWithin(width: number, height: number, max = MAX_IMAGE_DIMENSION) {
  const longest = Math.max(width, height);
  if (longest <= max) return { width, height };
  const scale = max / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Đổi phần mở rộng tên file sang .webp. */
export function webpFileName(name: string) {
  const base = name.replace(/\.[^./\\]+$/, "") || "anh";
  return `${base}.webp`;
}

function canvasToWebp(canvas: HTMLCanvasElement) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", WEBP_QUALITY));
}

/** Nén ảnh và thay ảnh trong ô chọn file, để form gửi lên ảnh đã nén. */
export async function compressInputImage(input: HTMLInputElement, file: File) {
  const compressed = await compressImage(file);
  if (compressed !== file) {
    try {
      const transfer = new DataTransfer();
      transfer.items.add(compressed);
      input.files = transfer.files;
    } catch {
      return file;
    }
  }
  return compressed;
}

export async function compressImage(file: File): Promise<File> {
  if (typeof window === "undefined" || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    return file;
  }

  let bitmap: ImageBitmap | undefined;
  try {
    // "from-image" xoay ảnh chụp điện thoại đúng chiều theo thông tin EXIF.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const target = fitWithin(bitmap.width, bitmap.height);
    const resized = target.width !== bitmap.width || target.height !== bitmap.height;

    // WebP vừa nhỏ vừa không cần thu nhỏ: giữ nguyên (tránh làm mất ảnh động).
    if (file.type === "image/webp" && !resized) return file;

    const canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, target.width, target.height);

    const blob = await canvasToWebp(canvas);
    // Trình duyệt cũ không xuất được WebP sẽ trả về PNG: bỏ qua, dùng ảnh gốc.
    if (!blob || blob.type !== "image/webp") return file;
    if (!resized && blob.size >= file.size) return file;

    return new File([blob], webpFileName(file.name), { type: "image/webp", lastModified: Date.now() });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
