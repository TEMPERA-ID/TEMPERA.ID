// Edge Function: kas-pengingat (173_kas-pengingat.ts) — PENGINGAT KAS lewat WhatsApp ke driver yang belum lunas.
// Verify JWT: MATI (diperiksa sendiri di bawah).
// Pemanggil:
//  - Jadwal harian (GitHub Actions "Pengingat Kas", 09.00 WIB) dengan header x-cek-key = secret MIDTRANS_CEK_KEY,
//    body {mode:'jadwal'}: hanya MENGIRIM pada tanggal 1, 8, 15, 22, 29 (WIB); hari lain langsung selesai.
//  - Panel admin (tombol "Kirim pengingat sekarang") dengan token login admin, body {mode:'manual'}.
//  - Uji: {mode:'uji', slug:'tmp-011', paksa:true} (admin / x-cek-key) -> hanya ke driver itu; {dry:true} = tidak mengirim apa pun.
// Aturan:
//  - Hanya driver aktif, tidak bebas iuran, dengan sisa kas (s.d. bulan ini) > 0.
//  - Maksimal 1 pesan per driver per hari per jenis (tabel kas_pengingat_log, unik) -> tidak dobel walau dipanggil ulang.
//  - Nada: tgl 1 ramah, 8 & 15 pengingat, 22 & 29 tegas. Manual memakai nada pengingat.
//  - Jeda 4 detik antarpesan (menjaga nomor WA dari blokir). Ringkasan ke Telegram admin.

const out = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cek-key' },
});
const SB = () => Deno.env.get('SUPABASE_URL') ?? '';
const SK = () => Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

async function db(path, init = {}) {
  const r = await fetch(`${SB()}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SK(), Authorization: `Bearer ${SK()}`, 'Content-Type': 'application/json', Prefer: init.prefer || 'return=representation', ...(init.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  const t = await r.text();
  const body = t ? JSON.parse(t) : null;
  if (!r.ok) { const e = new Error(`DB ${r.status} ${path.split('?')[0]}: ${t.slice(0, 200)}`); e.status = r.status; e.body = body; throw e; }
  return body;
}

const rp = (v) => 'Rp' + Number(v || 0).toLocaleString('id-ID');
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const namaBulan = (ym) => { const m = /^(\d{4})-(\d{2})/.exec(String(ym || '')); return m ? `${BULAN[+m[2] - 1]} ${m[1]}` : String(ym || ''); };
function normalizeWA(n) {
  let x = String(n || '').replace(/[^0-9]/g, '');
  if (x.startsWith('0')) x = '62' + x.slice(1);
  else if (x.startsWith('8')) x = '62' + x;
  return x;
}
async function sendWA(target, message) {
  if (!target) return { ok: false, reason: 'nomor kosong' };
  try {
    const fd = new FormData(); fd.append('target', target); fd.append('message', message); fd.append('countryCode', '62');
    const r = await fetch('https://api.fonnte.com/send', { method: 'POST', headers: { Authorization: Deno.env.get('FONNTE_TOKEN') ?? '' }, body: fd, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, reason: `Fonnte HTTP ${r.status}` };
    if (j && j.status === false) return { ok: false, reason: String(j.reason || j.detail || 'ditolak Fonnte') };
    return { ok: true, reason: null };
  } catch (_e) { return { ok: false, reason: 'Tidak bisa menghubungi Fonnte' }; }
}
async function tg(text) {
  const token = (Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '').trim(), chat = (Deno.env.get('TELEGRAM_CHAT_ID') ?? '').trim();
  if (!token || !chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) });
  } catch (_e) { /* */ }
}

// Admin = token login panel yang lolos rpc is_admin().
async function adminDariToken(req) {
  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return false;
  try {
    const r = await fetch(`${SB()}/rest/v1/rpc/is_admin`, { method: 'POST', headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? SK(), Authorization: auth, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) });
    return r.ok && (await r.json()) === true;
  } catch (_e) { return false; }
}

function teks(nada, nama, bulanIni, daftar, totalKas, totalPinjaman, link) {
  const rinci = daftar.map((x) => `• ${namaBulan(x.bulan)}: ${rp(x.sisa)}`).join('\n');
  const satuBulanIni = daftar.length === 1 && daftar[0].bulan === bulanIni;
  const kepala = {
    ramah: `🗓️ Halo ${nama}, berikut informasi kewajiban pembayaran TEMPERA bulan *${namaBulan(bulanIni)}*.`,
    ingat: `🔔 Halo ${nama}, pengingat pembayaran kewajiban TEMPERA.`,
    tegas: `⚠️ Halo ${nama}, masih ada kewajiban pembayaran TEMPERA yang perlu diselesaikan.`,
  }[nada];
  const bagianKas = totalKas > 0 ? `*Iuran kas belum lunas*\n${satuBulanIni ? `Jumlah: *${rp(totalKas)}*` : `${rinci}\n*Total tunggakan iuran: ${rp(totalKas)}*`}` : `*Iuran kas: Lunas* ✅`;
  const bagianPinjaman = totalPinjaman > 0 ? `*Sisa pinjaman kas: ${rp(totalPinjaman)}*\nSilakan membayar cicilan sesuai kemampuan melalui halaman pembayaran.` : '';
  return [kepala, '', bagianKas, bagianPinjaman, '', `Bayar melalui QRIS/Midtrans di link pribadi anggota berikut (token tetap sama, jangan dibagikan):\n${link}`, '', 'Jika sudah melakukan pembayaran, abaikan pengingat ini. Terima kasih 🙏', '_TEMPERA.ID_'].filter(Boolean).join('\n\n');
}

function teksRingkasanKas({ bulanIni, lunas, menunggak, bebas, belumDitagih, saldo }) {
  const baris = (items) => items.length ? items.map((x) => `• ${x}`).join('\n') : '• —';
  return [
    `📊 *REKAP KAS TEMPERA — ${namaBulan(bulanIni)}*`,
    '',
    `✅ *Sudah lunas (${lunas.length})*`,
    baris(lunas),
    '',
    `⏳ *Belum lunas (${menunggak.length})*`,
    baris(menunggak),
    '',
    `🕊️ *Bebas iuran (${bebas.length})*`,
    baris(bebas),
    '',
    `🗓️ *Belum masuk periode iuran (${belumDitagih.length})*`,
    baris(belumDitagih),
    '',
    `💰 *Saldo kas saat ini: ${rp(saldo)}*`,
    '',
    '_Tempera · Teman Perjalanan_',
  ].join('\n');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return out({ ok: true });
  const b = await req.json().catch(() => ({}));
  const kunci = (Deno.env.get('MIDTRANS_CEK_KEY') ?? '').trim();
  const lewatKunci = !!kunci && req.headers.get('x-cek-key') === kunci;
  const admin = lewatKunci ? false : await adminDariToken(req);
  if (!lewatKunci && !admin) return out({ ok: false, error: 'tidak diizinkan' }, 403);

  const mode = ['jadwal', 'manual', 'uji'].includes(b.mode) ? b.mode : 'jadwal';
  if (mode === 'jadwal' && !lewatKunci) return out({ ok: false, error: 'mode jadwal hanya untuk penjadwal' }, 403);
  const dry = b.dry === true;

  const sekarang = new Date(Date.now() + 7 * 3600000);           // jam WIB
  const tanggal = sekarang.toISOString().slice(0, 10);
  const hari = sekarang.getUTCDate();
  const bulanIni = tanggal.slice(0, 7);
  if (mode === 'jadwal' && ![1, 8, 15, 22, 29].includes(hari)) return out({ ok: true, dikirim: 0, catatan: `tanggal ${hari} bukan jadwal` });
  const nada = mode === 'jadwal' ? (hari === 1 ? 'ramah' : hari >= 22 ? 'tegas' : 'ingat') : 'ingat';

  try {
    // Rekap iuran, saldo kas, dan semua nomor driver aktif.
    const slugUji = mode === 'uji' ? String(b.slug || '').toLowerCase() : null;
    if (mode === 'uji' && !/^[a-z0-9_-]{1,40}$/.test(slugUji)) return out({ ok: false, error: 'slug uji tidak valid' }, 400);

    const [rows, drivers, transaksiKas, bayarKhusus, pinjaman, cicilan] = await Promise.all([
      db('rpc/rekap_iuran', { method: 'POST', body: JSON.stringify({ p_slug: null }) }),
      db('drivers?select=slug,name,phone,bebas_iuran,is_active&order=name.asc'),
      db('kas_transaksi?select=jumlah,kas_pending_id&jenis=neq.komisi_admin&limit=10000'),
      db('iuran_khusus_bayar?select=jumlah,kas_pending_id&limit=10000'),
      db('kas_pinjaman?select=id,driver_slug,jumlah'),
      db('kas_pinjaman_cicilan?select=pinjaman_id,jumlah'),
    ]);
    const per = {};
    for (const r of (rows || [])) {
      const bl = String(r.bulan).slice(0, 7);
      if (bl > bulanIni) continue;
      const sisa = Math.max(0, Number(r.tagihan) - Number(r.terbayar));
      const p = per[r.driver_slug] || (per[r.driver_slug] = { slug: r.driver_slug, nama: r.nama, total: 0, daftar: [] });
      if (sisa > 0) { p.total += sisa; p.daftar.push({ bulan: bl, sisa }); }
    }

    const pinjamanPer = {};
    for (const x of (pinjaman || [])) {
      const p = pinjamanPer[x.driver_slug] || (pinjamanPer[x.driver_slug] = { total: 0, dibayar: 0 });
      p.total += Number(x.jumlah || 0);
    }
    const pinjamanById = new Map((pinjaman || []).map((x) => [x.id, x.driver_slug]));
    const dibayarPerPinjaman = {};
    for (const x of (cicilan || [])) {
      const slug = pinjamanById.get(x.pinjaman_id);
      if (slug && pinjamanPer[slug]) pinjamanPer[slug].dibayar += Number(x.jumlah || 0);
      dibayarPerPinjaman[x.pinjaman_id] = (dibayarPerPinjaman[x.pinjaman_id] || 0) + Number(x.jumlah || 0);
    }
    const pinjamanRinci = {};
    for (const x of (pinjaman || [])) {
      const sisa = Math.max(0, Number(x.jumlah || 0) - Number(dibayarPerPinjaman[x.id] || 0));
      if (sisa > 0) (pinjamanRinci[x.driver_slug] ||= []).push({ id: x.id, sisa });
    }
    for (const p of Object.values(pinjamanPer)) p.sisa = Math.max(0, p.total - p.dibayar);
    const idKasPending = new Set((transaksiKas || []).filter((x) => x.kas_pending_id).map((x) => String(x.kas_pending_id)));
    const bayarKhususUnik = (bayarKhusus || []).filter((x) => !x.kas_pending_id || !idKasPending.has(String(x.kas_pending_id)));
    const saldoKas = (transaksiKas || []).reduce((s, x) => s + Number(x.jumlah || 0), 0)
      + bayarKhususUnik.reduce((s, x) => s + Number(x.jumlah || 0), 0);
    const lunas = [], menunggak = [], bebas = [], belumDitagih = [];
    for (const d of (drivers || [])) {
      if (d.is_active === false) continue;
      const nama = String(d.name || d.slug || 'Driver').trim();
      if (d.bebas_iuran === true) { bebas.push(nama); continue; }
      const p = per[d.slug];
      if (!p) { belumDitagih.push(nama); continue; }
      if (p.total > 0) {
        const rincian = p.daftar.map((x) => `   • ${namaBulan(x.bulan)}: ${rp(x.sisa)}`).join('\n');
        menunggak.push(`❌ ${nama}\n${rincian}\n   *Total tunggakan: ${rp(p.total)}*`);
      } else lunas.push(`✅ ${nama}`);
    }
    const ringkasanKas = teksRingkasanKas({ bulanIni, lunas, menunggak, bebas, belumDitagih, saldo: saldoKas });

    let target = (drivers || []).filter((d) => (mode !== 'uji' || d.slug === slugUji) && (d.is_active !== false || Number(pinjamanPer[d.slug]?.sisa || 0) > 0));
    if (mode === 'uji' && !target.length) return out({ ok: false, error: 'anggota tidak ditemukan atau tidak aktif' }, 404);
    if (!target.length) return out({ ok: true, dikirim: 0, catatan: 'tidak ada driver aktif' });

    const slugs = target.map((d) => d.slug);
    const daftarIn = slugs.map((s) => `"${s}"`).join(',');
    const portal = await db(`driver_portal?select=driver_slug,token&driver_slug=in.(${daftarIn})`) || [];
    const site = String(((await db('app_settings?select=value&key=eq.site_url&limit=1')) || [])[0]?.value || 'https://tempera.id').replace(new RegExp('/+$'), '');

    const hasil = [];
    for (const d of target) {
      const p = per[d.slug] || { slug: d.slug, nama: d.name, total: 0, daftar: [] };
      const sisaPinjaman = Number(pinjamanPer[d.slug]?.sisa || 0);
      const punyaTunggakan = p.total > 0 || sisaPinjaman > 0;
      if (!punyaTunggakan && mode !== 'uji') continue;
      if (!punyaTunggakan && mode === 'uji' && b.paksa !== true) { hasil.push({ slug:d.slug, nama:d.name, total_kas:p.total, sisa_pinjaman:0, akan_dikirim:false, catatan:'tidak ada tunggakan' }); continue; }
      const wa = normalizeWA(d.phone);
      if (!wa) { hasil.push({ slug: d.slug, nama: d.name, total: p.total, ok: false, alasan: 'nomor WA kosong' }); continue; }

      let pesanPribadi = '';
      let catatan = null;
      if (punyaTunggakan) {
        const tok = (portal.find((x) => x.driver_slug === d.slug) || {}).token;
        if (tok) {
          const lengkap = String(d.name || p.nama || '').trim();
          const depan = lengkap.split(/\\s+/)[0] || '';
          const nama = (depan.length <= 2 || depan.endsWith('.')) ? (lengkap || 'Mitra') : depan;
          const linkKas = `${site}/kas-bayar.html?t=${tok}&bayar=tunggakan`;
          const daftarPinjaman = (pinjamanRinci[d.slug] || []).map((x) => `• Cicilan ${rp(x.sisa)}: ${site}/kas-bayar.html?t=${tok}&pinjaman=${x.id}`);
          const linkUtama = p.total > 0 ? linkKas : (daftarPinjaman[0] ? daftarPinjaman[0].split(': ').slice(1).join(': ') : linkKas);
          pesanPribadi = teks(nada, nama, bulanIni, p.daftar, p.total, sisaPinjaman, linkUtama);
          if (p.total > 0 && daftarPinjaman.length) pesanPribadi += `\n\n*Link cicilan pinjaman:*
${daftarPinjaman.join('\n')}`;
          else if (p.total <= 0 && daftarPinjaman.length > 1) pesanPribadi += `\n\n*Link cicilan pinjaman lainnya:*
${daftarPinjaman.slice(1).join('\n')}`;
        } else {
          catatan = 'link pembayaran pribadi tidak tersedia; ringkasan kas tetap dikirim';
        }
      }
      const pesan = pesanPribadi ? `${pesanPribadi}\n\n━━━━━━━━━━━━━━\n${ringkasanKas}` : ringkasanKas;
      if (dry) { hasil.push({ slug:d.slug, nama:d.name, total_kas:p.total, sisa_pinjaman:sisaPinjaman, status_iuran:p.total>0?'belum lunas':'lunas/bebas iuran', daftar:p.daftar, akan_dikirim:punyaTunggakan, catatan, contoh:hasil.length?undefined:pesan }); continue; }

      // Satu catatan anti-dobel per driver, tanggal, dan mode; berlaku untuk ringkasan + pengingat gabungan.
      let klaim;
      try {
        klaim = await db('kas_pengingat_log?on_conflict=driver_slug,tanggal,jenis', {
          method: 'POST', prefer: 'return=representation,resolution=ignore-duplicates',
          body: JSON.stringify({ driver_slug: d.slug, tanggal, jenis: mode, sisa: p.total + sisaPinjaman }),
        });
      } catch (e) { hasil.push({ slug: d.slug, nama: d.name, ok: false, alasan: 'log gagal: ' + e.message }); continue; }
      if (!Array.isArray(klaim) || !klaim.length) { hasil.push({ slug: d.slug, nama: d.name, ok: false, alasan: 'sudah dikirim hari ini' }); continue; }

      if (hasil.some((h) => h.ok)) await new Promise((r) => setTimeout(r, 4000));
      const res = await sendWA(wa, pesan);
      await db(`kas_pengingat_log?id=eq.${klaim[0].id}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ ok: res.ok, alasan: res.reason || catatan }) }).catch(() => {});
      await db('wa_log', { method: 'POST', prefer: 'return=minimal', body: JSON.stringify({ order_id: `KASPENGINGAT-${tanggal}`, recipient: 'driver', target: wa, template: `kas_pengingat_gabungan_${nada}`, ok: res.ok, reason: res.reason || catatan, message: res.ok ? null : pesan }) }).catch(() => {});
      hasil.push({ slug:d.slug, nama:d.name, total_kas:p.total, sisa_pinjaman:sisaPinjaman, ok:res.ok, alasan:res.reason || catatan });
    }

    const terkirim = hasil.filter((h) => h.ok).length;
    const gagal = hasil.filter((h) => h.ok === false && h.alasan !== 'sudah dikirim hari ini');
    if (!dry && (terkirim || gagal.length)) {
      await tg(`📣 Rekap kas + pengingat (${mode === 'jadwal' ? 'jadwal tgl ' + hari : mode}) terkirim ke ${terkirim} driver` +
        (gagal.length ? `\n⚠️ Gagal ${gagal.length}: ${gagal.map((g) => `${g.nama || g.slug} (${g.alasan})`).join(', ')}` : ''));
    }
    return out({ ok: true, mode, nada, dry, dikirim: terkirim, hasil });
  } catch (e) {
    console.error('kas-pengingat error', String(e));
    return out({ ok: false, error: String(e.message || e) }, 500);
  }
});
