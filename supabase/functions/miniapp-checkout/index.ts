// Notify Url cho Checkout SDK của Zalo Mini App S HOUSE (phương thức COD / chuyển khoản).
//
// Khi khách xác nhận COD trên màn hình thanh toán của Zalo, server Zalo POST tới đây:
//   { "data": { "appId": "...", "orderId": "...", "method": "COD" }, "mac": "..." }
// mac = HMAC-SHA256("appId={appId}&orderId={orderId}&method={method}", Private key).
// Phải trả { returnCode: 1 } thì Zalo mới cho giao dịch đi tiếp.
// Tài liệu: https://docs.zaloplatforms.com/docs/MA/checkoutSdk/webhooks/notify
//
// Sau khi trả lời Zalo, function báo "thành công" cho giao dịch qua API cập nhật trạng thái
// (nếu mini app đã kịp gắn mã giao dịch vào đơn; nếu chưa, miniapp-orders sẽ làm khi mini app gắn mã).
//
// Secret cần đặt: ZALO_CHECKOUT_PRIVATE_KEY (xem _shared/zalo-checkout.ts)
// Deploy: supabase functions deploy miniapp-checkout --no-verify-jwt
import { createClient } from "jsr:@supabase/supabase-js@2";
import { checkoutPrivateKey, type CheckoutOrder, miniAppId, settleCheckout, verifyNotifyMac } from "../_shared/zalo-checkout.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

const reply = (returnCode: number, returnMessage: string, status = 200) =>
  new Response(JSON.stringify({ returnCode, returnMessage }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

Deno.serve(async (req) => {
  // Cho phép kiểm tra URL còn sống.
  if (req.method === "GET" || req.method === "HEAD") return reply(1, "ok");
  if (req.method !== "POST") return reply(-1, "method not allowed", 405);
  if (!checkoutPrivateKey) {
    console.error("[miniapp-checkout] thiếu secret ZALO_CHECKOUT_PRIVATE_KEY");
    return reply(-1, "not configured", 503);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return reply(-1, "invalid json", 400);
  }

  const raw = (body.data ?? {}) as Record<string, unknown>;
  const data = { appId: str(raw.appId), orderId: str(raw.orderId), method: str(raw.method) };
  if (!data.appId || !data.orderId || !data.method || data.orderId.length > 64 || data.method.length > 32) {
    return reply(-1, "invalid data", 400);
  }
  if (!(await verifyNotifyMac(data, str(body.mac)))) {
    console.warn("[miniapp-checkout] sai mac, orderId=", data.orderId);
    return reply(-1, "invalid mac", 401);
  }
  if (data.appId !== miniAppId) {
    console.warn("[miniapp-checkout] appId lạ:", data.appId);
    return reply(-1, "invalid appId", 400);
  }

  const { data: order, error } = await admin.rpc("miniapp_checkout_record_notify", {
    p_zalo_order_id: data.orderId,
    p_method: data.method,
  });
  if (error) {
    console.error("[miniapp-checkout] lỗi ghi notify:", error.message);
    return reply(-1, "internal error", 500);
  }
  console.log(JSON.stringify({ fn: "miniapp-checkout", step: "notify", method: data.method, linked: Boolean(order) }));

  // Đơn đã bị hủy (khách đóng màn hình thanh toán, mini app đã chốt thất bại) mà Notify tới muộn:
  // từ chối để Zalo cũng đánh giao dịch này là thất bại, hai bên không lệch trạng thái.
  if (order && (order as CheckoutOrder).checkoutStatus === "failed") {
    console.log(JSON.stringify({ fn: "miniapp-checkout", step: "notify_rejected", code: (order as CheckoutOrder).code }));
    return reply(-1, "order cancelled");
  }

  // Báo thành công cho Zalo sau khi đã trả lời Notify (Zalo cần nhận returnCode 1 trước).
  if (order && (order as CheckoutOrder).checkoutStatus === "awaiting") {
    const settle = new Promise((r) => setTimeout(r, 1500)).then(() =>
      settleCheckout(admin, "miniapp-checkout", order as CheckoutOrder, "success")
    );
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(settle);
    else void settle;
  }

  return reply(1, "ok");
});
