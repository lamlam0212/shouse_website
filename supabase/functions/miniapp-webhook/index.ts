// Webhook của Zalo Mini App S HOUSE.
//
// Zalo gửi POST tới đây khi có sự kiện, ví dụ "user.revoke.consent": khách rút lại đồng ý và yêu cầu
// xóa dữ liệu Mini App. Tài liệu:
// https://docs.zaloplatforms.com/docs/MA/openApis/open/webhook/eventRevokeAndRemoveUserData
//
// Chữ ký (header X-ZEvent-Signature) theo tài liệu "verifysignature" của Zalo:
// sắp tên trường của body theo thứ tự A→Z, nối các giá trị lại (giá trị là object thì JSON.stringify),
// rồi tính sha256(chuỗi đó + API Key) ở dạng hex.
//
// Secret cần đặt: supabase secrets set ZALO_MINIAPP_API_KEY=...  (API Key của Mini App trên mini.zalo.me)
// Deploy: supabase functions deploy miniapp-webhook --no-verify-jwt
import { createClient } from "jsr:@supabase/supabase-js@2";

const apiKey = Deno.env.get("ZALO_MINIAPP_API_KEY") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function expectedSignature(data: Record<string, unknown>, key: string) {
  const content = Object.keys(data)
    .sort()
    .map((k) => {
      const v = data[k];
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    })
    .join("");
  return sha256Hex(content + key);
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  // Cho phép kiểm tra URL còn sống (không xử lý gì).
  if (req.method === "GET" || req.method === "HEAD") return json({ ok: true });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!apiKey) {
    console.error("[miniapp-webhook] thiếu secret ZALO_MINIAPP_API_KEY");
    return json({ error: "not configured" }, 503);
  }

  let data: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    data = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "invalid json" }, 400);
  }

  const signature = (req.headers.get("x-zevent-signature") ?? "").trim().toLowerCase();
  if (!signature || !safeEqual(signature, await expectedSignature(data, apiKey))) {
    console.warn("[miniapp-webhook] sai chữ ký, event=", String(data.event ?? "?"));
    return json({ error: "invalid signature" }, 401);
  }

  const event = String(data.event ?? "");
  if (event !== "user.revoke.consent") {
    // Sự kiện khác (ví dụ kết quả duyệt phiên bản): chỉ ghi nhận.
    console.log("[miniapp-webhook] nhận sự kiện", event);
    return json({ ok: true });
  }

  const userId = String(data.userId ?? "");
  if (!userId || userId.length > 64) return json({ error: "invalid userId" }, 400);
  const ts = Number(data.timestamp);
  const eventAt = Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : null;

  const { data: unlinked, error } = await admin.rpc("miniapp_revoke_consent", {
    p_zalo_user_id: userId,
    p_event_at: eventAt,
  });
  if (error) {
    console.error("[miniapp-webhook] lỗi xử lý revoke:", error.message);
    return json({ error: "internal error" }, 500);
  }
  // Không ghi userId vào log.
  console.log("[miniapp-webhook] user.revoke.consent: đã gỡ liên kết", unlinked, "đơn");
  return json({ ok: true });
});
