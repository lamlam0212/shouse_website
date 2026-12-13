begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(13);

-- Dữ liệu trong file này chỉ tồn tại trong transaction kiểm thử và luôn rollback.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values
  ('00000000-0000-0000-0000-000000000000', '11000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated', 'order-admin@s-house.local', crypt('not-used', gen_salt('bf')), now(), '{}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '11000000-0000-0000-0000-000000000002', 'authenticated', 'authenticated', 'order-user@s-house.local', crypt('not-used', gen_salt('bf')), now(), '{}', '{}', now(), now(), '', '', '', '');

update public.profiles set role = 'admin' where id = '11000000-0000-0000-0000-000000000001';

insert into public.categories (id, name, slug, is_active)
values ('21000000-0000-0000-0000-000000000001', 'Danh mục đơn hàng', 'danh-muc-don-hang', true);

insert into public.products (id, category_id, name, code, slug, status, price, created_by, updated_by)
values
  ('31000000-0000-0000-0000-000000000001', '21000000-0000-0000-0000-000000000001', 'Bộ kiểm thử', 'ORD-PUB', 'ord-pub', 'published', 295000, '11000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001'),
  ('31000000-0000-0000-0000-000000000002', '21000000-0000-0000-0000-000000000001', 'Bộ nháp', 'ORD-DRAFT', 'ord-draft', 'draft', 100000, '11000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001'),
  ('31000000-0000-0000-0000-000000000003', '21000000-0000-0000-0000-000000000001', 'Bộ chưa có giá', 'ORD-NOPRICE', 'ord-noprice', 'published', null, '11000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001');

select is(
  (select relrowsecurity from pg_class where oid = 'public.orders'::regclass),
  true,
  'RLS được bật trên bảng orders'
);

-- Khách ẩn danh: không đọc, không tạo đơn trực tiếp
set local role anon;
set local request.jwt.claim.sub = '';
set local request.jwt.claim.role = 'anon';

select throws_ok(
  $$select count(*) from public.orders$$,
  '42501',
  null,
  'Khách ẩn danh không đọc được bảng orders'
);
select throws_ok(
  $$select public.miniapp_create_order('zalo-1', 'A', '{"name":"Nguyễn A","phone":"0912345678","address":"Số 1 đường ABC, xã X, tỉnh Y"}', '[{"productId":"31000000-0000-0000-0000-000000000001","quantity":1}]')$$,
  '42501',
  null,
  'Khách ẩn danh không gọi được hàm tạo đơn'
);

-- Edge Function dùng service role
reset role;
set local role service_role;

select is(
  (public.miniapp_create_order(
    'zalo-1', 'Khách A',
    '{"name":"Nguyễn A","phone":"0912345678","address":"Số 1 đường ABC, xã X, tỉnh Y","note":"Gọi trước"}',
    '[{"productId":"31000000-0000-0000-0000-000000000001","quantity":1},{"productId":"31000000-0000-0000-0000-000000000001","quantity":1}]',
    true
  ) ->> 'total')::numeric,
  590000::numeric,
  'Tổng tiền tính từ giá trong database và gộp dòng trùng'
);
select results_eq(
  $$select quantity from public.order_items i join public.orders o on o.id = i.order_id where o.zalo_user_id = 'zalo-1'$$,
  array[2],
  'Hai dòng cùng sản phẩm được gộp thành một'
);
select throws_like(
  $$select public.miniapp_create_order('zalo-1', '', '{"name":"Nguyễn A","phone":"0912345678","address":"Số 1 đường ABC, xã X, tỉnh Y"}', '[{"productId":"31000000-0000-0000-0000-000000000002","quantity":1}]', true)$$,
  '%PRODUCT_UNAVAILABLE%',
  'Không đặt được sản phẩm nháp'
);
select throws_like(
  $$select public.miniapp_create_order('zalo-1', '', '{"name":"Nguyễn A","phone":"0912345678","address":"Số 1 đường ABC, xã X, tỉnh Y"}', '[{"productId":"31000000-0000-0000-0000-000000000003","quantity":1}]', true)$$,
  '%PRODUCT_UNAVAILABLE%',
  'Không đặt được sản phẩm chưa có giá'
);
select throws_like(
  $$select public.miniapp_create_order('zalo-1', '', '{"name":"Nguyễn A","phone":"0912345678","address":"Số 1 đường ABC, xã X, tỉnh Y"}', '[{"productId":"31000000-0000-0000-0000-000000000001","quantity":100}]', true)$$,
  '%INVALID_QUANTITY%',
  'Không đặt quá 99 sản phẩm một dòng'
);
select throws_like(
  $$select public.miniapp_create_order('zalo-2', '', '{"name":"Nguyễn B","phone":"0912345679","address":"Số 2 đường ABC, xã X, tỉnh Y"}', '[{"productId":"31000000-0000-0000-0000-000000000001","quantity":1}]', false)$$,
  '%orders_miniapp_phone_verified%',
  'Đơn mini app không có SĐT xác minh qua Zalo bị từ chối'
);
select is(
  jsonb_array_length(public.miniapp_list_orders('zalo-1')),
  1,
  'Khách xem được đơn của chính mình'
);
select is(
  jsonb_array_length(public.miniapp_list_orders('zalo-khac')),
  0,
  'Khách khác không thấy đơn của người khác'
);

-- Người dùng đăng nhập nhưng không phải quản trị viên
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '11000000-0000-0000-0000-000000000002';
set local request.jwt.claim.role = 'authenticated';
select results_eq('select count(*) from public.orders', array[0::bigint], 'Người dùng thường không thấy đơn hàng');

-- Quản trị viên
set local request.jwt.claim.sub = '11000000-0000-0000-0000-000000000001';
select results_eq('select count(*) from public.orders', array[1::bigint], 'Quản trị viên thấy đơn hàng');

reset role;
select * from finish();
rollback;
