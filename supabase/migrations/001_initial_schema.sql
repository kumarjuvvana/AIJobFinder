create extension if not exists pgcrypto;

create table if not exists public.job_preferences (
  id integer primary key default 1 check (id = 1),
  job_titles text[] not null default array['Senior .NET Developer','Full Stack Developer','Technical Lead'],
  skills text[] not null default array['.NET','C#','ASP.NET Core','Angular','Node.js','SQL Server','Microservices'],
  locations text[] not null default array['Hyderabad','Vijayawada','Bengaluru','Chennai'],
  work_modes text[] not null default array['remote','hybrid','onsite'],
  experience_years numeric not null default 18,
  min_match_score numeric not null default 75 check (min_match_score between 0 and 100),
  salary_min numeric,
  salary_max numeric,
  schedule text not null default 'daily' check (schedule in ('daily','manual')),
  updated_at timestamptz not null default now()
);
insert into public.job_preferences (id) values (1) on conflict (id) do nothing;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  company text,
  location text,
  work_mode text,
  description text,
  source_name text not null,
  source_url text not null unique,
  published_at timestamptz,
  skills text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists jobs_published_at_idx on public.jobs (published_at desc);

create table if not exists public.job_matches (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  score numeric(5,2) not null,
  matched_skills text[] not null default '{}',
  missing_skills text[] not null default '{}',
  recommendation text not null default 'review',
  evaluated_at timestamptz not null default now()
);

create table if not exists public.discovery_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  finished_at timestamptz,
  source_count integer not null default 0,
  fetched_count integer not null default 0,
  saved_count integer not null default 0,
  error_summary jsonb not null default '[]'::jsonb
);

alter table public.job_preferences enable row level security;
alter table public.jobs enable row level security;
alter table public.job_matches enable row level security;
alter table public.discovery_runs enable row level security;
-- No anon/authenticated policies are created. The Worker uses the server-side service role key.
