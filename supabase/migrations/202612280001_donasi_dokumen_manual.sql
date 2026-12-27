-- Donasi wajib sebelum penerbitan invoice / surat jalan manual.
alter table public.kas_pending
  drop constraint if exists kas_pending_tujuan_check;

alter table public.kas_pending
  add constraint kas_pending_tujuan_check check (tujuan in ('kas','khusus','dokumen'));

alter table public.kas_pending
  add column if not exists dokumen_jenis text,
  add column if not exists dokumen_data jsonb,
  add column if not exists manual_document_id bigint;

alter table public.manual_documents
  add column if not exists kas_pending_id uuid references public.kas_pending(id);

create unique index if not exists manual_documents_kas_pending_id_uidx
  on public.manual_documents(kas_pending_id)
  where kas_pending_id is not null;

create index if not exists kas_pending_dokumen_status_idx
  on public.kas_pending(status, tujuan)
  where tujuan = 'dokumen';

comment on column public.kas_pending.dokumen_jenis is
  'Jenis dokumen manual yang akan diterbitkan setelah donasi terkonfirmasi.';
comment on column public.kas_pending.dokumen_data is
  'Data dokumen manual tervalidasi; hanya dipakai setelah pembayaran donasi sah.';
