/* ---------- LAPORAN ---------- */
VIEWS.laporan = async function () {
  $('#view').innerHTML = `
    <h2>Laporan</h2>
    <div class="bar"><select id="rPer">
      <option value="7">7 hari terakhir</option><option value="30" selected>30 hari terakhir</option>
      <option value="bulan">Bulan ini</option><option value="all">Semua waktu</option></select></div>
    <div id="rOut"><div class="empty">Memuat…</div></div>`;
  $('#rPer').addEventListener('change', loadLaporan);
  await loadLaporan();
};
async function loadLaporan() {
  const per = $('#rPer').value;
  let q = sb.from('orders').select('*').in('status', PAID_SET).limit(3000);
  const now = new Date();
  if (per === '7' || per === '30') q = q.gte('paid_at', new Date(now.getTime() - Number(per) * 86400000).toISOString());
  if (per === 'bulan') q = q.gte('paid_at', new Date(now.getFullYear(), now.getMonth(), 1).toISOString());
  const [o, f] = await Promise.all([q, sb.from('v_funnel').select('*')]);
  if (o.error) { $('#rOut').innerHTML = `<div class="empty">Gagal memuat: ${esc(o.error.message)}</div>`; return; }
  const rows = o.data || [];
  const sum = (arr, k) => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const byDrv = {};
  rows.forEach((x) => { const k = earner(x) || '(belum ditentukan)'; (byDrv[k] = byDrv[k] || []).push(x); });
  const drvRows = Object.keys(byDrv).map((k) => `<tr><td>${esc(k === '(belum ditentukan)' ? k : driverName(k))}</td><td class="num">${byDrv[k].length}</td><td class="num">${rp(sum(byDrv[k], 'total'))}</td><td class="num">${rp(sum(byDrv[k], 'driver_earning'))}</td></tr>`).join('');
  const fun = (f.data || []).map((x) => `<tr><td>${esc(x.sumber === 'direct' ? 'Langsung dari web' : driverName(x.sumber))}</td><td class="num">${x.visit}</td><td class="num">${x.scan}</td><td class="num">${x.order_dibuat}</td><td class="num">${x.closing}</td><td class="num">${rp(x.omzet)}</td></tr>`).join('');
  $('#rOut').innerHTML = `
    <div class="stats">
      <div class="stat"><div class="v">${rows.length}</div><div class="l">Pesanan lunas</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'total'))}</div><div class="l">Omzet</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'admin_cut_amount'))}</div><div class="l">Potongan admin</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'driver_earning'))}</div><div class="l">Pendapatan driver</div></div>
    </div>
    <div class="card" style="border:1px solid #a5f3fc;border-radius:12px;box-shadow:0 2px 8px rgba(8,145,178,.06);margin-bottom:14px"><h2>Per pembawa pesanan</h2><div class="tablewrap"><table>
      <thead><tr><th>Pembawa pesanan</th><th class="num">Trip</th><th class="num">Omzet</th><th class="num">Pendapatan</th></tr></thead>
      <tbody>${drvRows || '<tr><td colspan="4" class="empty">Belum ada data.</td></tr>'}</tbody></table></div>
      <div class="help" style="margin-top:8px">Pendapatan dicatat untuk yang membawa pesanan (pemilik link/QR). Bila driver itu melemparkan trip ke orang lain, pendapatan tetap di sini &mdash; pembagian dengan pelaksana adalah urusan mereka sendiri.</div></div>
    <div class="card"><h2>Kunjungan → closing (semua waktu)</h2><div class="tablewrap"><table>
      <thead><tr><th>Sumber</th><th class="num">Visit</th><th class="num">Scan</th><th class="num">Order dibuat</th><th class="num">Closing</th><th class="num">Omzet</th></tr></thead>
      <tbody>${fun || '<tr><td colspan="6" class="empty">Belum ada data.</td></tr>'}</tbody></table></div>
      <div class="help" style="margin-top:8px">Visit = hanya berkunjung. Scan = lewat link/QR driver. Closing = pesanan yang sudah dibayar.</div></div>`;
}

/* ---------- KAS ---------- */
const KAS_JENIS = { setoran_driver: 'Iuran kas', pengeluaran: 'Pengeluaran', lainnya: 'Pemasukan lain', angsuran_pinjaman: 'Angsuran pinjaman' };
let KAS_ROWS = [];
VIEWS.kas = async function () {
  const [kr, ir, br] = await Promise.all([
    sb.from('kas_transaksi').select('*').order('tanggal', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('iuran_khusus').select('id,judul').order('id', { ascending: true }),
    sb.from('iuran_khusus_bayar').select('id,iuran_id,jumlah,tanggal,kas_pending_id').order('tanggal', { ascending: true })
  ]);
  const gagal = kr.error || ir.error || br.error;
  if (gagal) { $('#view').innerHTML = `<div class="empty">Gagal memuat laporan kas: ${esc(gagal.message)}</div>`; return; }

  // Komisi admin bukan uang kas komunitas. Baris historis tetap tersimpan sebagai jejak, tetapi tidak masuk saldo/laporan.
  const transaksi = (kr.data || []).filter((r) => r.jenis !== 'komisi_admin');
  const khusus = ir.data || [];
  const bayarKhusus = br.data || [];
  const judulPerId = new Map(khusus.map((x) => [String(x.id), x.judul || 'Iuran khusus tanpa judul']));
  const judulKhusus = [...new Set(khusus.map((x) => x.judul || 'Iuran khusus tanpa judul'))];
  const idKasPending = new Set(transaksi.filter((x) => x.kas_pending_id).map((x) => String(x.kas_pending_id)));
  // Pembayaran iuran khusus yang sudah dibukukan lewat kas_transaksi tidak dihitung dua kali.
  const bayarKhususUnik = bayarKhusus.filter((r) => !r.kas_pending_id || !idKasPending.has(String(r.kas_pending_id)));
  let saldoBuku = 0;
  KAS_ROWS = transaksi.map((r) => { saldoBuku += Number(r.jumlah) || 0; return { ...r, saldoSaat: saldoBuku }; }).reverse();
  const totalMasuk = transaksi.filter((r) => Number(r.jumlah) > 0).reduce((a, r) => a + Number(r.jumlah), 0)
    + bayarKhususUnik.reduce((a, r) => a + Number(r.jumlah || 0), 0);
  const saldo = saldoBuku + bayarKhususUnik.reduce((a, r) => a + Number(r.jumlah || 0), 0);
  const totalKeluar = transaksi.filter((r) => Number(r.jumlah) < 0).reduce((a, r) => a + Number(r.jumlah), 0);
  const perBulan = new Map();
  const ambil = (tanggal) => {
    const m = String(tanggal || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) return null;
    if (!perBulan.has(m)) perBulan.set(m, { kas: 0, khusus: {}, lain: 0, keluar: 0, rincianLain: {}, rincianKeluar: {} });
    return perBulan.get(m);
  };
  transaksi.forEach((r) => {
    const x = ambil(r.tanggal); if (!x) return;
    const n = Number(r.jumlah) || 0;
    if (n > 0 && r.jenis === 'setoran_driver') x.kas += n;
    else if (n > 0) {
      x.lain += n;
      const ket = (r.keterangan || 'Pemasukan lainnya tanpa keterangan').trim();
      x.rincianLain[ket] = (x.rincianLain[ket] || 0) + n;
    }
    else if (n < 0) {
      const v = Math.abs(n); x.keluar += v;
      const ket = (r.keterangan || 'Pengeluaran tanpa keterangan').trim();
      x.rincianKeluar[ket] = (x.rincianKeluar[ket] || 0) + v;
    }
  });
  bayarKhususUnik.forEach((r) => {
    const x = ambil(r.tanggal); if (!x) return;
    const judul = judulPerId.get(String(r.iuran_id)) || 'Iuran khusus lainnya';
    x.khusus[judul] = (x.khusus[judul] || 0) + (Number(r.jumlah) || 0);
  });
  const bulan = [...perBulan.keys()].sort();
  let saldoBerjalan = 0;
  bulan.forEach((b) => {
    const x = perBulan.get(b);
    const masuk = x.kas + x.lain + Object.values(x.khusus).reduce((a, n) => a + n, 0);
    saldoBerjalan += masuk - x.keluar;
    x.masuk = masuk; x.surplus = masuk - x.keluar; x.saldoAkhir = saldoBerjalan;
  });
  const kasLink = (S.siteUrl && S.kasToken) ? `${S.siteUrl}/kas.html?t=${S.kasToken}` : '';
  let halaman = 0;
  const ukuran = 6;
  const bulanTerpilih = () => {
    const dari = $('#kasDari').value;
    const sampai = $('#kasSampai').value;
    return bulan.filter((b) => (!dari || b >= dari) && (!sampai || b <= sampai));
  };
  const renderRingkasan = () => {
    const bulanFilter = bulanTerpilih();
    const jumlahHalaman = Math.max(1, Math.ceil(bulanFilter.length / ukuran));
    halaman = Math.min(halaman, jumlahHalaman - 1);
    const tampil = bulanFilter.slice(Math.max(0, bulanFilter.length - (halaman + 1) * ukuran), bulanFilter.length - halaman * ukuran).reverse();
    const kolomKhusus = judulKhusus.map((j) => `<th class="num">${esc(j)}</th>`).join('');
    const rows = tampil.map((b) => {
      const x = perBulan.get(b);
      const rincianMasuk = Object.entries(x.rincianLain).sort((a, c) => c[1] - a[1]).map(([k, n]) => `<div class="small">${esc(k)}: ${rp(n)}</div>`).join('') || '—';
      const rincianKeluar = Object.entries(x.rincianKeluar).sort((a, c) => c[1] - a[1]).map(([k, n]) => `<div class="small">${esc(k)}: ${rp(n)}</div>`).join('') || '—';
      return `<tr><td class="kas-bulan-label" style="text-align:center!important;font-size:17px;font-weight:800;padding:13px 8px;background:#ecfeff"><b style="display:inline-block;background:#0e7490;color:#ffffff;border:1px solid #0891b2;border-radius:10px;padding:8px 14px;letter-spacing:.2px;box-shadow:0 2px 5px rgba(8,145,178,.18)">${esc(new Date(b + '-15T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }))}</b></td>
        <td class="num">${rp(x.kas)}</td>${judulKhusus.map((j) => `<td class="num">${rp(x.khusus[j] || 0)}</td>`).join('')}
        <td class="num">${rp(x.lain)}</td><td>${rincianMasuk}</td><td>${rincianKeluar}</td><td class="num">${rp(x.keluar)}</td>
        <td class="num" style="color:${x.surplus < 0 ? 'var(--danger)' : '#166534'};font-weight:700">${rp(x.surplus)}</td><td class="num"><b>${rp(x.saldoAkhir)}</b></td></tr>`;
    }).join('');
    $('#kasRingkasan').innerHTML = `<div class="tablewrap"><table style="min-width:${820 + judulKhusus.length * 125}px">
      <thead><tr><th>Bulan</th><th class="num">Iuran kas</th>${kolomKhusus}<th class="num">Pemasukan lain</th><th>Rincian pemasukan lain</th><th>Rincian pengeluaran</th><th class="num">Total keluar</th><th class="num">Surplus / defisit</th><th class="num">Saldo akhir</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${9 + judulKhusus.length}" class="empty">Belum ada pemasukan atau pengeluaran.</td></tr>`}</tbody></table></div>
      <div class="bar" style="justify-content:space-between;align-items:center;margin-top:10px">
        <span class="small">Menampilkan ${tampil.length ? tampil.length + ' bulan' : '0 bulan'} dari ${bulanFilter.length} bulan terpilih · Halaman ${halaman + 1} dari ${jumlahHalaman}</span>
        <div class="mbtns"><button class="btn ghost sm" type="button" id="kasLebihBaru" ${halaman === 0 ? 'disabled' : ''}>Lebih baru</button>
        <button class="btn ghost sm" type="button" id="kasLebihLama" ${(halaman + 1) * ukuran >= bulanFilter.length ? 'disabled' : ''}>Lebih lama</button></div></div>`;
    $('#kasLebihBaru').addEventListener('click', () => { halaman = Math.max(0, halaman - 1); renderRingkasan(); });
    $('#kasLebihLama').addEventListener('click', () => { halaman++; renderRingkasan(); });
  };

  $('#view').innerHTML = `
    <div class="bar" style="justify-content:space-between;align-items:center"><h2 style="margin:0">Kas</h2><button class="btn" id="btnKasNew" type="button">+ Tambah</button></div>
    <div class="stats">
      <div class="stat"><div class="v">${rp(saldo)}</div><div class="l">Saldo kas saat ini (termasuk iuran khusus)</div></div>
      <div class="stat"><div class="v">${rp(totalMasuk)}</div><div class="l">Total pemasukan tercatat</div></div>
      <div class="stat"><div class="v">${rp(Math.abs(totalKeluar))}</div><div class="l">Total pengeluaran</div></div>
      <div class="stat"><div class="v">${bulan.length}</div><div class="l">Bulan dengan aktivitas</div></div>
    </div>
    <div class="card" style="margin-bottom:14px">
      <h2>Link kas untuk anggota</h2>
      <div class="mbtns" style="justify-content:flex-start">
        ${kasLink ? `<button class="btn ghost sm" type="button" data-copy="${esc(kasLink)}">Salin link</button><a class="btn ghost sm" href="${esc(kasLink)}" target="_blank" rel="noopener" style="text-decoration:none">Buka</a>` : '<span class="small">Alamat situs belum diisi di Pengaturan (site_url)</span>'}
        <button class="btn ghost sm" type="button" id="btnKasRotate">Ganti token</button>
      </div>
      <div class="help" style="margin-top:8px">Satu link sama untuk semua anggota — semua orang melihat pembukuan yang sama. Ganti token akan mematikan link lama.</div>
    </div>
    <div class="card" style="border:1px solid #a5f3fc;border-radius:12px;box-shadow:0 2px 8px rgba(8,145,178,.06)"><h2>Ringkasan kas per bulan</h2>
      <div class="help" style="margin-bottom:10px">Pilih rentang bulan yang ingin dilihat. Kosongkan salah satu atau kedua tanggal untuk rentang terbuka. Saldo akhir mencakup iuran kas bulanan, iuran khusus, pemasukan lain, dan pengeluaran.</div>
      <div class="row2" style="margin-bottom:12px"><label>Dari bulan<input id="kasDari" type="month"></label><label>Sampai bulan<input id="kasSampai" type="month"></label><button class="btn ghost sm" type="button" id="kasResetRentang">Tampilkan semua</button></div>
      <div id="kasRingkasan"><div class="empty">Memuat…</div></div></div>`;
  $('#kasDari').addEventListener('change', () => { halaman = 0; if ($('#kasSampai').value && $('#kasDari').value > $('#kasSampai').value) $('#kasSampai').value = $('#kasDari').value; renderRingkasan(); });
  $('#kasSampai').addEventListener('change', () => { halaman = 0; if ($('#kasDari').value && $('#kasSampai').value < $('#kasDari').value) $('#kasDari').value = $('#kasSampai').value; renderRingkasan(); });
  $('#kasResetRentang').addEventListener('click', () => { $('#kasDari').value = ''; $('#kasSampai').value = ''; halaman = 0; renderRingkasan(); });
  renderRingkasan();
  $('#btnKasNew').addEventListener('click', openKasForm);
  $('#btnKasRotate').addEventListener('click', async () => {
    if (!confirm('Ganti token link kas? Link lama akan langsung berhenti berfungsi, jadi anggota perlu link barunya.')) return;
    const r = await sb.rpc('rotate_kas_token');
    if (r.error) { toast(r.error.message, true); return; }
    S.kasToken = r.data;
    toast('Token diganti. Bagikan link kas yang baru ke anggota.');
    nav('kas');
  });
};

function openKasForm() {
  const drOpts = S.drivers.map((d) => `<option value="${esc(d.slug)}">${esc(d.name)}</option>`).join('');
  const today = new Date().toISOString().slice(0, 10);
  openModal(`
    <h2>Tambah transaksi kas</h2>
    <div class="fgrid">
      <div><label>Jenis<select id="kJenis">
        <option value="setoran_driver">Setoran driver (masuk)</option>
        <option value="pengeluaran">Pengeluaran (keluar)</option>
        <option value="lainnya">Lainnya (masuk)</option>
      </select></label></div>
      <div><label>Tanggal<input id="kTanggal" type="date" value="${today}"></label></div>
      <div id="kDriverWrap"><label>Driver<select id="kDriver">${drOpts}</select></label></div>
      <div><label>Jumlah (Rp)<input id="kJumlah" type="number" step="any" placeholder="mis. 50000"></label></div>
      <div class="full"><label>Keterangan<input id="kKet" type="text" placeholder="mis. Setoran kas bulan Oktober"></label></div>
    </div>
    <div class="mbtns">
      <button class="btn ghost" id="kCancel" type="button">Batal</button>
      <button class="btn" id="kSave" type="button">Simpan</button>
    </div>`);
  const jenisSel = $('#kJenis');
  const toggleDriver = () => { $('#kDriverWrap').style.display = jenisSel.value === 'setoran_driver' ? '' : 'none'; };
  jenisSel.addEventListener('change', toggleDriver); toggleDriver();
  $('#kCancel').addEventListener('click', closeModal);
  $('#kSave').addEventListener('click', async () => {
    const jenis = jenisSel.value;
    const tanggal = $('#kTanggal').value || today;
    let jumlah = Number($('#kJumlah').value);
    const keterangan = $('#kKet').value.trim();
    const driver_slug = jenis === 'setoran_driver' ? ($('#kDriver').value || null) : null;
    if (!jumlah || jumlah <= 0) { toast('Jumlah harus lebih dari 0', true); return; }
    if (jenis === 'setoran_driver' && !driver_slug) { toast('Pilih drivernya', true); return; }
    if (jenis === 'pengeluaran') jumlah = -Math.abs(jumlah);
    const r = await sb.from('kas_transaksi').insert({ jenis, tanggal, jumlah, keterangan: keterangan || null, driver_slug }).select('id').single();
    if (r.error) { toast(r.error.message, true); return; }
    closeModal(); nav('kas');
    const notif = await sb.functions.invoke('kas-transaksi-notif', { body: { transaction_id: r.data.id } });
    if (notif.error || notif.data?.ok !== true) {
      toast('Transaksi tersimpan, tetapi notifikasi grup gagal dikirim. Coba kirim ulang dari admin.', true);
      console.error('notifikasi kas gagal', notif.error || notif.data);
      return;
    }
    toast('Transaksi tersimpan dan notifikasi grup terkirim');
  });
}


/* ---------- PENYEMPURNAAN KAS: FILTER PERIODE & EKSPOR ---------- */
const KAS_JENIS_LAPORAN = { setoran_driver: 'Setoran driver', komisi_admin: 'Komisi admin (otomatis)', pengeluaran: 'Pengeluaran manual', lainnya: 'Pemasukan manual' };
let KAS_DATA_LAPORAN = [];
const kasRpL = (n) => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const kasTodayL = () => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const v = Object.fromEntries(p.map(x => [x.type, x.value]));
  return v.year + '-' + v.month + '-' + v.day;
};
async function kasAmbilSemuaTransaksiL() {
  const ukuran = 1000;
  const semua = [];
  for (let dari = 0; ; dari += ukuran) {
    const q = await sb.from('kas_transaksi').select('*')
      .order('tanggal', { ascending: true }).order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(dari, dari + ukuran - 1);
    if (q.error) throw new Error(q.error.message);
    const halaman = q.data || [];
    semua.push(...halaman);
    if (halaman.length < ukuran) break;
  }
  return semua;
}
function kasPeriodeValidL(tampilkanPesan = true) {
  const mulai = $('#kasMulaiL').value, akhir = $('#kasAkhirL').value;
  const valid = !mulai || !akhir || mulai <= akhir;
  $('#kasMulaiL').setCustomValidity(valid ? '' : 'Tanggal awal tidak boleh melewati tanggal akhir.');
  $('#kasAkhirL').setCustomValidity(valid ? '' : 'Tanggal akhir harus sama atau setelah tanggal awal.');
  if (!valid && tampilkanPesan) toast('Periksa periode: tanggal awal tidak boleh melewati tanggal akhir.', true);
  return valid;
}
function kasHitungPeriodeL() {
  const mulai = $('#kasMulaiL').value, akhir = $('#kasAkhirL').value;
  const urut = [...KAS_DATA_LAPORAN].sort((a,b) => String(a.tanggal).localeCompare(String(b.tanggal)) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const awal = mulai ? urut.filter(r => String(r.tanggal).slice(0,10) < mulai).reduce((s,r) => s + Number(r.jumlah || 0), 0) : 0;
  const pilih = urut.filter(r => (!mulai || String(r.tanggal).slice(0,10) >= mulai) && (!akhir || String(r.tanggal).slice(0,10) <= akhir));
  const masuk = pilih.filter(r => Number(r.jumlah)>0).reduce((s,r)=>s+Number(r.jumlah),0);
  const keluar = Math.abs(pilih.filter(r=>Number(r.jumlah)<0).reduce((s,r)=>s+Number(r.jumlah),0));
  let saldo = awal;
  const baris = pilih.map(r => { saldo += Number(r.jumlah || 0); return {...r,saldoLaporan:saldo}; }).reverse();
  return {mulai,akhir,awal,masuk,keluar,akhirSaldo:saldo,baris,jumlah:pilih.length};
}
const _kasLaporanLama = VIEWS.kas;
VIEWS.kas = async function () {
  $('#view').innerHTML = '<div class="empty">Memuat kas…</div>';
  try {
    KAS_DATA_LAPORAN = await kasAmbilSemuaTransaksiL();
  } catch (e) {
    $('#view').innerHTML = '<div class="empty">Gagal memuat transaksi kas: ' + esc(e.message) + '</div>';
    return;
  }
  const awalBulan = kasTodayL().slice(0,8)+'01';
  const link = (S.siteUrl && S.kasToken) ? S.siteUrl+'/kas.html?t='+S.kasToken : '';
  $('#view').innerHTML =
    '<div class="bar" style="justify-content:space-between;align-items:center"><h2 style="margin:0">Kas</h2><button class="btn" id="btnKasNewL" type="button">+ Tambah transaksi</button></div>'+
    '<div class="card" style="margin:12px 0"><h2 style="margin-top:0">Periode laporan</h2><div class="fgrid">'+
    '<div><label>Dari tanggal<input id="kasMulaiL" type="date" value="'+awalBulan+'"></label></div>'+
    '<div><label>Sampai tanggal<input id="kasAkhirL" type="date" value="'+kasTodayL()+'"></label></div></div>'+
    '<div class="mbtns" style="justify-content:flex-start;margin-top:10px"><button class="btn ghost sm" id="kasPdfL" type="button">Ekspor PDF</button><button class="btn ghost sm" id="kasXlsL" type="button">Ekspor Excel</button></div></div>'+
    '<div id="kasRingkasL"></div><div class="card"><div class="tablewrap"><table><thead><tr><th>Tanggal</th><th>Jenis</th><th>Keterangan</th><th class="num">Jumlah</th><th class="num">Saldo berjalan</th></tr></thead><tbody id="kasIsiL"></tbody></table></div></div>'+
    '<div class="card" style="margin-top:14px"><h2>Link kas untuk anggota</h2><div class="mbtns" style="justify-content:flex-start">'+
    (link ? '<button class="btn ghost sm" type="button" data-copy="'+esc(link)+'">Salin link</button><a class="btn ghost sm" href="'+esc(link)+'" target="_blank" rel="noopener" style="text-decoration:none">Buka</a>' : '<span class="small">Alamat situs belum diisi di Pengaturan (site_url)</span>')+
    '<button class="btn ghost sm" id="btnKasRotateL" type="button">Ganti token</button></div><div class="help" style="margin-top:8px">Satu link sama untuk semua anggota. Ganti token akan mematikan link lama.</div></div>';
  const render = () => {
    if (!kasPeriodeValidL(false)) {
      $('#kasRingkasL').innerHTML = '<div class="empty">Tanggal awal tidak boleh melewati tanggal akhir.</div>';
      $('#kasIsiL').innerHTML = '<tr><td colspan="5" class="empty">Perbaiki periode laporan.</td></tr>';
      return;
    }
    const d=kasHitungPeriodeL();
    $('#kasRingkasL').innerHTML='<div class="stats">'+
      '<div class="stat"><div class="v">'+kasRpL(d.awal)+'</div><div class="l">Saldo awal periode</div></div>'+
      '<div class="stat"><div class="v">'+kasRpL(d.masuk)+'</div><div class="l">Total pemasukan</div></div>'+
      '<div class="stat"><div class="v">'+kasRpL(d.keluar)+'</div><div class="l">Total pengeluaran</div></div>'+
      '<div class="stat"><div class="v">'+kasRpL(d.akhirSaldo)+'</div><div class="l">Saldo akhir periode</div></div></div>'+
      '<div class="help" style="margin:0 0 12px">Jumlah transaksi: '+d.jumlah+' · Saldo akhir = saldo awal + pemasukan − pengeluaran.</div>';
    $('#kasIsiL').innerHTML=d.baris.map(r=>'<tr><td class="small">'+esc(tglPendek(r.tanggal))+'</td><td>'+esc(KAS_JENIS_LAPORAN[r.jenis]||r.jenis)+
      (r.driver_slug?'<div class="small">'+esc(driverName(r.driver_slug))+'</div>':'')+'</td><td>'+esc(r.keterangan||'-')+'</td>'+
      '<td class="num" style="color:'+(r.jumlah<0?'var(--danger)':'#166534')+'">'+(r.jumlah<0?'− ':'+ ')+kasRpL(Math.abs(r.jumlah))+'</td>'+
      '<td class="num">'+kasRpL(r.saldoLaporan)+'</td></tr>').join('') || '<tr><td colspan="5" class="empty">Tidak ada transaksi pada periode ini.</td></tr>';
  };
  $('#kasMulaiL').addEventListener('change',render); $('#kasAkhirL').addEventListener('change',render);
  $('#btnKasNewL').addEventListener('click',openKasFormL);
  $('#kasPdfL').addEventListener('click',eksporKasPdfL); $('#kasXlsL').addEventListener('click',eksporKasExcelL);
  $('#btnKasRotateL').addEventListener('click',async()=>{ if(!confirm('Ganti token link kas? Link lama akan berhenti berfungsi.'))return; const r=await sb.rpc('rotate_kas_token'); if(r.error){toast(r.error.message,true);return;} S.kasToken=r.data; toast('Token diganti. Bagikan link baru ke anggota.'); nav('kas'); });
  render();
};
function kasBarisEksporL(d){ return d.baris.slice().reverse().map(r=>[String(r.tanggal).slice(0,10),KAS_JENIS_LAPORAN[r.jenis]||r.jenis,r.keterangan||'',Number(r.jumlah)>0?Number(r.jumlah):0,Number(r.jumlah)<0?Math.abs(Number(r.jumlah)):0,Number(r.saldoLaporan)]); }
function eksporKasExcelL(){
  if (!kasPeriodeValidL()) return;
  if(typeof XLSX==='undefined'){toast('Modul Excel belum termuat. Muat ulang halaman.',true);return;}
  const d=kasHitungPeriodeL(), data=[['LAPORAN KAS TEMPERA'],['Periode',d.mulai||'Awal','s.d.',d.akhir||'Hari ini'],['Saldo awal',d.awal],['Total pemasukan',d.masuk],['Total pengeluaran',d.keluar],['Saldo akhir',d.akhirSaldo],[],['Tanggal','Jenis','Keterangan','Pemasukan','Pengeluaran','Saldo berjalan'],...kasBarisEksporL(d)];
  const wb=XLSX.utils.book_new(), ws=XLSX.utils.aoa_to_sheet(data);
  ws['!cols']=[{wch:14},{wch:28},{wch:42},{wch:18},{wch:18},{wch:20}];
  XLSX.utils.book_append_sheet(wb,ws,'Laporan Kas');
  XLSX.writeFile(wb,'laporan-kas-tempera-'+(d.mulai||'awal')+'-'+(d.akhir||'akhir')+'.xlsx');
}
function eksporKasPdfL(){
  if (!kasPeriodeValidL()) return;
  const d=kasHitungPeriodeL(), w=window.open('','_blank');
  if(!w){toast('Izinkan pop-up untuk membuat PDF',true);return;}
  const rows=kasBarisEksporL(d).map(r=>'<tr><td>'+esc(r[0])+'</td><td>'+esc(r[1])+'</td><td>'+esc(r[2])+'</td><td class="n">'+kasRpL(r[3])+'</td><td class="n">'+kasRpL(r[4])+'</td><td class="n">'+kasRpL(r[5])+'</td></tr>').join('');
  w.document.write('<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan Kas TEMPERA</title><style>body{font:12px Arial;color:#172033;margin:24px}h1{font-size:20px}.sub{color:#64748b}table{width:100%;border-collapse:collapse;font-size:10px;margin-top:16px}th,td{border:1px solid #cbd5e1;padding:6px;text-align:left}th{background:#e0f2fe}.n{text-align:right}.sum{display:flex;gap:10px;margin:16px 0}.sum div{border:1px solid #cbd5e1;padding:10px;flex:1}.sum b{display:block;margin-top:5px}@page{size:A4 landscape;margin:12mm}@media print{body{margin:0}}</style></head><body><h1>TEMPERA — Laporan Kas</h1><div class="sub">Periode '+esc(d.mulai||'awal')+' s.d. '+esc(d.akhir||'hari ini')+' · Dicetak '+esc(new Date().toLocaleString('id-ID',{timeZone:'Asia/Jakarta'}))+' WIB</div><div class="sum"><div>Saldo awal<b>'+kasRpL(d.awal)+'</b></div><div>Pemasukan<b>'+kasRpL(d.masuk)+'</b></div><div>Pengeluaran<b>'+kasRpL(d.keluar)+'</b></div><div>Saldo akhir<b>'+kasRpL(d.akhirSaldo)+'</b></div></div><table><thead><tr><th>Tanggal</th><th>Jenis</th><th>Keterangan</th><th>Pemasukan</th><th>Pengeluaran</th><th>Saldo berjalan</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6">Tidak ada transaksi pada periode ini.</td></tr>')+'</tbody></table><script>window.onload=function(){window.print()}</script></body></html>');
  w.document.close();
}
function openKasFormL(){
  const dr=S.drivers.map(d=>'<option value="'+esc(d.slug)+'">'+esc(d.name)+'</option>').join(''), today=kasTodayL();
  openModal('<h2>Tambah transaksi kas</h2><div class="fgrid">'+
    '<div><label>Jenis transaksi<select id="kJenisL"><option value="lainnya">Pemasukan manual</option><option value="pengeluaran">Pengeluaran manual</option><option value="setoran_driver">Setoran driver</option></select></label></div>'+
    '<div><label>Tanggal<input id="kTanggalL" type="date" value="'+today+'"></label></div>'+
    '<div id="kDriverWrapL"><label>Driver<select id="kDriverL">'+dr+'</select></label></div>'+
    '<div id="kKategoriWrapL"><label>Kategori<select id="kKategoriL"></select></label></div>'+
    '<div><label>Jumlah (Rp)<input id="kJumlahL" type="number" min="1" step="1" placeholder="mis. 50000"></label></div>'+
    '<div class="full"><label>Keterangan<input id="kKetL" type="text" maxlength="240" placeholder="Keterangan transaksi"></label></div></div>'+
    '<div class="mbtns"><button class="btn ghost" id="kBatalL" type="button">Batal</button><button class="btn" id="kSimpanL" type="button">Simpan</button></div>');
  const jenis=$('#kJenisL'), kategori=$('#kKategoriL');
  const toggle=()=>{
    const setoran = jenis.value === 'setoran_driver';
    $('#kDriverWrapL').style.display = setoran ? '' : 'none';
    $('#kKategoriWrapL').style.display = setoran ? 'none' : '';
    const daftar = jenis.value === 'pengeluaran'
      ? ['Operasional','BBM','Tol dan parkir','Perawatan kendaraan','Pembayaran driver','Lain-lain']
      : ['Pendapatan lain','Pengembalian dana','Lain-lain'];
    kategori.innerHTML = '<option value="">Pilih kategori</option>' + daftar.map(x => '<option value="'+esc(x)+'">'+esc(x)+'</option>').join('');
  };
  jenis.addEventListener('change',toggle); toggle(); $('#kBatalL').addEventListener('click',closeModal);
  $('#kSimpanL').addEventListener('click',async()=>{
    let jumlah=Number($('#kJumlahL').value); const tipe=jenis.value, driver=tipe==='setoran_driver'?($('#kDriverL').value||null):null, kategori=tipe==='setoran_driver'?'':$('#kKategoriL').value;
    if(!Number.isFinite(jumlah)||jumlah<=0){toast('Jumlah harus lebih dari 0',true);return;}
    if(tipe==='setoran_driver'&&!driver){toast('Pilih drivernya',true);return;}
    if(!$('#kTanggalL').value){toast('Isi tanggal transaksi',true);return;}
    if(tipe!=='setoran_driver'&&!kategori){toast('Pilih kategori transaksi',true);return;}
    const ket=[kategori,$('#kKetL').value.trim()].filter(Boolean).join(' — ')||null;
    if(tipe==='pengeluaran')jumlah=-Math.abs(jumlah);
    const r=await sb.from('kas_transaksi').insert({jenis:tipe,tanggal:$('#kTanggalL').value||today,jumlah,keterangan:ket,driver_slug:driver});
    if(r.error){toast(r.error.message,true);return;} toast('Transaksi kas tersimpan'); closeModal(); nav('kas');
  });
}
