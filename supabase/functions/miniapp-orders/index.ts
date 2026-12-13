// Edge Function cho Zalo Mini App S HOUSE: tạo đơn và xem đơn của chính khách hàng.
//
// Bảo mật:
// - Danh tính khách lấy từ access token Zalo, được xác minh với graph.zalo.me (không tin id do client gửi).
// - Số điện thoại BẮT BUỘC lấy từ Zalo (khách bấm "Cho phép"), giải mã ở đây bằng ZALO_APP_SECRET_KEY.
//   Thiếu secret này thì function từ chối tạo đơn.
// - Giá và tổng tiền do hàm database miniapp_create_order tự tính từ bảng products.
//
// Secret cần đặt: supabase secrets set ZALO_APP_SECRET_KEY=...
// Deploy: supabase functions deploy miniapp-orders --no-verify-jwt
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });

const fail = (message: string, status = 400) => json({ error: message }, status);

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const zaloSecret = Deno.env.get("ZALO_APP_SECRET_KEY") ?? "";

const admin = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type ZaloMe = { id?: string; name?: string; error?: number; message?: string };

async function verifyZaloUser(accessToken: string): Promise<{ id: string; name: string } | null> {
  try {
    const res = await fetch("https://graph.zalo.me/v2.0/me?fields=id,name", {
      headers: { access_token: accessToken },
    });
    const me = (await res.json()) as ZaloMe;
    if (!res.ok || (me.error && me.error !== 0) || !me.id) return null;
    return { id: String(me.id), name: me.name ?? "" };
  } catch {
    return null;
  }
}

/** Đổi token số điện thoại (dùng 1 lần, hết hạn sau 2 phút) thành số thật. */
async function decodePhone(accessToken: string, phoneToken: string): Promise<string | null> {
  if (!zaloSecret) return null;
  try {
    const res = await fetch("https://graph.zalo.me/v2.0/me/info", {
      headers: { access_token: accessToken, code: phoneToken, secret_key: zaloSecret },
    });
    const body = (await res.json()) as { data?: { number?: string }; error?: number };
    const raw = body.data?.number?.replace(/\D/g, "") ?? "";
    if (!raw) return null;
    return raw.startsWith("84") ? `0${raw.slice(2)}` : raw;
  } catch {
    return null;
  }
}

const dbErrors: Record<string, string> = {
  RATE_LIMITED: "Bạn đã đặt nhiều đơn trong thời gian ngắn. Vui lòng thử lại sau hoặc nhắn shop qua Zalo.",
  PRODUCT_UNAVAILABLE: "Một số sản phẩm trong giỏ đã thay đổi hoặc ngừng bán. Vui lòng kiểm tra lại giỏ hàng.",
  INVALID_ITEMS: "Giỏ hàng không hợp lệ.",
  INVALID_QUANTITY: "Số lượng sản phẩm không hợp lệ.",
};

function mapDbError(message: string) {
  const key = Object.keys(dbErrors).find((k) => message.includes(k));
  if (key) return dbErrors[key];
  if (message.includes("check constraint")) return "Thông tin nhận hàng chưa hợp lệ. Vui lòng kiểm tra lại.";
  return "Không thể tạo đơn hàng lúc này. Vui lòng thử lại.";
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return fail("Method not allowed", 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Dữ liệu gửi lên không hợp lệ.");
  }

  const accessToken = str(body.accessToken, 2048);
  if (!accessToken) return fail("Vui lòng mở S HOUSE trong ứng dụng Zalo.", 401);

  const user = await verifyZaloUser(accessToken);
  if (!user) return fail("Phiên Zalo đã hết hạn. Vui lòng mở lại mini app.", 401);

  if (body.action === "list") {
    const { data, error } = await admin.rpc("miniapp_list_orders", { p_zalo_user_id: user.id });
    if (error) {
      console.error(JSON.stringify({ fn: "miniapp-orders", action: "list", error: error.message }));
      return fail("Không thể tải đơn hàng.", 500);
    }
    return json({ orders: data ?? [] });
  }

  if (body.action === "create") {
    const customer = (body.customer ?? {}) as Record<string, unknown>;
    const name = str(customer.name, 120);
    const address = str(customer.address, 500);
    const note = str(customer.note, 500);

    if (name.length < 2) return fail("Vui lòng nhập họ tên người nhận.");
    if (address.length < 10) return fail("Vui lòng nhập địa chỉ nhận hàng chi tiết hơn.");

    // Bắt buộc: SĐT luôn lấy từ Zalo (khách đã bấm "Cho phép"), không nhận số do client gõ.
    if (!zaloSecret) {
      console.error(JSON.stringify({ fn: "miniapp-orders", error: "ZALO_APP_SECRET_KEY chưa được cấu hình" }));
      return fail("Hệ thống đặt hàng đang bảo trì. Vui lòng nhắn shop qua Zalo để đặt hàng.", 503);
    }
    const phoneToken = str(body.phoneToken, 2048);
    if (!phoneToken) return fail("Cần cho phép chia sẻ số điện thoại Zalo để đặt hàng.");
    const phone = await decodePhone(accessToken, phoneToken);
    if (!phone || !/^0\d{9}$/.test(phone)) {
      return fail("Chưa lấy được số điện thoại từ Zalo. Vui lòng bấm Đặt hàng lần nữa.");
    }
    const phoneVerified = true;

    const items = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
    const cleanItems = items
      .map((i) => i as Record<string, unknown>)
      .filter((i) => typeof i.productId === "string" && /^[0-9a-f-]{36}$/i.test(i.productId as string))
      .map((i) => ({ productId: i.productId, quantity: Math.floor(Number(i.quantity)) }));
    if (!cleanItems.length) return fail("Giỏ hàng đang trống.");

    const { data, error } = await admin.rpc("miniapp_create_order", {
      p_zalo_user_id: user.id,
      p_zalo_name: user.name,
      p_customer: { name, phone, address, note },
      p_items: cleanItems,
      p_phone_verified: phoneVerified,
    });
    if (error) {
      console.error(JSON.stringify({ fn: "miniapp-orders", action: "create", error: error.message }));
      return fail(mapDbError(error.message));
    }
    console.log(JSON.stringify({ fn: "miniapp-orders", action: "create", code: (data as { code: string }).code }));
    return json({ order: data });
  }

  return fail("Thao tác không hợp lệ.");
});
