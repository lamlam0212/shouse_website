import Link from "next/link";
import { BadgeCheck, Search } from "lucide-react";
import { formatPrice } from "@/lib/models";
import { checkoutStatusLabels, getAdminOrdersPage, getOrderCounts, ORDER_STATUSES, orderSourceLabels, orderStatusLabels, type OrderStatus } from "@/lib/repositories/orders";

type Params = { q?: string; status?: string; trang?: string };

const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" });

function pageHref(page: number, search: string, status: OrderStatus | "all") {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (status !== "all") params.set("status", status);
  if (page > 1) params.set("trang", String(page));
  const query = params.toString();
  return query ? `/admin/don-hang?${query}` : "/admin/don-hang";
}

export default async function AdminOrders({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const search = (params.q || "").trim().slice(0, 80);
  const status: OrderStatus | "all" = (ORDER_STATUSES as readonly string[]).includes(params.status || "") ? params.status as OrderStatus : "all";
  const requestedPage = Number.parseInt(params.trang || "1", 10);
  const [result, counts] = await Promise.all([
    getAdminOrdersPage({ search, status, page: Number.isFinite(requestedPage) ? requestedPage : 1 }),
    getOrderCounts(),
  ]);
  const tabs: { value: OrderStatus | "all"; label: string }[] = [{ value: "all", label: "Tất cả" }, ...ORDER_STATUSES.map((value) => ({ value, label: orderStatusLabels[value] }))];

  return <div className="admin-page">
    <div className="admin-page-head"><div><span>Bán hàng</span><h1>Đơn hàng</h1><p>{counts.pending > 0 ? `${counts.pending} đơn đang chờ xác nhận.` : "Không có đơn nào đang chờ xác nhận."}</p></div></div>
    <nav className="order-tabs" aria-label="Lọc theo trạng thái">
      {tabs.map((tab) => <Link key={tab.value} href={pageHref(1, search, tab.value)} className={tab.value === status ? "active" : ""} aria-current={tab.value === status ? "page" : undefined}>
        {tab.label}<span>{counts[tab.value]}</span>
      </Link>)}
    </nav>
    <div className="admin-card">
      <form className="admin-toolbar" method="get">
        {status !== "all" && <input type="hidden" name="status" value={status} />}
        <label><Search /><input name="q" defaultValue={search} placeholder="Tìm mã đơn, số điện thoại, tên khách..." maxLength={80} /></label>
        <button className="button button-secondary" type="submit">Tìm</button>
      </form>
      <div className="admin-table-wrap"><table className="admin-table order-table">
        <thead><tr><th>Mã đơn</th><th>Khách hàng</th><th>Sản phẩm</th><th>Tổng tiền</th><th>Trạng thái</th><th></th></tr></thead>
        <tbody>
          {result.items.map((order) => {
            const itemCount = order.items.reduce((sum, item) => sum + item.quantity, 0);
            return <tr key={order.id}>
              <td><strong>{order.code}</strong><small>{dateFormat.format(new Date(order.createdAt))} · {orderSourceLabels[order.source] ?? order.source}</small></td>
              <td><strong>{order.customerName}</strong><small className="order-phone">{order.customerPhone}{order.phoneVerified && <BadgeCheck aria-label="Số điện thoại đã xác minh qua Zalo" />}</small></td>
              <td><strong>{order.items[0]?.name ?? "—"}{order.items[0] && <span className="order-muted"> ×{order.items[0].quantity}</span>}</strong><small>{order.items.length > 1 ? `+ ${order.items.length - 1} sản phẩm khác · ` : ""}{itemCount} món</small></td>
              <td><strong>{formatPrice(order.subtotal)}</strong></td>
              <td><span className={`status order-${order.status}`}>{orderStatusLabels[order.status]}</span>{order.checkoutStatus && order.checkoutStatus !== "success" && <small>{checkoutStatusLabels[order.checkoutStatus]}</small>}</td>
              <td><Link className="text-link" href={`/admin/don-hang/${order.id}`}>Chi tiết</Link></td>
            </tr>;
          })}
          {!result.items.length && <tr><td colSpan={6}>{search || status !== "all" ? "Không có đơn hàng phù hợp với bộ lọc." : "Chưa có đơn hàng nào. Đơn đặt từ Zalo Mini App sẽ hiện ở đây."}</td></tr>}
        </tbody>
      </table></div>
    </div>
    {result.totalPages > 1 && <nav className="admin-pagination" aria-label="Phân trang đơn hàng">{Array.from({ length: result.totalPages }, (_, index) => index + 1).map((number) => <Link className={number === result.page ? "active" : ""} href={pageHref(number, search, status)} key={number} aria-current={number === result.page ? "page" : undefined}>{number}</Link>)}</nav>}
  </div>;
}
