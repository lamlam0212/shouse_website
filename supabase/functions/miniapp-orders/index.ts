// Edge Function cho Zalo Mini App S HOUSE: tạo đơn và xem đơn của chính khách hàng.
//
// Bảo mật:
// - Danh tính khách lấy từ access token Zalo, được xác minh với graph.zalo.me (không tin id do client gửi).
// - Số điện thoại BẮT BUỘC lấy từ Zalo (khách bấm "Cho phép"), giải mã ở đây bằng ZALO_APP_SECRET_KEY.
//   Thiếu secret này thì function từ chối tạo đơn.
// - Giá và tổng tiền do hàm database miniapp_create_order tự tính từ bảng products.
//
// - Thanh toán đi qua Checkout SDK của Zalo (bắt buộc với mini app có mua bán): "create" trả về tham số
//   + MAC cho CheckoutSDK.createOrder; "checkout" gắn mã giao dịch Zalo vào đơn và chốt kết quả
//   (thành công khi Zalo đã gửi Notify, thất bại khi khách thoát mà chưa xác nhận).
//
// Secret cần đặt: supabase secrets set ZALO_APP_SECRET_KEY=...  ZALO_CHECKOUT_PRIVATE_KEY=...
// Deploy: supabase functions deploy miniapp-orders --no-verify-jwt
import { createClient } from "jsr:@supabase/supabase-js@2";
import { buildCheckoutParams, checkoutPrivateKey, type CheckoutOrder, settleCheckout } from "../_shared/zalo-checkout.ts";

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
// Zalo chỉ trả thông tin cá nhân cho IP tại Việt Nam (lỗi -501), nên gọi graph.zalo.me qua
// trạm trung chuyển đặt trên VPS Việt Nam khi đã cấu hình. Để trống thì gọi thẳng graph.zalo.me.
const zaloGraphBase = (Deno.env.get("ZALO_GRAPH_BASE") ?? "https://graph.zalo.me").replace(/\/+$/, "");
const zaloProxyKey = Deno.env.get("ZALO_PROXY_KEY") ?? "";
// Chỉ gửi khóa trạm khi thật sự đi qua trạm (không gửi khóa cho graph.zalo.me).
const viaProxy = zaloGraphBase !== "https://graph.zalo.me" && Boolean(zaloProxyKey);
const withProxyKey = (headers: Record<string, string>) => (viaProxy ? { ...headers, "x-proxy-key": zaloProxyKey } : headers);

const admin = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type ZaloMe = { id?: string; name?: string; error?: number; message?: string };

type ZaloResult<T> = { ok: true; value: T } | { ok: false; code: string };

/** Ghi log lỗi Zalo (chỉ mã + thông báo, không bao giờ log token hay số điện thoại). */
function logZalo(step: string, code: string) {
  console.error(JSON.stringify({ fn: "miniapp-orders", step, zalo_error: code }));
}

/** appsecret_proof = HMAC-SHA256(access_token, app secret), dạng hex – SDK chính thức của Zalo gửi kèm header này. */
async function appsecretProof(accessToken: string): Promise<string | null> {
  if (!zaloSecret) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(zaloSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(accessToken));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchMe(accessToken: string, fields: string, proof: string | null): Promise<ZaloResult<{ id: string; name: string }>> {
  try {
    const headers: Record<string, string> = { access_token: accessToken };
    if (proof) headers.appsecret_proof = proof;
    // Gửi kèm access_token trên URL: trạm Caddy làm rơi header có dấu gạch dưới (access_token).
    const qs = new URLSearchParams({ fields, access_token: accessToken });
    if (proof) qs.set("appsecret_proof", proof);
    const res = await fetch(`${zaloGraphBase}/v2.0/me?${qs}`, { headers: withProxyKey(headers) });
    const me = (await res.json().catch(() => ({}))) as ZaloMe;
    if (res.ok && (!me.error || me.error === 0) && me.id) return { ok: true, value: { id: String(me.id), name: me.name ?? "" } };
    return { ok: false, code: `${me.error ?? res.status}${me.message ? ` ${me.message}` : ""}` };
  } catch (err) {
    return { ok: false, code: `network ${err instanceof Error ? err.message : ""}`.trim() };
  }
}

/**
 * Xác minh access token với Zalo. Token mặc định (khách chưa cho phép tên/ảnh) có thể không
 * đọc được "name", nên nếu lần đầu lỗi thì thử lại chỉ với "id".
 */
async function verifyZaloUser(accessToken: string): Promise<ZaloResult<{ id: string; name: string }>> {
  const proof = await appsecretProof(accessToken);
  const attempts: Array<[string, string | null]> = proof
    ? [["id,name", proof], ["id", proof], ["id,name", null]]
    : [["id,name", null], ["id", null]];
  const codes: string[] = [];
  let last: ZaloResult<{ id: string; name: string }> = { ok: false, code: "unknown" };
  for (const [fields, p] of attempts) {
    last = await fetchMe(accessToken, fields, p);
    if (last.ok) return last;
    codes.push(`${fields}${p ? "+proof" : ""}: ${last.code}`);
  }
  logZalo("verify", codes.join(" | "));
  // Chi tiết đã ghi vào log; khách chỉ thấy mã lỗi ngắn của Zalo.
  return { ok: false, code: last.code.split(" ")[0] };
}

/** Đổi token số điện thoại (dùng 1 lần, hết hạn sau 2 phút) thành số thật. */
async function decodePhone(accessToken: string, phoneToken: string): Promise<ZaloResult<string>> {
  if (!zaloSecret) return { ok: false, code: "no_secret" };
  try {
    const headers: Record<string, string> = { access_token: accessToken, code: phoneToken, secret_key: zaloSecret };
    const proof = await appsecretProof(accessToken);
    if (proof) headers.appsecret_proof = proof;
    // Như trên: gửi cả trên URL vì header có dấu gạch dưới (access_token, secret_key) bị trạm làm rơi.
    const qs = new URLSearchParams({ access_token: accessToken, code: phoneToken, secret_key: zaloSecret });
    if (proof) qs.set("appsecret_proof", proof);
    const res = await fetch(`${zaloGraphBase}/v2.0/me/info?${qs}`, { headers: withProxyKey(headers) });
    const body = (await res.json().catch(() => ({}))) as { data?: { number?: string }; error?: number; message?: string };
    const raw = body.data?.number?.replace(/\D/g, "") ?? "";
    if (!raw) {
      const code = `${body.error ?? res.status}${body.message ? ` ${body.message}` : ""}`;
      logZalo("phone", code);
      return { ok: false, code };
    }
    return { ok: true, value: raw.startsWith("84") ? `0${raw.slice(2)}` : raw };
  } catch (err) {
    const code = `network ${err instanceof Error ? err.message : ""}`.trim();
    logZalo("phone", code);
    return { ok: false, code };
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

  const verified = await verifyZaloUser(accessToken);
  if (!verified.ok) return fail(`Phiên Zalo đã hết hạn (mã ${verified.code}). Vui lòng đóng và mở lại mini app.`, 401);
  const user = verified.value;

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
    if (!zaloSecret || !checkoutPrivateKey) {
      console.error(JSON.stringify({ fn: "miniapp-orders", error: "ZALO_APP_SECRET_KEY hoặc ZALO_CHECKOUT_PRIVATE_KEY chưa được cấu hình" }));
      return fail("Hệ thống đặt hàng đang bảo trì. Vui lòng nhắn shop qua Zalo để đặt hàng.", 503);
    }
    const phoneToken = str(body.phoneToken, 2048);
    if (!phoneToken) return fail("Cần cho phép chia sẻ số điện thoại Zalo để đặt hàng.");
    const decoded = await decodePhone(accessToken, phoneToken);
    if (!decoded.ok) {
      return fail(`Chưa lấy được số điện thoại từ Zalo (mã ${decoded.code.split(" ")[0]}). Vui lòng bấm Đặt hàng lần nữa.`);
    }
    const phone = decoded.value;
    if (!/^0\d{9}$/.test(phone)) {
      logZalo("phone", "invalid_format");
      return fail("Số điện thoại Zalo không đúng định dạng Việt Nam. Vui lòng nhắn shop qua Zalo để đặt hàng.");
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
    const order = data as { code: string; total: number | string };
    console.log(JSON.stringify({ fn: "miniapp-orders", action: "create", code: order.code }));
    const checkout = await buildCheckoutParams({ code: order.code, total: Number(order.total) });
    return json({ order, checkout });
  }

  // Sau khi khách đi qua màn hình thanh toán của Zalo: gắn mã giao dịch và chốt kết quả.
  // abandon = true khi Zalo báo khách thoát/giao dịch thất bại: đơn chưa có Notify sẽ bị hủy.
  if (body.action === "checkout") {
    const code = str(body.code, 20);
    if (!/^SH[0-9]{10}$/.test(code)) return fail("Mã đơn không hợp lệ.");
    const zaloOrderId = str(body.zaloOrderId, 64) || null;
    const { data, error } = await admin.rpc("miniapp_checkout_attach", {
      p_zalo_user_id: user.id,
      p_code: code,
      p_zalo_order_id: zaloOrderId,
    });
    if (error) {
      console.error(JSON.stringify({ fn: "miniapp-orders", action: "checkout", code, error: error.message }));
      if (error.message.includes("ORDER_NOT_FOUND")) return fail("Không tìm thấy đơn hàng.", 404);
      return fail("Không thể cập nhật thanh toán. Vui lòng thử lại.");
    }
    const order = data as CheckoutOrder;
    let checkoutStatus = order.checkoutStatus;
    if (checkoutStatus === "awaiting") {
      if (order.notifiedMethod) checkoutStatus = await settleCheckout(admin, "miniapp-orders", order, "success");
      else if (body.abandon === true) checkoutStatus = await settleCheckout(admin, "miniapp-orders", order, "failed");
    }
    return json({ code: order.code, checkoutStatus });
  }

  return fail("Thao tác không hợp lệ.");
});
