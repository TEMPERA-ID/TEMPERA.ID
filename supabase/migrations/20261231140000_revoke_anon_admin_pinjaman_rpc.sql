-- RPC pencatatan pinjaman hanya dipanggil Panel Admin setelah login.
-- Fungsi tetap memvalidasi public.is_admin(); role anon tidak perlu dapat mengeksekusinya.
REVOKE ALL ON FUNCTION public.admin_buat_pinjaman(text, numeric, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_bayar_pinjaman(uuid, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_buat_pinjaman(text, numeric, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bayar_pinjaman(uuid, numeric, date, text) TO authenticated;
