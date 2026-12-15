// Checkout SDK của Zalo Mini App: tính MAC và gọi API cập nhật trạng thái giao dịch.
// Tài liệu: https://docs.zaloplatforms.com/docs/MA/checkoutSdk/intro
//
// Secret cần đặt: ZALO_CHECKOUT_PRIVATE_KEY (Private key trong mục Checkout SDK → Cấu hình chung
// trên trang quản lý Mini App). Khóa này KHÔNG bao giờ được đưa xuống mini app.
// Tùy chọn:
// - ZALO_MINIAPP_ID: Mini App ID (mặc định ID của S House Store).
// - ZALO_CHECKOUT_METHOD: cố định một phương thức (ví dụ "COD" hoặc "COD_SANDBOX" khi thử).
//   Để trống thì khách chọn trong các phương thức đã bật trên trang quản lý.
// - Đi qua trạm VPS Việt Nam: khi đã có ZALO_GRAPH_BASE (trạm) + ZALO_PROXY_KEY thì API thanh toán tự gọi
//   qua "<trạm>/payment-mini" (xem scripts/zalo-proxy-setup.sh). ZALO_PAYMENT_BASE để ghi đè địa chỉ này.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const checkoutPrivateKey = Deno.env.get("ZALO_CHECKOUT_PRIVATE_KEY") ?? "";
export const miniAppId = (Deno.env.get("ZALO_MINIAPP_ID") ?? "1881478718452229196").trim();
const fixedMethod = (Deno.env.get("ZALO_CHECKOUT_METHOD") ?? "").trim();
const ZALO_PAYMENT = "https://payment-mini.zalo.me";
const proxyBase = (Deno.env.get("ZALO_GRAPH_BASE") ?? "").replace(/\/+$/, "");
const proxyKey = Deno.env.get("ZALO_PROXY_KEY") ?? "";
const hasProxy = Boolean(proxyBase && proxyBase !== "https://graph.zalo.me" && proxyKey);
const paymentBase = (Deno.env.get("ZALO_PAYMENT_BASE") ?? (hasProxy ? `${proxyBase}/payment-mini` : ZALO_PAYMENT)).replace(/\/+$/, "");
// Chỉ gửi khóa trạm khi thật sự đi qua trạm (không gửi khóa cho máy chủ Zalo).
const paymentHeaders: Record<string, string> = paymentBase !== ZALO_PAYMENT && proxyKey
  ? { "Content-Type": "application/json", "x-proxy-key": proxyKey }
  : { "Content-Type": "application/json" };

export async function hmacSha256Hex(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Chuỗi ký MAC: sắp tên trường A→Z, nối "key=value" bằng "&"; giá trị là object thì JSON.stringify. */
export function macData(params: Record<string, unknown>) {
  return Object.keys(params)
    .sort()
    .map((key) => {
      const value = params[key];
      return `${key}=${typeof value === "object" && value !== null ? JSON.stringify(value) : String(value)}`;
    })
    .join("&");
}

export type CheckoutParams = {
  amount: number;
  desc: string;
  item: Array<{ id: string; amount: number }>;
  extradata: string;
  method?: string;
  mac: string;
};

/** Tham số cho CheckoutSDK.createOrder của một đơn, kèm MAC tính bằng Private key. */
export async function buildCheckoutParams(order: { code: string; total: number }): Promise<CheckoutParams> {
  const amount = Math.round(order.total);
  const params: Omit<CheckoutParams, "mac"> = {
    amount,
    desc: `Thanh toán đơn hàng ${order.code} - S HOUSE`,
    item: [{ id: order.code, amount }],
    extradata: JSON.stringify({ orderCode: order.code }),
  };
  if (fixedMethod) params.method = JSON.stringify({ id: fixedMethod, isCustom: false });
  const mac = await hmacSha256Hex(checkoutPrivateKey, macData(params));
  return { ...params, mac };
}

/** Kiểm tra MAC của Notify (COD / chuyển khoản): HMAC("appId=..&orderId=..&method=..", private key). */
export async function verifyNotifyMac(data: { appId: string; orderId: string; method: string }, mac: string) {
  if (!checkoutPrivateKey || !mac) return false;
  const expected = await hmacSha256Hex(checkoutPrivateKey, `appId=${data.appId}&orderId=${data.orderId}&method=${data.method}`);
  return safeEqual(expected, mac.trim().toLowerCase());
}

/** Đường dẫn API cập nhật trạng thái theo phương thức Zalo đã báo. */
function updatePath(method: string) {
  const m = method.toUpperCase();
  if (m.startsWith("COD")) return "cod-callback-payment";
  if (m.startsWith("BANK")) return "bank-callback-payment";
  return null;
}

export type UpdateResult = { ok: true } | { ok: false; code: string };

/**
 * Báo kết quả giao dịch cho Zalo: resultCode 1 = thành công, -1 = thất bại.
 * MAC = HMAC("appId=..&orderId=..&resultCode=..&privateKey=..", private key).
 */
export async function updateZaloOrderStatus(zaloOrderId: string, method: string, resultCode: 1 | -1): Promise<UpdateResult> {
  if (!checkoutPrivateKey) return { ok: false, code: "no_private_key" };
  const path = updatePath(method);
  if (!path) return { ok: false, code: `unsupported_method ${method}` };
  const mac = await hmacSha256Hex(
    checkoutPrivateKey,
    `appId=${miniAppId}&orderId=${zaloOrderId}&resultCode=${resultCode}&privateKey=${checkoutPrivateKey}`,
  );
  try {
    const res = await fetch(`${paymentBase}/api/transaction/${miniAppId}/${path}`, {
      method: "POST",
      headers: paymentHeaders,
      body: JSON.stringify({ appId: miniAppId, orderId: zaloOrderId, resultCode, mac }),
    });
    const body = (await res.json().catch(() => ({}))) as { err?: number; error?: number; msg?: string };
    const err = body.err ?? body.error;
    if (res.ok && err === 0) return { ok: true };
    return { ok: false, code: `${err ?? res.status}${body.msg ? ` ${body.msg}` : ""}` };
  } catch (e) {
    return { ok: false, code: `network ${e instanceof Error ? e.message : ""}`.trim() };
  }
}

/** Trạng thái đơn do hàm miniapp_checkout_attach / miniapp_checkout_record_notify trả về. */
export type CheckoutOrder = {
  id: string;
  code: string;
  status: string;
  checkoutStatus: "awaiting" | "success" | "failed" | null;
  zaloOrderId: string | null;
  notifiedMethod: string | null;
};

const log = (fn: string, info: Record<string, unknown>) => console.log(JSON.stringify({ fn, ...info }));

/**
 * Chốt giao dịch của một đơn đang chờ:
 * - "success": chỉ khi đơn đã gắn mã giao dịch Zalo và đã nhận Notify. Báo Zalo thành công trước,
 *   Zalo nhận rồi mới ghi 'success' (Zalo lỗi thì giữ 'awaiting' để lần sau thử lại).
 * - "failed": báo Zalo thất bại (nếu giao dịch đã có phương thức), rồi ghi 'failed' và hủy đơn.
 * Trả về checkout_status sau cùng.
 */
export async function settleCheckout(
  admin: SupabaseClient,
  fn: string,
  order: CheckoutOrder,
  wanted: "success" | "failed",
): Promise<CheckoutOrder["checkoutStatus"]> {
  if (order.checkoutStatus !== "awaiting") return order.checkoutStatus;
  const { zaloOrderId, notifiedMethod } = order;

  if (wanted === "success") {
    if (!zaloOrderId || !notifiedMethod) return "awaiting";
    const res = await updateZaloOrderStatus(zaloOrderId, notifiedMethod, 1);
    if (!res.ok) {
      log(fn, { step: "zalo_update_success", code: order.code, zalo_error: res.code });
      return "awaiting";
    }
  } else if (zaloOrderId && notifiedMethod) {
    const res = await updateZaloOrderStatus(zaloOrderId, notifiedMethod, -1);
    if (!res.ok) log(fn, { step: "zalo_update_failed", code: order.code, zalo_error: res.code });
  }

  const { data, error } = await admin.rpc("miniapp_checkout_set_result", {
    p_order_id: order.id,
    p_result: wanted,
    p_method: notifiedMethod,
  });
  if (error) {
    log(fn, { step: "set_result", code: order.code, error: error.message });
    return "awaiting";
  }
  log(fn, { step: "settled", code: order.code, result: data });
  return data as CheckoutOrder["checkoutStatus"];
}
