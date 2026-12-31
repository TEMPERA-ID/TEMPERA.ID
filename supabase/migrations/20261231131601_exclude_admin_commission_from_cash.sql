-- Komisi admin bukan bagian dari kas komunitas TEMPERA.
-- Hentikan pencatatan otomatis baru; baris historis dipertahankan sebagai jejak audit
-- dan dikecualikan oleh seluruh pembaca saldo/laporan.
DROP TRIGGER IF EXISTS kas_komisi ON public.orders;
DROP FUNCTION IF EXISTS public.trg_kas_komisi();