-- S HOUSE: tích hợp Checkout SDK của Zalo Mini App (bắt buộc với mini app có mua bán, từ 03/2024).
-- Chạy sau migration 016.
--
-- Luồng (thanh toán khi nhận hàng – COD):
-- 1. Edge Function "miniapp-orders" tạo đơn (checkout_status = 'awaiting') và trả về tham số + MAC cho
--    CheckoutSDK.createOrder. Mini app gửi mã giao dịch Zalo (zalo_checkout_order_id) về để gắn vào đơn.
-- 2. Khi khách xác nhận COD, Zalo gửi Notify tới Edge Function "miniapp-checkout". Notify được lưu vào
--    bảng miniapp_checkout_notifications (Notify có thể tới trước khi mini app kịp gắn mã giao dịch).
-- 3. Khi đơn đã gắn mã và đã có Notify, server gọi API cập nhật trạng thái giao dịch của Zalo
--    (thành công) rồi đặt checkout_status = 'success'. Khách thoát/không hoàn tất thì báo thất bại,
--    đặt checkout_status = 'failed' và hủy đơn.
-- Đơn cũ (trước migration này) có checkout_status = null.

alter table public.orders
  add column if not exists checkout_status text
    check (checkout_status is null or checkout_status in ('awaiting', 'success', 'failed')),
  add column if not exists zalo_checkout_order_id text
    check (zalo_checkout_order_id is null or char_length(zalo_checkout_order_id) between 1 and 64),
  add column if not exists checkout_method text
    check (checkout_method is null or char_length(checkout_method) between 1 and 32),
  add column if not exists checkout_updated_at timestamptz;

create unique index if not exists orders_zalo_checkout_order_id_key
  on public.orders (zalo_checkout_order_id) where zalo_checkout_order_id is not null;

-- Đơn mới từ mini app luôn bắt đầu ở trạng thái chờ khách xác nhận trên Checkout SDK.
create or replace function private.orders_miniapp_checkout_default()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.source = 'zalo_miniapp' and new.checkout_status is null then
    new.checkout_status := 'awaiting';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_miniapp_checkout_default on public.orders;
create trigger orders_miniapp_checkout_default before insert on public.orders
for each row execute function private.orders_miniapp_checkout_default();

-- Notify của Zalo (chỉ gồm mã giao dịch Zalo và phương thức), lưu lại để đối chiếu.
create table if not exists public.miniapp_checkout_notifications (
  zalo_order_id text primary key check (char_length(zalo_order_id) between 1 and 64),
  method text not null check (char_length(method) between 1 and 32),
  received_at timestamptz not null default now()
);

alter table public.miniapp_checkout_notifications enable row level security;
revoke all on table public.miniapp_checkout_notifications from anon, authenticated;

-- Gắn mã giao dịch Zalo vào đơn của đúng khách. Trả về trạng thái đơn và phương thức Zalo đã báo (nếu có).
create or replace function public.miniapp_checkout_attach(p_zalo_user_id text, p_code text, p_zalo_order_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_method text;
begin
  if p_zalo_user_id is null or char_length(p_zalo_user_id) not between 1 and 64 then
    raise exception 'INVALID_USER' using errcode = '22023';
  end if;
  if p_zalo_order_id is not null and char_length(p_zalo_order_id) not between 1 and 64 then
    raise exception 'INVALID_CHECKOUT_ORDER' using errcode = '22023';
  end if;

  select * into v_order from public.orders
  where code = p_code and zalo_user_id = p_zalo_user_id
  for update;
  if not found then
    raise exception 'ORDER_NOT_FOUND' using errcode = '22023';
  end if;

  if p_zalo_order_id is not null then
    if v_order.zalo_checkout_order_id is null then
      if exists (select 1 from public.orders where zalo_checkout_order_id = p_zalo_order_id) then
        raise exception 'CHECKOUT_ORDER_IN_USE' using errcode = '22023';
      end if;
      update public.orders
      set zalo_checkout_order_id = p_zalo_order_id, checkout_updated_at = now()
      where id = v_order.id;
      v_order.zalo_checkout_order_id := p_zalo_order_id;
    elsif v_order.zalo_checkout_order_id <> p_zalo_order_id then
      raise exception 'CHECKOUT_ORDER_MISMATCH' using errcode = '22023';
    end if;
  end if;

  if v_order.zalo_checkout_order_id is not null then
    select n.method into v_method from public.miniapp_checkout_notifications n
    where n.zalo_order_id = v_order.zalo_checkout_order_id;
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'code', v_order.code,
    'status', v_order.status,
    'checkoutStatus', v_order.checkout_status,
    'zaloOrderId', v_order.zalo_checkout_order_id,
    'notifiedMethod', v_method
  );
end;
$$;

-- Ghi nhận Notify của Zalo (gọi nhiều lần không sao). Trả về đơn đã gắn mã giao dịch này, nếu có.
create or replace function public.miniapp_checkout_record_notify(p_zalo_order_id text, p_method text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  if p_zalo_order_id is null or char_length(p_zalo_order_id) not between 1 and 64 then
    raise exception 'INVALID_CHECKOUT_ORDER' using errcode = '22023';
  end if;
  if p_method is null or char_length(p_method) not between 1 and 32 then
    raise exception 'INVALID_METHOD' using errcode = '22023';
  end if;

  insert into public.miniapp_checkout_notifications (zalo_order_id, method)
  values (p_zalo_order_id, p_method)
  on conflict (zalo_order_id) do nothing;

  select * into v_order from public.orders where zalo_checkout_order_id = p_zalo_order_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'id', v_order.id,
    'code', v_order.code,
    'status', v_order.status,
    'checkoutStatus', v_order.checkout_status,
    'zaloOrderId', v_order.zalo_checkout_order_id,
    'notifiedMethod', p_method
  );
end;
$$;

-- Chốt kết quả giao dịch, chỉ từ trạng thái 'awaiting'. Thất bại thì hủy đơn còn đang chờ xác nhận.
-- Trả về checkout_status sau khi cập nhật.
create or replace function public.miniapp_checkout_set_result(p_order_id uuid, p_result text, p_method text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if p_result not in ('success', 'failed') then
    raise exception 'INVALID_RESULT' using errcode = '22023';
  end if;

  update public.orders
  set checkout_status = p_result,
      checkout_method = coalesce(left(p_method, 32), checkout_method),
      checkout_updated_at = now(),
      status = case when p_result = 'failed' and status = 'pending' then 'cancelled'::public.order_status else status end
  where id = p_order_id and checkout_status = 'awaiting';

  select checkout_status into v_status from public.orders where id = p_order_id;
  return v_status;
end;
$$;

-- Danh sách đơn cho mini app: thêm trạng thái giao dịch.
create or replace function public.miniapp_list_orders(p_zalo_user_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
  from (
    select o.created_at, jsonb_build_object(
      'id', o.id,
      'code', o.code,
      'status', o.status,
      'checkoutStatus', o.checkout_status,
      'total', o.subtotal,
      'createdAt', o.created_at,
      'customerName', o.customer_name,
      'customerPhone', o.customer_phone,
      'address', o.shipping_address,
      'note', o.note,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', i.product_name, 'code', i.product_code, 'price', i.unit_price, 'quantity', i.quantity
        ) order by i.product_name)
        from public.order_items i where i.order_id = o.id
      ), '[]'::jsonb)
    ) as row_data
    from public.orders o
    where o.zalo_user_id = p_zalo_user_id
    order by o.created_at desc
    limit 30
  ) recent;
$$;

revoke all on function public.miniapp_checkout_attach(text, text, text) from public, anon, authenticated;
revoke all on function public.miniapp_checkout_record_notify(text, text) from public, anon, authenticated;
revoke all on function public.miniapp_checkout_set_result(uuid, text, text) from public, anon, authenticated;
grant execute on function public.miniapp_checkout_attach(text, text, text) to service_role;
grant execute on function public.miniapp_checkout_record_notify(text, text) to service_role;
grant execute on function public.miniapp_checkout_set_result(uuid, text, text) to service_role;

-- Kết quả cần thấy: miniapp_checkout_ready = true.
select
  to_regclass('public.miniapp_checkout_notifications') is not null
  and to_regprocedure('public.miniapp_checkout_attach(text, text, text)') is not null
  and to_regprocedure('public.miniapp_checkout_set_result(uuid, text, text)') is not null
  as miniapp_checkout_ready;
