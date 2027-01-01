-- Lindungi log notifikasi kas dari akses langsung melalui Data API.
-- Tabel ini hanya digunakan oleh backend dengan service_role.
ALTER TABLE public.kas_transaksi_notif_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kas_transaksi_notif_log FROM anon, authenticated;
