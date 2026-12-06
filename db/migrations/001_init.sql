-- KPI extraction pipeline. Lives in its own schema, which Supabase does not expose
-- through the Data API (only `public` is), so nothing here is reachable with the anon key.
create schema if not exists kpi;
set search_path = kpi;

create table companies (
  ticker                 text primary key,
  cik                    text not null unique,          -- zero-padded, 10 digits
  name                   text not null,
  release_forms          text[] not null,               -- {8-K,8-K/A} or {6-K}
  fiscal_year_end_month  int  not null check (fiscal_year_end_month between 1 and 12),
  created_at             timestamptz not null default now()
);

create table filings (
  accession          text primary key,                  -- 0001543151-26-000039
  ticker             text not null references companies on delete cascade,
  form               text not null,
  filing_date        date not null,
  report_date        date,
  items              text[] not null default '{}',
  fiscal_period_end  date not null,                     -- hint: quarter the release most likely reports
  filing_url         text not null,
  discovered_at      timestamptz not null default now()
);
create index filings_ticker_date on filings (ticker, filing_date);

create table exhibits (
  id           bigint generated always as identity primary key,
  accession    text not null references filings on delete cascade,
  type         text not null,                           -- EX-99.1
  name         text not null,                           -- file name on EDGAR
  description  text not null default '',
  url          text not null,
  raw_key      text,                                    -- object-store key of the fetched HTML
  unique (accession, type)
);

-- Cleaned text, one row per converter version. Rows are never updated: a new
-- converter adds a row, so observations keep pointing at the text they were checked against.
create table document_texts (
  id          bigint generated always as identity primary key,
  exhibit_id  bigint not null references exhibits on delete cascade,
  converter   text not null,                            -- html-md@1
  sha256      text not null,
  markdown    text not null,
  created_at  timestamptz not null default now(),
  unique (exhibit_id, converter, sha256)
);

-- KPI catalogs, versioned per company. Exactly one active version at a time.
create table catalogs (
  ticker      text not null references companies on delete cascade,
  version     int  not null,
  status      text not null check (status in ('proposed', 'active', 'superseded', 'rejected')),
  kpis        jsonb not null,                           -- KpiDefinition[] (validated in code)
  source      text not null,                            -- 'model:claude-opus-5-5', 'file:data/catalog/META.json', 'user:…'
  notes       jsonb,                                    -- e.g. the model's excluded list
  created_at  timestamptz not null default now(),
  primary key (ticker, version)
);
create unique index catalogs_one_active on catalogs (ticker) where status = 'active';

-- One model call over one document text.
create table extraction_runs (
  id                bigint generated always as identity primary key,
  exhibit_id        bigint not null references exhibits on delete cascade,
  document_text_id  bigint not null references document_texts on delete cascade,
  catalog_ticker    text not null,
  catalog_version   int  not null,
  prompt_version    text not null,
  model             text not null,                      -- the model that actually served it
  effort            text not null,
  status            text not null check (status in ('succeeded', 'failed')),
  error             text,
  input_tokens      int not null default 0,
  output_tokens     int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  not_found         text[] not null default '{}',
  other_kpis_seen   text[] not null default '{}',
  created_at        timestamptz not null default now(),
  foreign key (catalog_ticker, catalog_version) references catalogs (ticker, version)
);
create index extraction_runs_exhibit on extraction_runs (exhibit_id, created_at desc);

create table observations (
  id                bigint generated always as identity primary key,
  run_id            bigint not null references extraction_runs on delete cascade,
  ticker            text not null references companies on delete cascade,
  kpi_id            text not null,
  segment           text,
  period_end        date not null,
  period_label      text not null,
  value_as_written  text not null,
  scale             text not null,
  value             double precision not null,
  approximate       boolean not null,
  quote             text not null,
  -- Deterministic validation; recomputed for the whole company after each run.
  status            text not null check (status in ('verified', 'needs_review', 'rejected')),
  checks            jsonb not null default '[]',
  validated_at      timestamptz not null default now()
);
create index observations_series on observations (ticker, kpi_id, segment, period_end);
create index observations_run on observations (run_id);

-- Human decisions. Latest review per observation wins; history is kept.
create table reviews (
  id               bigint generated always as identity primary key,
  observation_id   bigint not null references observations on delete cascade,
  decision         text not null check (decision in ('approve', 'reject', 'correct')),
  corrected_value  double precision,
  note             text,
  reviewer         text not null,
  created_at       timestamptz not null default now(),
  check (decision <> 'correct' or corrected_value is not null)
);
create index reviews_observation on reviews (observation_id, created_at desc);
