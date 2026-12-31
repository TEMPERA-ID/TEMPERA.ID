# Kebijakan Pembukuan Kas TEMPERA

## Status kebijakan
Berlaku untuk Panel Admin, halaman Mitra, dan Agen Pusat/WhatsApp. Dokumen ini adalah acuan audit untuk klasifikasi transaksi kas.

## Komisi admin
- Transaksi dengan `kas_transaksi.jenis = 'komisi_admin'` dan nilai positif adalah **pemasukan kas komunitas**.
- Komisi admin wajib masuk ke saldo akhir, total pemasukan, rekap bulanan, rincian transaksi, dan saldo yang ditampilkan kepada admin/mitra.
- Komisi dihitung hanya dari baris yang benar-benar sudah dibukukan pada `kas_transaksi`.
- Jangan menambahkan ulang `orders.admin_cut_amount` atau menghitung persentase komisi dari tabel pesanan ke saldo kas. Kolom pesanan adalah informasi transaksi bisnis; ledger `kas_transaksi` adalah sumber pembukuan. Aturan ini mencegah penghitungan ganda.
- Baris komisi historis tidak dihapus. Baris tersebut tetap menjadi jejak audit dan ikut saldo sesuai nilai serta tanggal pembukuannya.

## Kategori kas lainnya
- `setoran_driver`: pemasukan iuran kas bulanan.
- Pembayaran pada `iuran_khusus_bayar`: pemasukan iuran khusus, kecuali pembayaran tersebut sudah tercermin dalam `kas_transaksi` dengan `kas_pending_id` yang sama. Gunakan deduplikasi agar tidak dihitung dua kali.
- Transaksi positif lain: pemasukan lainnya.
- Transaksi negatif: pengeluaran.
- Pemindahan saldo kas lama: pemasukan.
- Pencairan pinjaman anggota: pengeluaran.
- Pembayaran/pelunasan cicilan pinjaman anggota: pemasukan. Piutang tetap dipantau terpisah untuk menghitung sisa pinjaman.

## Rumus saldo
`Saldo akhir = iuran kas bulanan + iuran khusus unik + pemasukan lainnya + komisi admin - pengeluaran`.

## Konsistensi dan audit
1. Panel Admin, Mitra, dan Agen Pusat harus membaca ledger dan menerapkan klasifikasi yang sama.
2. Setiap selisih saldo harus ditelusuri ke transaksi ledger, tanggal, nilai, dan kunci deduplikasi; jangan langsung mengecualikan kategori transaksi untuk membuat angka terlihat cocok.
3. Komisi admin harus ditampilkan sebagai kategori tersendiri pada rekap total agar auditor dapat menelusuri sumber selisih.
4. Pengujian rekonsiliasi harus memastikan contoh: pemasukan Rp2.540.000 + komisi admin Rp7.000 - pengeluaran Rp2.195.000 = saldo Rp352.000.
5. Jika belum ada baris `komisi_admin` yang dibukukan, nilainya nol. Jangan membuat pemasukan sintetis dari data pesanan.

