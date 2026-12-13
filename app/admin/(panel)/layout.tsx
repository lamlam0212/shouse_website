import { AdminSidebar } from "@/components/admin/sidebar";
import { requireAdmin } from "@/lib/auth";
import { getSiteSettings } from "@/lib/queries";
import { getPendingOrderCount } from "@/lib/repositories/orders";
export default async function AdminPanelLayout({children}:{children:React.ReactNode}){const admin=await requireAdmin();const[settings,pendingOrders]=await Promise.all([getSiteSettings(true),getPendingOrderCount()]);return <div className="admin-shell"><AdminSidebar name={admin.profile.display_name||"Quản trị viên"} email={admin.user.email||""} logoUrl={settings.logoUrl} pendingOrders={pendingOrders}/><div className="admin-main">{children}</div></div>}
