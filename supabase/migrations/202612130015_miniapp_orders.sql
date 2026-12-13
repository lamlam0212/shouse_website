-- S HOUSE: đơn hàng từ Zalo Mini App.
-- Chạy sau migration 001 đến 014.
-- Mini app KHÔNG ghi trực tiếp vào bảng: mọi đơn đi qua Edge Function "miniapp-orders"
-- (xác minh access token Zalo) rồi gọi hàm miniapp_create_order bằng service role.

do $$ begin
  create type public.order_status as enum ('pending', 'confirmed', 'shipping', 'completed', 'cancelled');
exception when duplicate_object then null;
end $$;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^SH[0-9]{10}$'),
  source text not null default 'zalo_miniapp' check (source in ('zalo_miniapp', 'website', 'manual')),
  status public.order_status not null default 'pending',
  zalo_user_id text check (zalo_user_id is null or char_length(zalo_user_id) between 1 and 64),
  zalo_name text check (zalo_name is null or char_length(zalo_name) <= 120),
  customer_name text not null check (char_length(customer_name) between 2 and 120),
  customer_phone text not null check (customer_phone ~ '^0[0-9]{9}$'),
  phone_verified boolean not null default false,
  shipping_address text not null check (char_length(shipping_address) between 10 and 500),
  note text not null default '' check (char_length(note) <= 500),
  subtotal numeric(14,2) not null check (subtotal >= 0),
  admin_note text not null default '' check (char_length(admin_note) <= 2000),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Đơn từ mini app bắt buộc có SĐT lấy từ Zalo (khách đã đồng ý chia sẻ)
  constraint orders_miniapp_phone_verified check (source <> 'zalo_miniapp' or phone_verified)
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  -- Lưu bản chụp tên/mã/giá tại thời điểm đặt để đơn cũ không đổi khi sản phẩm được sửa
  product_name text not null check (char_length(product_name) between 1 and 180),
  product_code text not null check (char_length(product_code) between 1 and 60),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity between 1 and 99),
  line_total numeric(14,2) generated always as (unit_price * quantity) stored
);

create index if not exists orders_status_created_idx on public.orders (status, created_at desc);
create index if not exists orders_zalo_user_idx on public.orders (zalo_user_id, created_at desc);
create index if not exists order_items_order_id_idx on public.order_items (order_id);
create index if not exists order_items_product_id_idx on public.order_items (product_id);

drop trigger if exists orders_set_updated_at on public.orders;
create trigger orders_set_updated_at before update on public.orders
for each row execute function private.set_updated_at();

alter table public.orders enable row level security;
alter table public.order_items enable row level security;

revoke all on table public.orders from anon, authenticated;
revoke all on table public.order_items from anon, authenticated;
grant select on table public.orders, public.order_items to authenticated;
grant update (status, admin_note, updated_by) on table public.orders to authenticated;

drop policy if exists "orders admin read" on public.orders;
create policy "orders admin read" on public.orders for select to authenticated
using ((select private.is_admin()));
drop policy if exists "orders admin update" on public.orders;
create policy "orders admin update" on public.orders for update to authenticated
using ((select private.is_admin())) with check ((select private.is_admin()));
drop policy if exists "order items admin read" on public.order_items;
create policy "order items admin read" on public.order_items for select to authenticated
using ((select private.is_admin()));

-- Tạo đơn trong một transaction: giá luôn lấy từ database, không tin giá do client gửi.
create or replace function public.miniapp_create_order(
  p_zalo_user_id text,
  p_zalo_name text,
  p_customer jsonb,
  p_items jsonb,
  p_phone_verified boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_code text;
  v_subtotal numeric(14,2);
  v_product_ids uuid[];
  v_quantities integer[];
  v_requested integer;
  v_found integer;
  v_recent integer;
begin
  if p_zalo_user_id is null or char_length(p_zalo_user_id) not between 1 and 64 then
    raise exception 'INVALID_USER' using errcode = '22023';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 30 then
    raise exception 'INVALID_ITEMS' using errcode = '22023';
  end if;

  -- Chống spam: tối đa 5 đơn mỗi giờ cho một tài khoản Zalo
  select count(*) into v_recent
  from public.orders
  where zalo_user_id = p_zalo_user_id and created_at > now() - interval '1 hour';
  if v_recent >= 5 then
    raise exception 'RATE_LIMITED' using errcode = '22023';
  end if;

  -- Gộp các dòng trùng sản phẩm
  select array_agg(product_id), array_agg(quantity)
  into v_product_ids, v_quantities
  from (
    select (item ->> 'productId')::uuid as product_id, sum((item ->> 'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) as item
    group by 1
  ) grouped;

  if exists (select 1 from unnest(v_quantities) q where q is null or q not between 1 and 99) then
    raise exception 'INVALID_QUANTITY' using errcode = '22023';
  end if;

  v_requested := cardinality(v_product_ids);
  select count(*), sum(p.price * r.quantity)
  into v_found, v_subtotal
  from unnest(v_product_ids, v_quantities) as r(product_id, quantity)
  join public.products p on p.id = r.product_id
  where p.status = 'published' and p.price is not null;
  if v_found <> v_requested then
    raise exception 'PRODUCT_UNAVAILABLE' using errcode = '22023';
  end if;

  loop
    v_code := 'SH' || to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYMMDD')
      || lpad(floor(random() * 10000)::integer::text, 4, '0');
    exit when not exists (select 1 from public.orders where code = v_code);
  end loop;

  insert into public.orders (
    code, source, zalo_user_id, zalo_name, customer_name, customer_phone, phone_verified,
    shipping_address, note, subtotal
  ) values (
    v_code, 'zalo_miniapp', p_zalo_user_id, nullif(left(coalesce(p_zalo_name, ''), 120), ''),
    btrim(p_customer ->> 'name'), btrim(p_customer ->> 'phone'), coalesce(p_phone_verified, false),
    btrim(p_customer ->> 'address'), left(btrim(coalesce(p_customer ->> 'note', '')), 500), v_subtotal
  )
  returning id into v_order_id;

  insert into public.order_items (order_id, product_id, product_name, product_code, unit_price, quantity)
  select v_order_id, p.id, p.name, p.code, p.price, r.quantity
  from unnest(v_product_ids, v_quantities) as r(product_id, quantity)
  join public.products p on p.id = r.product_id;

  return jsonb_build_object('id', v_order_id, 'code', v_code, 'total', v_subtotal);
end;
$$;

-- 30 đơn gần nhất của một tài khoản Zalo, kèm sản phẩm.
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

revoke all on function public.miniapp_create_order(text, text, jsonb, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.miniapp_list_orders(text) from public, anon, authenticated;
grant execute on function public.miniapp_create_order(text, text, jsonb, jsonb, boolean) to service_role;
grant execute on function public.miniapp_list_orders(text) to service_role;

-- Kết quả cần thấy: miniapp_orders_ready = true.
select
  to_regclass('public.orders') is not null
  and to_regclass('public.order_items') is not null
  and to_regprocedure('public.miniapp_create_order(text, text, jsonb, jsonb, boolean)') is not null
  as miniapp_orders_ready;
