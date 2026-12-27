-- Dokumen manual yang diterbitkan mitra. Terpisah dari orders agar tidak memengaruhi
-- komisi, pendapatan, pembayaran, atau laporan booking otomatis.
create table if not exists public.manual_documents (
  id bigint generated always as identity primary key,
  jenis text not null check (jenis in ('invoice','surat_jalan')),
  nomor text unique,
  token text not null unique check (token ~ '^[a-f0-9]{32}$'),
  driver_slug text not null references public.drivers(slug) on delete restrict,
  status text not null default 'aktif' check (status in ('aktif','dibatalkan')),
  data jsonb not null default '{}'::jsonb,
  revisi integer not null default 1 check (revisi >= 1),
  dibuat_pada timestamptz not null default now(),
  diubah_pada timestamptz not null default now()
);

create index if not exists manual_documents_driver_created_idx
  on public.manual_documents (driver_slug, dibuat_pada desc);
create index if not exists manual_documents_kind_number_idx
  on public.manual_documents (jenis, nomor);

alter table public.manual_documents enable row level security;
revoke all on public.manual_documents from anon, authenticated;
grant select, insert, update, delete on public.manual_documents to service_role;
grant usage, select on sequence public.manual_documents_id_seq to service_role;

comment on table public.manual_documents is
  'Invoice dan surat jalan manual mitra; tidak terhubung ke orders atau kas.';
