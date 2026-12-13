"use client";

import { Save } from "lucide-react";
import { startTransition, useActionState, useState, type FormEvent } from "react";
import { updateOrder } from "@/app/admin/actions/orders";
import type { ActionState } from "@/app/admin/actions/types";

const statusOptions = [
  { value: "pending", label: "Chờ xác nhận" },
  { value: "confirmed", label: "Đã xác nhận" },
  { value: "shipping", label: "Đang giao" },
  { value: "completed", label: "Hoàn thành" },
  { value: "cancelled", label: "Đã hủy" },
];

export function OrderEditor({ id, status, adminNote }: { id: string; status: string; adminNote: string }) {
  const [state, action, pending] = useActionState(updateOrder, {} as ActionState);
  const [currentStatus, setCurrentStatus] = useState(status);
  const [note, setNote] = useState(adminNote);

  // Gọi action qua onSubmit thay vì <form action>: React 19 tự reset form sau action,
  // làm ô trạng thái nhảy về giá trị cũ dù đơn đã được lưu.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => action(formData));
  }

  return <form onSubmit={submit} className="order-editor">
    <input type="hidden" name="id" value={id} />
    <label>
      <span>Trạng thái đơn</span>
      <select name="status" value={currentStatus} onChange={(event) => setCurrentStatus(event.target.value)} disabled={pending}>
        {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
    <label>
      <span>Ghi chú nội bộ</span>
      <textarea name="adminNote" value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} rows={4} disabled={pending} placeholder="Ví dụ: đã gọi xác nhận, giao qua GHTK, mã vận đơn..." />
      <small>Chỉ quản trị viên thấy, khách hàng không xem được.</small>
    </label>
    <button className="button button-primary" type="submit" disabled={pending}><Save /> {pending ? "Đang lưu..." : "Lưu thay đổi"}</button>
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    {state.success && <p className="form-success" role="status">{state.success}</p>}
  </form>;
}
