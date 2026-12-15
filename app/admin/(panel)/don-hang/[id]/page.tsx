import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BadgeCheck, MapPin, MessageCircle, Phone, StickyNote, User } from "lucide-react";
import { OrderEditor } from "@/components/admin/order-editor";
import { formatPrice } from "@/lib/models";
import { checkoutStatusLabels, getAdminOrder, orderSourceLabels, orderStatusLabels } from "@/lib/repositories/orders";

const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AdminOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!uuidPattern.test(id)) notFound();
  const order = await getAdminOrder(id);
  if (!order) notFound();
  const zaloPhone = order.customerPhone.replace(/\D/g, "");

  return <div className="admin-page">
    <Link href="/admin/don-hang" className="text-link order-back"><ArrowLeft /> Tất cả đơn hàng</Link>
    <div className="admin-page-head">
      <div><span>{orderSourceLabels[order.source] ?? order.source}</span><h1>Đơn {order.code}</h1><p>Đặt {dateFormat.format(new Date(order.createdAt))}{order.checkoutStatus && ` · ${checkoutStatusLabels[order.checkoutStatus]}`}</p></div>
      <span className={`status order-${order.status} order-status-lg`}>{orderStatusLabels[order.status]}</span>
    </div>

    <div className="order-detail-grid">
      <div className="order-detail-main">
        <section className="admin-card">
          <div className="card-head"><div><h2>Sản phẩm</h2><p>Giá được chốt tại thời điểm khách đặt hàng.</p></div></div>
          <div className="admin-table-wrap"><table className="admin-table">
            <thead><tr><th>Sản phẩm</th><th>Đơn giá</th><th>SL</th><th>Thành tiền</th></tr></thead>
            <tbody>
              {order.items.map((item) => <tr key={item.id}>
                <td><strong>{item.name}</strong><small>Mã {item.code}{!item.productId && " · sản phẩm đã bị xóa"}</small></td>
                <td>{formatPrice(item.unitPrice)}</td>
                <td>{item.quantity}</td>
                <td><strong>{formatPrice(item.lineTotal)}</strong></td>
              </tr>)}
            </tbody>
            <tfoot><tr><td colSpan={3}>Tổng tiền hàng (chưa gồm phí vận chuyển)</td><td><strong>{formatPrice(order.subtotal)}</strong></td></tr></tfoot>
          </table></div>
        </section>

        <section className="admin-card form-card">
          <h2>Thông tin nhận hàng</h2>
          <dl className="order-info">
            <div><dt><User /> Người nhận</dt><dd>{order.customerName}{order.zaloName && order.zaloName !== order.customerName && <small> (Zalo: {order.zaloName})</small>}</dd></div>
            <div><dt><Phone /> Điện thoại</dt><dd className="order-phone">{order.customerPhone}{order.phoneVerified ? <><BadgeCheck aria-hidden="true" /><small>Đã xác minh qua Zalo</small></> : <small>Khách tự nhập</small>}</dd></div>
            <div><dt><MapPin /> Địa chỉ</dt><dd>{order.shippingAddress}</dd></div>
            {order.note && <div><dt><StickyNote /> Ghi chú của khách</dt><dd>{order.note}</dd></div>}
          </dl>
          <div className="order-contact">
            <a className="button button-secondary" href={`tel:${order.customerPhone}`}><Phone /> Gọi khách</a>
            {zaloPhone && <a className="button button-secondary" href={`https://zalo.me/${zaloPhone}`} target="_blank" rel="noreferrer"><MessageCircle /> Nhắn Zalo</a>}
          </div>
        </section>
      </div>

      <aside className="admin-card form-card order-detail-side">
        <h2>Xử lý đơn</h2>
        <OrderEditor id={order.id} status={order.status} adminNote={order.adminNote} />
      </aside>
    </div>
  </div>;
}
