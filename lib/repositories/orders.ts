import "server-only";

import { createClient as createServerClient } from "@/lib/supabase/server";

export const ORDER_STATUSES = ["pending", "confirmed", "shipping", "completed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const orderStatusLabels: Record<OrderStatus, string> = {
  pending: "Chờ xác nhận",
  confirmed: "Đã xác nhận",
  shipping: "Đang giao",
  completed: "Hoàn thành",
  cancelled: "Đã hủy",
};

export const orderSourceLabels: Record<string, string> = {
  zalo_miniapp: "Zalo Mini App",
  website: "Website",
  manual: "Nhập tay",
};

export type CheckoutStatus = "awaiting" | "success" | "failed";

/** Trạng thái giao dịch trên Checkout SDK của Zalo (đơn trước khi tích hợp thì không có). */
export const checkoutStatusLabels: Record<CheckoutStatus, string> = {
  awaiting: "Khách chưa xác nhận thanh toán trên Zalo",
  success: "COD · đã xác nhận qua Zalo",
  failed: "Khách chưa hoàn tất thanh toán trên Zalo",
};

export type OrderItem = { id: string; productId?: string; name: string; code: string; unitPrice: number; quantity: number; lineTotal: number };
export type Order = {
  id: string;
  code: string;
  source: string;
  status: OrderStatus;
  checkoutStatus?: CheckoutStatus;
  zaloName?: string;
  customerName: string;
  customerPhone: string;
  phoneVerified: boolean;
  shippingAddress: string;
  note: string;
  subtotal: number;
  adminNote: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItem[];
};
export type OrderPage = { items: Order[]; page: number; pageSize: number; total: number; totalPages: number };
export type OrderCounts = Record<OrderStatus | "all", number>;

type RawItem = { id: string; product_id: string | null; product_name: string; product_code: string; unit_price: number | string; quantity: number; line_total: number | string | null };
type RawOrder = {
  id: string; code: string; source: string; status: OrderStatus; checkout_status: CheckoutStatus | null; zalo_name: string | null;
  customer_name: string; customer_phone: string; phone_verified: boolean; shipping_address: string;
  note: string; subtotal: number | string; admin_note: string; created_at: string; updated_at: string;
  order_items: RawItem[] | null;
};

const ORDER_SELECT = "id,code,source,status,checkout_status,zalo_name,customer_name,customer_phone,phone_verified,shipping_address,note,subtotal,admin_note,created_at,updated_at,order_items(id,product_id,product_name,product_code,unit_price,quantity,line_total)";

function mapOrder(raw: RawOrder): Order {
  return {
    id: raw.id,
    code: raw.code,
    source: raw.source,
    status: raw.status,
    checkoutStatus: raw.checkout_status ?? undefined,
    zaloName: raw.zalo_name ?? undefined,
    customerName: raw.customer_name,
    customerPhone: raw.customer_phone,
    phoneVerified: raw.phone_verified,
    shippingAddress: raw.shipping_address,
    note: raw.note,
    subtotal: Number(raw.subtotal),
    adminNote: raw.admin_note,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    items: (raw.order_items ?? [])
      .map((item) => ({
        id: item.id,
        productId: item.product_id ?? undefined,
        name: item.product_name,
        code: item.product_code,
        unitPrice: Number(item.unit_price),
        quantity: item.quantity,
        lineTotal: Number(item.line_total ?? Number(item.unit_price) * item.quantity),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "vi")),
  };
}

export async function getAdminOrdersPage({ search = "", status = "all", page = 1, pageSize = 20 }: { search?: string; status?: OrderStatus | "all"; page?: number; pageSize?: number }): Promise<OrderPage> {
  const supabase = await createServerClient();
  const safePage = Math.max(1, Math.floor(page));
  const safePageSize = Math.min(100, Math.max(1, Math.floor(pageSize)));
  const from = (safePage - 1) * safePageSize;
  const safeSearch = search.trim().slice(0, 80).replace(/[,()%]/g, " ");
  let query = supabase.from("orders").select(ORDER_SELECT, { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + safePageSize - 1);
  if (status !== "all") query = query.eq("status", status);
  if (safeSearch) query = query.or(`code.ilike.%${safeSearch}%,customer_phone.ilike.%${safeSearch}%,customer_name.ilike.%${safeSearch}%`);
  const { data, count, error } = await query;
  if (error) throw new Error("Không thể tải danh sách đơn hàng.");
  const total = count ?? 0;
  return {
    items: ((data ?? []) as unknown as RawOrder[]).map(mapOrder),
    page: safePage,
    pageSize: safePageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / safePageSize)),
  };
}

export async function getAdminOrder(id: string): Promise<Order | null> {
  const supabase = await createServerClient();
  const { data, error } = await supabase.from("orders").select(ORDER_SELECT).eq("id", id).maybeSingle();
  if (error) throw new Error("Không thể tải đơn hàng.");
  return data ? mapOrder(data as unknown as RawOrder) : null;
}

/** Đếm theo trạng thái bằng truy vấn head để không tải toàn bộ đơn. */
export async function getOrderCounts(): Promise<OrderCounts> {
  const supabase = await createServerClient();
  const count = (status?: OrderStatus) => {
    let query = supabase.from("orders").select("id", { count: "exact", head: true });
    if (status) query = query.eq("status", status);
    return query;
  };
  const results = await Promise.all([count(), ...ORDER_STATUSES.map((status) => count(status))]);
  if (results.some((result) => result.error)) throw new Error("Không thể đếm đơn hàng.");
  const [all, ...byStatus] = results.map((result) => result.count ?? 0);
  return { all, ...Object.fromEntries(ORDER_STATUSES.map((status, index) => [status, byStatus[index]])) } as OrderCounts;
}

/** Số đơn chờ xác nhận cho badge ở menu; trả 0 nếu bảng chưa được tạo (chưa chạy migration 015). */
export async function getPendingOrderCount(): Promise<number> {
  const supabase = await createServerClient();
  const { count, error } = await supabase.from("orders").select("id", { count: "exact", head: true }).eq("status", "pending");
  return error ? 0 : count ?? 0;
}
