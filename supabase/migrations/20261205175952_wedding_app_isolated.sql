-- ВЕСІЛЬНИЙ ДОДАТОК. Повністю ізольований від планера:
-- жодних записів в auth.users, RLS увімкнено без політик (anon/authenticated не бачать нічого),
-- привілеї відкликано; доступ лише через edge-функцію `wedding` (service role).
-- Акаунти (wed_users) і секрет токена (wed_config.token_secret) створено окремо, не в репозиторії.
create extension if not exists pgcrypto with schema extensions;

create table public.wed_users (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  display_name text not null,
  pass_hash text not null,
  color text not null default '#b5838d',
  created_at timestamptz not null default now()
);

create table public.wed_config (key text primary key, value text not null);

create table public.wed_settings (
  id int primary key default 1 check (id = 1),
  wedding_date date,
  city text default 'Івано-Франківськ',
  guests_est int default 60,
  budget numeric default 0,
  currency text default 'UAH',
  notes text,
  updated_by uuid references public.wed_users(id),
  updated_at timestamptz default now()
);
insert into public.wed_settings (id, wedding_date) values (1, '2027-08-07');

create table public.wed_items (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('venue','vendor','reel','reference','wish','task')),
  category text,
  title text not null,
  status text not null default 'idea',
  price_total numeric,
  currency text default 'UAH',
  address text,
  lat double precision,
  lng double precision,
  url text,
  links jsonb not null default '[]',
  contact text,
  notes jsonb not null default '[]',
  card jsonb,
  tags text[] not null default '{}',
  rating int,
  due_date date,
  done boolean not null default false,
  image_path text,
  sort int default 0,
  archived boolean not null default false,
  created_by uuid references public.wed_users(id),
  updated_by uuid references public.wed_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.wed_items(kind);

create table public.wed_guests (
  id uuid primary key default gen_random_uuid(),
  side text not null check (side in ('bride','groom')),
  name text not null,
  relation text,
  group_name text,
  phone text,
  plus_ones int not null default 0,
  kids int not null default 0,
  status text not null default 'planned',
  table_no text,
  notes text,
  created_by uuid references public.wed_users(id),
  updated_by uuid references public.wed_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.wed_activity (
  id bigint generated always as identity primary key,
  user_id uuid references public.wed_users(id),
  action text not null,
  entity text not null,
  entity_id text,
  summary text,
  created_at timestamptz not null default now()
);
create index on public.wed_activity(created_at desc);

create table public.wed_ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid references public.wed_users(id),
  task text, model text,
  input_tokens int, output_tokens int, cost_usd numeric,
  created_at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['wed_users','wed_config','wed_settings','wed_items','wed_guests','wed_activity','wed_ai_usage'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke all on sequence public.wed_activity_id_seq, public.wed_ai_usage_id_seq from anon, authenticated;

-- Перевірка пароля: доступна лише service_role
create or replace function public.wed_login(p_username text, p_password text)
returns table (id uuid, username text, display_name text, color text)
language sql security definer set search_path = '' as $$
  select u.id, u.username, u.display_name, u.color from public.wed_users u
  where u.username = lower(trim(p_username))
    and u.pass_hash = extensions.crypt(p_password, u.pass_hash);
$$;
revoke all on function public.wed_login(text,text) from public, anon, authenticated;
grant execute on function public.wed_login(text,text) to service_role;

-- Приватний бакет для фото-референсів (без політик: доступ лише через функцію)
insert into storage.buckets (id, name, public) values ('wedding-files','wedding-files', false)
on conflict (id) do nothing;
