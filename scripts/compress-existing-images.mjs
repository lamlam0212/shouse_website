// Nén lại các ảnh đã tải lên trước khi website có tính năng tự nén ảnh.
//
// Cách dùng (xem thêm: node scripts/compress-existing-images.mjs --help):
//   npm run images:compress                       Chạy thử: chỉ báo cáo, không thay đổi gì.
//   npm run images:compress -- --apply            Nén thật và cập nhật database.
//   npm run images:compress -- --delete-old <log> Xóa ảnh gốc cũ (nên chạy sau ít nhất 1 ngày).
//
// Cần biến môi trường SUPABASE_SECRET_KEY (Secret key dạng sb_secret_..., hoặc service_role
// cũ qua SUPABASE_SERVICE_ROLE_KEY). Chỉ đặt key này trong terminal
// hoặc .env.local (đã có trong .gitignore); tuyệt đối không commit.

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";

export const MAX_DIMENSION = 2000;
export const WEBP_QUALITY = 82;
/** Chỉ thay ảnh khi bản nén nhẹ hơn bản gốc ít nhất 10%. */
export const MIN_SAVING_RATIO = 0.9;
const BUCKET = "product-assets";
const DELETE_AFTER_MS = 24 * 60 * 60 * 1000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Đường dẫn mới cùng thư mục, tên ngẫu nhiên mới, đuôi .webp. */
export function compressedPath(oldPath, uuid = randomUUID()) {
  const slash = oldPath.lastIndexOf("/");
  const directory = oldPath.slice(0, slash + 1);
  const base = oldPath.slice(slash + 1).replace(/\.[^.]+$/, "");
  const name = UUID.test(base) ? base.replace(UUID, uuid) : `${base}-${uuid}`;
  return `${directory}${name}.webp`;
}

/** Xoay đúng chiều, thu nhỏ cạnh dài tối đa 2000px, chuyển sang WebP (giữ nền trong suốt). */
export async function compressBuffer(sharp, input) {
  const metadata = await sharp(input).metadata();
  if ((metadata.pages ?? 1) > 1) return { skipped: "ảnh động, giữ nguyên" };
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY })
    .toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    before: `${metadata.width}×${metadata.height}`,
    after: `${info.width}×${info.height}`,
  };
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function printHelp() {
  console.log(`Nén lại ảnh cũ của S HOUSE (ảnh sản phẩm, ảnh danh mục, ảnh trang chủ, ảnh giới thiệu).
Logo không bị nén.

  npm run images:compress                         Chạy thử, chỉ báo cáo dung lượng tiết kiệm được.
  npm run images:compress -- --apply              Nén thật: tải ảnh WebP mới lên và đổi database sang ảnh mới.
                                                  Ảnh gốc được GIỮ LẠI; danh sách thay đổi lưu vào file nen-anh-*.json.
  npm run images:compress -- --delete-old <file>  Xóa ảnh gốc ghi trong file log, nếu không còn nơi nào dùng.
                                                  Nên chạy sau ít nhất 1 ngày (thêm --force để bỏ qua).

Cần: NEXT_PUBLIC_SUPABASE_URL (đọc từ .env.local) và SUPABASE_SECRET_KEY (Secret key của Supabase).`);
}

function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error(`Thiếu cấu hình Supabase.
- NEXT_PUBLIC_SUPABASE_URL: lấy trong .env.local.
- SUPABASE_SECRET_KEY: Supabase Dashboard → Project Settings → API Keys → Secret keys (dạng sb_secret_...).
  Đặt tạm trong terminal, ví dụ PowerShell:  $env:SUPABASE_SECRET_KEY="sb_secret_..."
  Không đưa key này vào Git hay vào code giao diện.`);
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch {
    console.error("Không tìm thấy thư viện sharp. Chạy `npm install` rồi thử lại.");
    process.exit(1);
  }
}

/** Đọc toàn bộ bảng theo từng trang 1000 dòng (giới hạn mặc định của Supabase). */
async function selectAll(supabase, table, columns) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(columns).order("id").range(from, from + 999);
    if (error) throw new Error(`Không đọc được bảng ${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function collectTargets(supabase) {
  const [images, categories, settings] = await Promise.all([
    selectAll(supabase, "product_images", "id,storage_path"),
    selectAll(supabase, "categories", "id,name,image_path"),
    selectAll(supabase, "site_settings", "id,hero_image_path,about_image_path"),
  ]);
  const targets = [];
  for (const row of images) targets.push({ table: "product_images", id: row.id, column: "storage_path", path: row.storage_path });
  for (const row of categories) if (row.image_path) targets.push({ table: "categories", id: row.id, column: "image_path", path: row.image_path });
  for (const row of settings) {
    if (row.hero_image_path) targets.push({ table: "site_settings", id: row.id, column: "hero_image_path", path: row.hero_image_path });
    if (row.about_image_path) targets.push({ table: "site_settings", id: row.id, column: "about_image_path", path: row.about_image_path });
  }
  return targets;
}

async function compressAll(apply) {
  const supabase = createAdminClient();
  const sharp = await loadSharp();
  const targets = await collectTargets(supabase);
  console.log(`${apply ? "NÉN THẬT" : "CHẠY THỬ (không thay đổi gì)"} — tìm thấy ${targets.length} ảnh.\n`);

  const changes = [];
  let totalBefore = 0;
  let totalAfter = 0;
  let failed = 0;

  for (const target of targets) {
    const label = target.path;
    try {
      const { data: blob, error: downloadError } = await supabase.storage.from(BUCKET).download(target.path);
      if (downloadError || !blob) throw new Error(`không tải được ảnh (${downloadError?.message ?? "không có dữ liệu"})`);
      const original = Buffer.from(await blob.arrayBuffer());
      const result = await compressBuffer(sharp, original);

      if (result.skipped) {
        console.log(`- ${label}: bỏ qua, ${result.skipped}`);
        continue;
      }
      if (result.buffer.length > original.length * MIN_SAVING_RATIO) {
        console.log(`- ${label}: bỏ qua, đã đủ nhẹ (${formatBytes(original.length)})`);
        continue;
      }

      totalBefore += original.length;
      totalAfter += result.buffer.length;
      const summary = `${formatBytes(original.length)} → ${formatBytes(result.buffer.length)} (${result.before} → ${result.after})`;
      if (!apply) {
        console.log(`✓ ${label}: ${summary}`);
        continue;
      }

      const newPath = compressedPath(target.path);
      const { error: uploadError } = await supabase.storage.from(BUCKET).upload(newPath, result.buffer, {
        contentType: "image/webp",
        cacheControl: "31536000",
        upsert: false,
      });
      if (uploadError) throw new Error(`không tải được ảnh mới lên (${uploadError.message})`);

      // Chỉ đổi khi database vẫn đang trỏ tới ảnh cũ (tránh ghi đè nếu quản trị viên vừa đổi ảnh).
      const { data: updated, error: updateError } = await supabase
        .from(target.table)
        .update({ [target.column]: newPath })
        .eq("id", target.id)
        .eq(target.column, target.path)
        .select("id");
      if (updateError || !updated?.length) {
        await supabase.storage.from(BUCKET).remove([newPath]);
        throw new Error(updateError ? `không cập nhật được database (${updateError.message})` : "ảnh đã được thay đổi trong lúc chạy, bỏ qua");
      }

      changes.push({ ...target, oldPath: target.path, newPath, oldBytes: original.length, newBytes: result.buffer.length });
      console.log(`✓ ${label} → ${newPath}: ${summary}`);
    } catch (error) {
      failed += 1;
      console.log(`✗ ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(`\nTổng: ${formatBytes(totalBefore)} → ${formatBytes(totalAfter)}${failed ? ` · ${failed} ảnh lỗi` : ""}`);

  if (!apply) {
    console.log("\nĐây là bản chạy thử. Thêm --apply để nén thật.");
    return;
  }
  if (!changes.length) {
    console.log("Không có ảnh nào cần nén.");
    return;
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const logFile = `nen-anh-${stamp}.json`;
  writeFileSync(logFile, JSON.stringify({ createdAt: new Date().toISOString(), changes }, null, 2));
  console.log(`
Đã nén ${changes.length} ảnh. Danh sách thay đổi: ${logFile}
- Ảnh gốc vẫn được giữ nguyên trong Supabase, website dùng ảnh mới.
- Trang web có thể còn hiện ảnh cũ tới 1 giờ do bộ nhớ đệm; lưu một sản phẩm và trang Cài đặt trong quản trị để cập nhật ngay.
- Sau ít nhất 1 ngày, nếu mọi thứ ổn, xóa ảnh gốc bằng:
    npm run images:compress -- --delete-old ${logFile}`);
}

async function referencedPaths(supabase) {
  const [images, products, versions, categories, settings] = await Promise.all([
    selectAll(supabase, "product_images", "id,storage_path"),
    selectAll(supabase, "products", "id,pdf_path"),
    selectAll(supabase, "product_versions", "id,snapshot"),
    selectAll(supabase, "categories", "id,image_path"),
    selectAll(supabase, "site_settings", "id,logo_path,hero_image_path,about_image_path"),
  ]);
  const paths = new Set();
  const add = (value) => { if (typeof value === "string" && value) paths.add(value); };
  images.forEach((row) => add(row.storage_path));
  products.forEach((row) => add(row.pdf_path));
  // Phiên bản cũ của sản phẩm vẫn cần ảnh gốc để khôi phục được: không xóa những ảnh này.
  versions.forEach((row) => {
    add(row.snapshot?.product?.pdf_path);
    (row.snapshot?.images ?? []).forEach((image) => add(image?.storage_path));
  });
  categories.forEach((row) => add(row.image_path));
  settings.forEach((row) => { add(row.logo_path); add(row.hero_image_path); add(row.about_image_path); });
  return paths;
}

async function deleteOld(logFile, force) {
  let log;
  try {
    log = JSON.parse(readFileSync(logFile, "utf8"));
  } catch {
    console.error(`Không đọc được file log: ${logFile}`);
    process.exit(1);
  }
  const age = Date.now() - new Date(log.createdAt).getTime();
  if (!force && !(age >= DELETE_AFTER_MS)) {
    console.error(`File log mới tạo chưa đủ 1 ngày. Trình duyệt và CDN có thể vẫn đang dùng ảnh cũ.
Hãy chờ thêm, hoặc thêm --force nếu chắc chắn.`);
    process.exit(1);
  }

  const supabase = createAdminClient();
  const referenced = await referencedPaths(supabase);
  const oldPaths = [...new Set((log.changes ?? []).map((change) => change.oldPath).filter(Boolean))];
  const removable = oldPaths.filter((path) => !referenced.has(path));
  const kept = oldPaths.length - removable.length;

  if (removable.length) {
    for (let index = 0; index < removable.length; index += 100) {
      const batch = removable.slice(index, index + 100);
      const { error } = await supabase.storage.from(BUCKET).remove(batch);
      if (error) {
        console.error(`Lỗi khi xóa ảnh: ${error.message}`);
        process.exit(1);
      }
    }
  }
  console.log(`Đã xóa ${removable.length} ảnh gốc.${kept ? ` Giữ lại ${kept} ảnh vì lịch sử phiên bản sản phẩm vẫn dùng.` : ""}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) return printHelp();
  const deleteIndex = args.indexOf("--delete-old");
  if (deleteIndex !== -1) {
    const logFile = args[deleteIndex + 1];
    if (!logFile || logFile.startsWith("--")) {
      console.error("Thiếu tên file log, ví dụ: --delete-old nen-anh-20261214-093000.json");
      process.exit(1);
    }
    return deleteOld(logFile, args.includes("--force"));
  }
  return compressAll(args.includes("--apply"));
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
