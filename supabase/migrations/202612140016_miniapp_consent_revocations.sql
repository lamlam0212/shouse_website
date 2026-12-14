-- S HOUSE: xử lý sự kiện Zalo "user.revoke.consent" (khách rút lại đồng ý và yêu cầu xóa dữ liệu Mini App).
-- Chạy sau migration 015.
-- Edge Function "miniapp-webhook" xác minh chữ ký của Zalo rồi gọi hàm miniapp_revoke_consent bằng service role.
--
-- Cách xử lý:
-- - Gỡ liên kết tài khoản Zalo khỏi các đơn của khách (xóa zalo_user_id, zalo_name), nên khách không còn
--   xem được các đơn đó trong mini app.
-- - Họ tên, số điện thoại và địa chỉ trên đơn được giữ lại để shop hoàn tất giao hàng và bảo hành.
--   Mỗi yêu cầu được ghi vào bảng miniapp_consent_revocations kèm mã đơn liên quan để quản trị viên xử lý tiếp.
--   Bảng này không lưu mã người dùng Zalo, vì khách đã yêu cầu xóa.

create table if not exists public.miniapp_consent_revocations (
  id uuid primary key default gen_random_uuid(),
  event_at timestamptz,
  order_codes text[] not null default '{}',
  received_at timestamptz not null default now()
);

create index if not exists miniapp_consent_revocations_received_idx
  on public.miniapp_consent_revocations (received_at desc);

alter table public.miniapp_consent_revocations enable row level security;
revoke all on table public.miniapp_consent_revocations from anon, authenticated;
grant select on table public.miniapp_consent_revocations to authenticated;

drop policy if exists "consent revocations admin read" on public.miniapp_consent_revocations;
create policy "consent revocations admin read" on public.miniapp_consent_revocations for select to authenticated
using ((select private.is_admin()));

create or replace function public.miniapp_revoke_consent(p_zalo_user_id text, p_event_at timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_codes text[];
begin
  if p_zalo_user_id is null or char_length(p_zalo_user_id) not between 1 and 64 then
    raise exception 'invalid zalo user id' using errcode = '22023';
  end if;

  with unlinked as (
    update public.orders
    set zalo_user_id = null, zalo_name = null
    where zalo_user_id = p_zalo_user_id
    returning code
  )
  select coalesce(array_agg(code order by code), '{}') into v_codes from unlinked;

  insert into public.miniapp_consent_revocations (event_at, order_codes)
  values (p_event_at, v_codes);

  return coalesce(array_length(v_codes, 1), 0);
end;
$$;

revoke all on function public.miniapp_revoke_consent(text, timestamptz) from public, anon, authenticated;
grant execute on function public.miniapp_revoke_consent(text, timestamptz) to service_role;

-- Kết quả cần thấy: miniapp_consent_ready = true.
select
  to_regclass('public.miniapp_consent_revocations') is not null
  and to_regprocedure('public.miniapp_revoke_consent(text, timestamptz)') is not null
  as miniapp_consent_ready;
