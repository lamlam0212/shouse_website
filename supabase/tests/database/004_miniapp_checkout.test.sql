begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(13);

-- Dữ liệu trong file này chỉ tồn tại trong transaction kiểm thử và luôn rollback.
insert into public.orders (code, zalo_user_id, customer_name, customer_phone, phone_verified, shipping_address, subtotal)
values
  ('SH2612150001', 'zalo-co-1', 'Nguyễn Văn A', '0900000001', true, 'Số 1, đường thử, xã thử, tỉnh thử', 100000),
  ('SH2612150002', 'zalo-co-1', 'Nguyễn Văn A', '0900000001', true, 'Số 1, đường thử, xã thử, tỉnh thử', 200000);
insert into public.orders (code, source, customer_name, customer_phone, shipping_address, subtotal)
values ('SH2612150003', 'manual', 'Trần Thị B', '0900000002', 'Số 2, đường thử, xã thử, tỉnh thử', 300000);

select results_eq(
  $$select checkout_status from public.orders where code in ('SH2612150001', 'SH2612150003') order by code$$,
  $$values ('awaiting'::text), (null::text)$$,
  'Đơn mini app mới chờ Checkout SDK; đơn nhập tay không bị ảnh hưởng'
);

select is(
  (select relrowsecurity from pg_class where oid = 'public.miniapp_checkout_notifications'::regclass),
  true,
  'RLS được bật trên bảng miniapp_checkout_notifications'
);

select throws_ok(
  $$select public.miniapp_checkout_attach('zalo-khac', 'SH2612150001', 'zmp-1')$$,
  '22023',
  'ORDER_NOT_FOUND',
  'Không gắn được giao dịch vào đơn của người khác'
);

-- Notify tới trước khi mini app gắn mã giao dịch
select is(
  public.miniapp_checkout_record_notify('zmp-1', 'COD'),
  null,
  'Notify chưa khớp đơn nào thì chỉ được lưu lại'
);

select is(
  public.miniapp_checkout_attach('zalo-co-1', 'SH2612150001', 'zmp-1') ->> 'notifiedMethod',
  'COD',
  'Gắn mã giao dịch thấy được Notify đã nhận'
);

select is(
  public.miniapp_checkout_record_notify('zmp-1', 'COD') ->> 'code',
  'SH2612150001',
  'Notify gửi lại trả về đúng đơn đã gắn'
);

select throws_ok(
  $$select public.miniapp_checkout_attach('zalo-co-1', 'SH2612150002', 'zmp-1')$$,
  '22023',
  'CHECKOUT_ORDER_IN_USE',
  'Một giao dịch Zalo không gắn được vào 2 đơn'
);

select throws_ok(
  $$select public.miniapp_checkout_attach('zalo-co-1', 'SH2612150001', 'zmp-khac')$$,
  '22023',
  'CHECKOUT_ORDER_MISMATCH',
  'Đơn đã gắn giao dịch thì không đổi sang giao dịch khác'
);

select is(
  public.miniapp_checkout_set_result((select id from public.orders where code = 'SH2612150001'), 'success', 'COD'),
  'success',
  'Chốt giao dịch thành công'
);

select is(
  public.miniapp_checkout_set_result((select id from public.orders where code = 'SH2612150001'), 'failed', null),
  'success',
  'Giao dịch đã chốt thì không bị đổi lại'
);

select is(
  public.miniapp_checkout_set_result((select id from public.orders where code = 'SH2612150002'), 'failed', null),
  'failed',
  'Chốt giao dịch thất bại'
);

select results_eq(
  $$select status::text from public.orders where code in ('SH2612150001', 'SH2612150002') order by code$$,
  $$values ('pending'::text), ('cancelled'::text)$$,
  'Giao dịch thất bại thì đơn bị hủy, giao dịch thành công thì đơn chờ shop xác nhận'
);

set local role anon;
select throws_ok(
  $$select public.miniapp_checkout_record_notify('zmp-2', 'COD')$$,
  '42501',
  null,
  'Khách vãng lai không gọi được hàm Notify'
);

reset role;
select * from finish();
rollback;
