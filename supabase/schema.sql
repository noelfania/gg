create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notes_user_created_idx on public.notes (user_id, created_at);

alter table public.notes enable row level security;

revoke all on public.notes from anon;
grant select, insert, update, delete on public.notes to authenticated;

-- 利用を許可するメール（クライアントからは参照不可。値は DB にだけ入れ、リポジトリには書かない）
create table if not exists public.allowed_emails (
  email text primary key
);
alter table public.allowed_emails enable row level security;
revoke all on public.allowed_emails from anon, authenticated;

-- ログイン中のユーザーのメールが allowed_emails にあるか
create or replace function public.is_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(auth.jwt() ->> 'email')
  );
$$;
revoke execute on function public.is_allowed() from public, anon;
grant execute on function public.is_allowed() to authenticated;

drop policy if exists "notes_owner_all" on public.notes;
create policy "notes_owner_all" on public.notes
  for all
  to authenticated
  using (auth.uid() = user_id and (select public.is_allowed()))
  with check (auth.uid() = user_id and (select public.is_allowed()));

-- 「내 물건」タブ: 買った物（items.json の 1件 = 1行、data に丸ごと）とサイズ表
create table if not exists public.items (
  id text not null,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  category text not null default '',
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.items enable row level security;
revoke all on public.items from anon;
grant select, insert, update, delete on public.items to authenticated;
drop policy if exists "items_owner_all" on public.items;
create policy "items_owner_all" on public.items
  for all to authenticated
  using (auth.uid() = user_id and (select public.is_allowed()))
  with check (auth.uid() = user_id and (select public.is_allowed()));

create table if not exists public.sizes (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand text not null,
  kind text not null,
  size text not null default '',
  note text not null default ''
);
create index if not exists sizes_user_idx on public.sizes (user_id);
alter table public.sizes enable row level security;
revoke all on public.sizes from anon;
grant select, insert, update, delete on public.sizes to authenticated;
drop policy if exists "sizes_owner_all" on public.sizes;
create policy "sizes_owner_all" on public.sizes
  for all to authenticated
  using (auth.uid() = user_id and (select public.is_allowed()))
  with check (auth.uid() = user_id and (select public.is_allowed()));

-- 写真（base64 の data URL）。items.data の photo_id と tips[].photo_id から参照する
create table if not exists public.photos (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data text not null check (length(data) <= 1000000 and data ~ '^data:image/(webp|jpeg|png);base64,'),
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.photos enable row level security;
revoke all on public.photos from anon;
grant select, insert, update, delete on public.photos to authenticated;
drop policy if exists "photos_owner_all" on public.photos;
create policy "photos_owner_all" on public.photos
  for all to authenticated
  using (auth.uid() = user_id and (select public.is_allowed()))
  with check (auth.uid() = user_id and (select public.is_allowed()));
