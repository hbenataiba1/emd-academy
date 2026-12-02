-- Chat between instructors and the Academy team (the team answers from the CRM).
-- Run once in the Academy Supabase project: SQL Editor -> New query -> paste -> Run.

create table if not exists public.instructor_chat_messages (
  id uuid primary key default gen_random_uuid(),
  instructor_id uuid not null references auth.users(id) on delete cascade,
  sender text not null check (sender in ('instructor', 'team')),
  sender_name text,
  body text not null default '',
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  -- the alert email that told the instructor about this message (to show in the CRM if it was sent and opened)
  email_log_id uuid
);

alter table public.instructor_chat_messages add column if not exists email_log_id uuid;

create index if not exists idx_instructor_chat_thread on public.instructor_chat_messages(instructor_id, created_at);
create index if not exists idx_instructor_chat_unread on public.instructor_chat_messages(sender, instructor_id) where read_at is null;

-- When each side was last seen (to know if an email is needed) and last emailed.
create table if not exists public.instructor_chat_presence (
  instructor_id uuid primary key references auth.users(id) on delete cascade,
  instructor_seen_at timestamptz,
  team_seen_at timestamptz,
  instructor_emailed_at timestamptz,
  team_emailed_at timestamptz
);

-- Only the servers (service role) read and write these tables.
alter table public.instructor_chat_messages enable row level security;
alter table public.instructor_chat_presence enable row level security;
