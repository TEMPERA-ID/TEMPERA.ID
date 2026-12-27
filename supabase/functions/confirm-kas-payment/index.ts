// Function: confirm-kas-payment  (173_confirm-kas-payment-v3.ts)
// v3: + TANDA TERIMA sekali kirim saat setoran/iuran baru tercatat lunas:
//       - WA ke driver (Fonnte): jumlah, untuk apa, sisa tunggakan / "lunas sampai bulan X";
//       - Telegram ke admin.
//     "Sekali" dijamin oleh perubahan status kas_pending ke 'selesai' yang bersyarat (status != selesai):
//     hanya pemanggil yang benar-benar mengubahnya yang mengirim (halaman kas-bayar dan webhook bisa memanggil bersamaan).
//     Penanda kas_pending.notif_at (SQL 173) diisi setelah WA terkirim.
// v2: + iuran khusus (kas_pending.tujuan = 'khusus' -> iuran_khusus_bayar), + cek jumlah Midtrans = jumlah + biaya layanan.
//     Dipanggil dari halaman kas-bayar DAN diteruskan oleh midtrans-webhook (jadi tetap tercatat walau halaman ditutup).
// Status SAH selalu ditanyakan langsung ke server Midtrans -- tidak percaya begitu saja hasil dari browser.

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const out = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

async function db(path, init) {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
        Prefer: (init && init.prefer) || (init && init.method === 'POST' ? 'return=representation' : 'return=minimal'),
        ...(init && init.headers),
      },
      signal: ctl.signal,
    });
    const text = await r.text();
    const body = text ? JSON.parse(text) : null;
    console.log('confirm-kas-payment db', path.split('?')[0], r.status);
    if (!r.ok) throw new Error('db_error:' + JSON.stringify(body));
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function cekStatusMidtrans(orderId) {
  const serverKey = Deno.env.get('MIDTRANS_SERVER_KEY');
  const isProd = String(Deno.env.get('MIDTRANS_IS_PRODUCTION') || 'false') === 'true';
  const base = isProd ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  const auth = 'Basic ' + btoa(serverKey + ':');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(`${base}/v2/${encodeURIComponent(orderId)}/status`, {
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: ctl.signal,
    });
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------- tanda terima (v3) ----------
const rp = (v) => 'Rp' + Number(v || 0).toLocaleString('id-ID');
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const namaBulan = (d) => { const m = /^(\d{4})-(\d{2})/.exec(String(d || '')); return m ? `${BULAN[+m[2] - 1]} ${m[1]}` : String(d || ''); };
const METODE = { gopay: 'GoPay', qris: 'QRIS', shopeepay: 'ShopeePay', bank_transfer: 'transfer bank', echannel: 'Mandiri VA', credit_card: 'kartu' };
const FONNTE_GROUP_TEMPERA = '120363398316114508@g.us';
function normalizeWA(n) {
  let x = String(n || '').replace(/[^0-9]/g, '');
  if (x.startsWith('0')) x = '62' + x.slice(1);
  else if (x.startsWith('8')) x = '62' + x;
  return x;
}
async function sendWA(target, message) {
  if (!target) return { ok: false, reason: 'nomor tujuan kosong' };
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
  if (!token || !chat) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(8000),
    });
    return r.ok;
  } catch (_e) { return false; }
}

// Ringkasan kas driver setelah setoran: sisa tunggakan s.d. bulan ini, dan "lunas sampai" bulan berapa.
async function ringkasKas(slug) {
  const rows = await db('rpc/rekap_iuran', { method: 'POST', prefer: 'return=representation', body: JSON.stringify({ p_slug: slug }) });
  const bulanIni = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
  let sisa = 0, lunasSampai = '', putus = false;
  for (const r of (rows || []).filter((x) => Number(x.tagihan) > 0)) {
    const b = String(r.bulan).slice(0, 7);
    if (b <= bulanIni) sisa += Math.max(0, Number(r.tagihan) - Number(r.terbayar));
    if (!putus && Number(r.terbayar) >= Number(r.tagihan)) lunasSampai = b; else putus = true;
  }
  return { sisa, lunasSampai };
}

async function kirimTandaTerima(pending, mt) {
  const d = (await db(`drivers?select=name,phone,driver_code&slug=eq.${encodeURIComponent(pending.driver_slug)}&limit=1`) || [])[0] || {};
  const nama = d.name || pending.driver_slug;
  const metode = METODE[mt.payment_type] || mt.payment_type || '-';
  let isi, ringkas = '';
  if (pending.tujuan === 'dokumen') {
    const jenis = pending.dokumen_jenis === 'invoice' ? 'Invoice' : 'Surat jalan';
    ringkas = 'Donasi masuk ke kas komunitas TEMPERA.';
    isi = `✅ *Donasi pembuatan dokumen diterima*\n\nHalo ${nama}, donasi *Rp10.000* untuk penerbitan ${jenis} sudah tercatat (${metode}).\nDokumen dapat diterbitkan dari dashboard Mitra setelah pembayaran terkonfirmasi.\n\nTerima kasih 🙏\n_Tempera · Teman Perjalanan_`;
  } else if (pending.tujuan === 'khusus') {
    const iu = (await db(`iuran_khusus?select=judul&id=eq.${encodeURIComponent(pending.iuran_khusus_id)}&limit=1`) || [])[0] || {};
    const peserta = (await db(`iuran_khusus_peserta?select=nominal&iuran_id=eq.${encodeURIComponent(pending.iuran_khusus_id)}&driver_slug=eq.${encodeURIComponent(pending.driver_slug)}&limit=1`) || [])[0];
    const bayar = await db(`iuran_khusus_bayar?select=jumlah&iuran_id=eq.${encodeURIComponent(pending.iuran_khusus_id)}&driver_slug=eq.${encodeURIComponent(pending.driver_slug)}`) || [];
    const sisa = peserta ? Math.max(0, Number(peserta.nominal) - bayar.reduce((a, b) => a + Number(b.jumlah), 0)) : 0;
    ringkas = sisa > 0 ? `Sisa iuran ini: ${rp(sisa)}` : 'Iuran ini sudah LUNAS.';
    isi = `✅ *Pembayaran iuran diterima*\n\nHalo ${nama}, pembayaran *${iu.judul || 'iuran khusus'}* sebesar *${rp(pending.jumlah)}* sudah tercatat (${metode}).\n${ringkas}\n\nTerima kasih 🙏\n_Tempera · Teman Perjalanan_`;
  } else if (pending.tujuan === 'pinjaman') {
    const pin = (await db(`kas_pinjaman?select=jumlah&id=eq.${encodeURIComponent(pending.pinjaman_id)}&limit=1`) || [])[0] || {};
    const cicilan = await db(`kas_pinjaman_cicilan?select=jumlah&pinjaman_id=eq.${encodeURIComponent(pending.pinjaman_id)}`) || [];
    const dibayar = cicilan.reduce((a, b) => a + Number(b.jumlah || 0), 0);
    const sisa = Math.max(0, Number(pin.jumlah || 0) - dibayar);
    ringkas = sisa > 0 ? `Sisa pinjaman: *${rp(sisa)}*` : 'Pinjaman sudah *LUNAS*.';
    isi = `✅ *Cicilan pinjaman diterima*\n\nHalo ${nama}, cicilan pinjaman sebesar *${rp(pending.jumlah)}* sudah tercatat (${metode}).\n${ringkas}\n\nTerima kasih 🙏\n_Tempera · Teman Perjalanan_`;
  } else {
    const k = await ringkasKas(pending.driver_slug);
    ringkas = k.sisa > 0 ? `Sisa tunggakan kas: *${rp(k.sisa)}*` : (k.lunasSampai ? `Kas kamu *lunas sampai ${namaBulan(k.lunasSampai)}*.` : 'Tidak ada tunggakan kas.');
    isi = `✅ *Setoran kas diterima*\n\nHalo ${nama}, setoran kas *${rp(pending.jumlah)}* sudah tercatat (${metode}).\n${ringkas}\n\nTerima kasih 🙏\n_Tempera · Teman Perjalanan_`;
  }
  const target = normalizeWA(d.phone);
  const res = await sendWA(target, isi);
  try {
    await db('wa_log', { method: 'POST', prefer: 'return=minimal', body: JSON.stringify({
      order_id: pending.order_id, recipient: 'driver', target: target || null, template: 'kas_tanda_terima',
      ok: res.ok, reason: res.reason, message: res.ok ? null : isi }) });
  } catch (_e) { /* */ }
  if (res.ok) {
    try { await db(`kas_pending?id=eq.${pending.id}`, { method: 'PATCH', body: JSON.stringify({ notif_at: new Date().toISOString() }) }); } catch (_e) { /* */ }
  }
  const label = pending.tujuan === 'dokumen' ? 'Donasi pembuatan dokumen' : (pending.tujuan === 'pinjaman' ? 'Cicilan pinjaman' : (pending.tujuan === 'khusus' ? 'Iuran khusus' : 'Setoran kas'));
  const pesanGrup = pending.tujuan === 'dokumen'
    ? `📄 *Donasi dokumen diterima*\\n\\nNama Mitra: *${nama}*${d.driver_code ? ` ( ${d.driver_code} )` : ''}\\nJenis dokumen: *${pending.dokumen_jenis === 'invoice' ? 'Invoice' : 'Surat jalan'}*\\nJumlah: *${rp(pending.jumlah)}*\\nMetode: ${metode}\\n\\n_Tempera · Teman Perjalanan_`
    : `💰 *${label} diterima*\\n\\nNama: *${nama}*${d.driver_code ? ` ( ${d.driver_code} )` : ''}\\nJumlah: *${rp(pending.jumlah)}*\\nMetode: ${metode}\\n${ringkas.replaceAll('*', '')}\\n\\n_Tempera · Teman Perjalanan_`;
  const grupRes = await sendWA(FONNTE_GROUP_TEMPERA, pesanGrup);
  try {
    await db('wa_log', { method: 'POST', prefer: 'return=minimal', body: JSON.stringify({
      order_id: pending.order_id, recipient: 'group', target: FONNTE_GROUP_TEMPERA, template: 'kas_pembayaran_grup',
      ok: grupRes.ok, reason: grupRes.reason, message: grupRes.ok ? null : pesanGrup }) });
  } catch (_e) { /* */ }
  await tg(`${pending.tujuan === 'dokumen' ? '📄 Donasi pembuatan dokumen' : '💰 ' + label} masuk\n${nama}${d.driver_code ? ' (' + d.driver_code + ')' : ''}: ${rp(pending.jumlah)} via ${metode}\n${ringkas.replace(/\*/g, '')}${res.ok ? '' : `\n⚠️ WA tanda terima ke driver GAGAL (${res.reason})`}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    let orderId;
    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      orderId = body.order_id;
    } else {
      orderId = new URL(req.url).searchParams.get('order_id');
    }
    orderId = String(orderId || '');
    if (!/^KAS-[a-z0-9-]+-\d+$/i.test(orderId)) return out({ ok: false, error: 'Kode transaksi tidak valid' }, 400);

    const rows = await db(`kas_pending?select=*&order_id=eq.${encodeURIComponent(orderId)}&limit=1`);
    const pending = Array.isArray(rows) ? rows[0] : null;
    if (!pending) return out({ ok: false, error: 'Transaksi tidak ditemukan' }, 404);

    if (pending.status === 'selesai') {
      return out({ ok: true, state: 'selesai', jumlah: pending.jumlah, pesan: 'Setoran sudah tercatat sebelumnya.' });
    }

    const mt = await cekStatusMidtrans(orderId);
    const st = mt.transaction_status;
    console.log('confirm-kas-payment: status midtrans', orderId, st, mt.fraud_status);

    const sah = st === 'settlement' || (st === 'capture' && mt.fraud_status === 'accept');
    const gagalPermanen = ['deny', 'cancel', 'expire', 'failure'].includes(st);

    if (sah) {
      const harus = Number(pending.jumlah) + Number(pending.biaya_layanan || 0);
      if (Math.round(Number(mt.gross_amount)) !== Math.round(harus)) {
        console.error('confirm-kas-payment: jumlah tidak cocok', orderId, mt.gross_amount, harus);
        return out({ ok: false, error: 'Jumlah pembayaran tidak cocok. Hubungi admin.' }, 409);
      }
      let hasilCicilan = null;
      if (pending.tujuan === 'pinjaman') {
        hasilCicilan = await db('rpc/midtrans_bayar_pinjaman', {
          method:'POST',
          prefer:'return=representation',
          body:JSON.stringify({p_kas_pending_id:pending.id,p_pinjaman_id:pending.pinjaman_id,p_jumlah:pending.jumlah,p_order_id:orderId})
        });
      } else if (pending.tujuan === 'dokumen') {
        const jenis = pending.dokumen_jenis === 'invoice' ? 'invoice' : 'surat jalan';
        try {
          await db('kas_transaksi', { method: 'POST', prefer: 'return=minimal,resolution=ignore-duplicates', body: JSON.stringify({
            jenis: 'lainnya', driver_slug: pending.driver_slug, jumlah: pending.jumlah,
            keterangan: 'Donasi pembuatan dokumen ' + jenis + ' via Midtrans (' + orderId + ')', kas_pending_id: pending.id,
          }) });
        } catch (e) { if (!String(e).includes('23505')) throw e; }
      } else if (pending.tujuan === 'khusus') {
        await db('iuran_khusus_bayar?on_conflict=kas_pending_id', {
          method: 'POST',
          prefer: 'return=minimal,resolution=ignore-duplicates',
          body: JSON.stringify({
            iuran_id: pending.iuran_khusus_id,
            driver_slug: pending.driver_slug,
            jumlah: pending.jumlah,
            keterangan: 'Via Midtrans (' + orderId + ')',
            kas_pending_id: pending.id,
            dicatat_oleh: 'midtrans',
          }),
        });
      } else {
        // kas_pending_id unik (indeks parsial): kalau pemanggil lain sudah mencatat, galat 23505 diabaikan.
        try {
          await db('kas_transaksi', {
            method: 'POST',
            prefer: 'return=minimal,resolution=ignore-duplicates',
            body: JSON.stringify({
              jenis: 'setoran_driver',
              driver_slug: pending.driver_slug,
              jumlah: pending.jumlah,
              keterangan: 'Setoran mandiri via Midtrans (' + orderId + ')',
              kas_pending_id: pending.id,
            }),
          });
        } catch (e) {
          if (!String(e).includes('23505')) throw e;
          console.log('confirm-kas-payment: setoran sudah tercatat sebelumnya', orderId);
        }
      }
      // v3: ubah ke 'selesai' HANYA kalau belum -> yang berhasil mengubah, dia yang mengirim tanda terima.
      const berubah = pending.tujuan === 'pinjaman' ? (hasilCicilan ? [hasilCicilan] : []) : await db(`kas_pending?id=eq.${pending.id}&status=neq.selesai`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: JSON.stringify({ status: 'selesai', confirmed_at: new Date().toISOString() }),
      });
      if (Array.isArray(berubah) && berubah.length) {
        const kerja = kirimTandaTerima(pending, mt).catch((e) => console.error('tanda terima gagal', String(e)));
        const er = globalThis.EdgeRuntime;
        if (er && typeof er.waitUntil === 'function') er.waitUntil(kerja); else await kerja;
      }
      return out({ ok: true, state: 'selesai', jumlah: pending.jumlah, tujuan: pending.tujuan || 'kas',
        pesan: pending.tujuan === 'dokumen' ? 'Donasi dokumen berhasil dicatat. Silakan terbitkan dokumen dari dashboard Mitra.' : (pending.tujuan === 'pinjaman' ? 'Cicilan pinjaman berhasil dicatat. Terima kasih!' : (pending.tujuan === 'khusus' ? 'Pembayaran iuran berhasil dicatat. Terima kasih!' : 'Setoran berhasil dicatat. Terima kasih!')) });
    }

    if (gagalPermanen) {
      await db(`kas_pending?id=eq.${pending.id}&status=neq.selesai`, {
        method: 'PATCH',
        body: JSON.stringify({ status: st === 'expire' ? 'kedaluwarsa' : 'gagal' }),
      });
      return out({ ok: true, state: 'gagal', pesan: 'Pembayaran tidak berhasil. Silakan coba lagi.' });
    }

    return out({ ok: true, state: 'menunggu', pesan: 'Pembayaran belum selesai. Muat ulang halaman ini setelah membayar.' });
  } catch (e) {
    console.error('confirm-kas-payment error', String(e));
    const timeout = String(e).includes('Abort');
    return out({ ok: false, error: timeout ? 'Midtrans/database tidak menjawab, coba lagi' : 'Terjadi kesalahan' }, timeout ? 504 : 500);
  }
});
