"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { ORDER_STATUSES } from "@/lib/repositories/orders";
import type { ActionState } from "./types";

const orderUpdateSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(ORDER_STATUSES),
  adminNote: z.string().trim().max(2000),
});

export async function updateOrder(_: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = orderUpdateSchema.safeParse({
    id: formData.get("id"),
    status: formData.get("status"),
    adminNote: formData.get("adminNote") ?? "",
  });
  if (!parsed.success) return { error: "Dữ liệu cập nhật đơn hàng không hợp lệ." };

  // Quyền được kiểm tra ở server; RLS "orders admin update" vẫn chặn nếu gọi thẳng Supabase.
  const { user, supabase } = await requireAdmin();
  const { data, error } = await supabase.from("orders")
    .update({ status: parsed.data.status, admin_note: parsed.data.adminNote, updated_by: user.id })
    .eq("id", parsed.data.id)
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: "Không thể cập nhật đơn hàng. Vui lòng tải lại trang và thử lại." };

  revalidatePath("/admin", "layout");
  revalidatePath(`/admin/don-hang/${parsed.data.id}`);
  return { success: "Đã lưu thay đổi đơn hàng." };
}
