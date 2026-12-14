begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(7);

-- Dữ liệu trong file này chỉ tồn tại trong transaction kiểm thử và luôn rollback.
insert into public.orders (code, zalo_user_id, zalo_name, customer_name, customer_phone, phone_verified, shipping_address, subtotal)
values
  ('SH2612140001', 'zalo-revoke-1', 'Khách A', 'Nguyễn Văn A', '0900000001', true, 'Số 1, đường thử, xã thử, tỉnh thử', 100000),
  ('SH2612140002', 'zalo-revoke-1', 'Khách A', 'Nguyễn Văn A', '0900000001', true, 'Số 1, đường thử, xã thử, tỉnh thử', 200000),
  ('SH2612140003', 'zalo-keep-2', 'Khách B', 'Trần Thị B', '0900000002', true, 'Số 2, đường thử, xã thử, tỉnh thử', 300000);

select is(
  (select relrowsecurity from pg_class where oid = 'public.miniapp_consent_revocations'::regclass),
  true,
  'RLS được bật trên bảng miniapp_consent_revocations'
);

select is(
  public.miniapp_revoke_consent('zalo-revoke-1', now()),
  2,
  'Gỡ liên kết đúng 2 đơn của khách rút đồng ý'
);

select results_eq(
  $$select count(*) from public.orders where zalo_user_id = 'zalo-revoke-1' or (code in ('SH2612140001', 'SH2612140002') and zalo_name is not null)$$,
  array[0::bigint],
  'Đơn của khách không còn mã và tên Zalo'
);

select results_eq(
  $$select customer_phone from public.orders where code = 'SH2612140001'$$,
  array['0900000001'::text],
  'Thông tin giao hàng được giữ lại cho shop'
);

select results_eq(
  $$select zalo_user_id from public.orders where code = 'SH2612140003'$$,
  array['zalo-keep-2'::text],
  'Đơn của khách khác không bị ảnh hưởng'
);

select results_eq(
  $$select order_codes from public.miniapp_consent_revocations order by received_at desc limit 1$$,
  array[array['SH2612140001', 'SH2612140002']::text[]],
  'Ghi nhận yêu cầu kèm mã đơn liên quan'
);

set local role anon;
select throws_ok(
  $$select public.miniapp_revoke_consent('zalo-keep-2', null)$$,
  '42501',
  null,
  'Khách vãng lai không gọi được hàm rút đồng ý'
);

reset role;
select * from finish();
rollback;
