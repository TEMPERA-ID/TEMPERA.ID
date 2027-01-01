// Function: create-kas-payment  (v3, 20 Nov 2026)
// v3: metode bayar setoran kas/iuran = QRIS SAJA (other_qris), berapa pun nominalnya (permintaan pemilik;
//     QRIS production sudah aktif). Sebelumnya: GoPay/ShopeePay/DANA juga muncul bila total <= Rp50.000.
// v2: + biaya layanan per transaksi (app_settings.iuran_biaya_layanan, tidak masuk kas/iuran),
//     + iuran khusus (tujuan 'khusus'), + aksi 'info' (tunggakan & iuran khusus milik driver).
// Tetap: TIDAK mencatat ke kas di sini -- pencatatan hanya di confirm-kas-payment setelah status sah dari Midtrans.
// Pemanggil lama ({t, jumlah}) tetap jalan: dianggap setoran kas.

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const out = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const METODE = ['other_qris'];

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
        Prefer: init && init.method === 'POST' ? 'return=representation' : 'return=minimal',
        ...(init && init.headers),
      },
      signal: ctl.signal,
    });
    const text = await r.text();
    const body = text ? JSON.parse(text) : null;
    if (!r.ok) throw new Error('db_error:' + JSON.stringify(body));
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function biayaLayanan() {
  const s = await db(`app_settings?select=value&key=eq.iuran_biaya_layanan&limit=1`);
  const v = parseInt(Array.isArray(s) && s[0] ? s[0].value : '', 10);
  return Number.isFinite(v) && v >= 0 ? Math.min(v, 100000) : 1000;
}

// Iuran khusus aktif milik driver: nominal, sudah dibayar, sisa
async function iuranKhususDriver(slug) {
  const peserta = await db(`iuran_khusus_peserta?select=iuran_id,nominal&driver_slug=eq.${encodeURIComponent(slug)}`);
  if (!Array.isArray(peserta) || !peserta.length) return [];
  const ids = peserta.map((p) => p.iuran_id).join(',');
  const iur = await db(`iuran_khusus?select=id,judul,keterangan,batas,status&id=in.(${ids})&status=eq.aktif&order=id.asc`);
  const bayar = await db(`iuran_khusus_bayar?select=iuran_id,jumlah&driver_slug=eq.${encodeURIComponent(slug)}&iuran_id=in.(${ids})`);
  return (iur || []).map((i) => {
    const nominal = peserta.find((p) => p.iuran_id === i.id).nominal;
    const terbayar = (bayar || []).filter((b) => b.iuran_id === i.id).reduce((a, b) => a + b.jumlah, 0);
    return { id: i.id, judul: i.judul, keterangan: i.keterangan, batas: i.batas, nominal, terbayar, sisa: Math.max(0, nominal - terbayar) };
  });
}

async function info(slug, driver) {
  const rows = await db('rpc/rekap_iuran', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ p_slug: slug }) });
  const bulanIni = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
  const bulan = (rows || []).map((r) => ({ bulan: String(r.bulan).slice(0, 7), tagihan: Number(r.tagihan || 0), terbayar: Number(r.terbayar || 0) }));
  const tunggakan = bulan.filter((b) => b.bulan <= bulanIni && b.terbayar < b.tagihan).map((b) => ({ bulan: b.bulan, sisa: b.tagihan - b.terbayar }));
  const globalStart = await db("app_settings?select=value&key=eq.iuran_mulai&limit=1");
  const configuredStart = Array.isArray(globalStart) && globalStart[0] && /^\\d{4}-\\d{2}$/.test(globalStart[0].value || "") ? globalStart[0].value + "-01" : "2026-08-01";
  const driverStart = driver.iuran_mulai || driver.created_at || configuredStart;
  const startDate = String(driverStart).slice(0, 7) + "-01";
  const awal = startDate > configuredStart ? startDate : configuredStart;
  const tarifRows = await db("iuran_tarif?select=nominal,berlaku_mulai&order=berlaku_mulai.asc");
  const tarifList = (tarifRows || []).map(x => ({ mulai: String(x.berlaku_mulai).slice(0, 10), nominal: Number(x.nominal || 0) }));
  const tx = await db(`kas_transaksi?select=jumlah&driver_slug=eq.${encodeURIComponent(slug)}&jenis=eq.setoran_driver&tanggal=gte.${configuredStart}`);
  const totalBayar = (tx || []).reduce((sum, x) => sum + Number(x.jumlah || 0), 0);
  const mulai = new Date(awal + "T00:00:00Z");
  const akhir = new Date(bulanIni + "-01T00:00:00Z");
  akhir.setUTCMonth(akhir.getUTCMonth() + 24);
  let kumulatif = 0;
  const rincian_bulan = [];
  for (let cursor = new Date(mulai); cursor <= akhir; cursor.setUTCMonth(cursor.getUTCMonth() + 1)) {
    const ym = cursor.toISOString().slice(0, 7);
    const berlaku = tarifList.filter(t => t.mulai <= ym + "-01").at(-1);
    const tagihan = berlaku ? berlaku.nominal : 0;
    kumulatif += tagihan;
    const terbayar = Math.min(tagihan, Math.max(0, totalBayar - (kumulatif - tagihan)));
    rincian_bulan.push({ bulan: ym, tagihan, terbayar, sisa: Math.max(0, tagihan - terbayar) });
  }
  const tarifAktif = tarifList.filter(t => t.mulai <= bulanIni + "-01").at(-1);
  return {
    ok: true, driver_name: driver.name, bebas_iuran: !!driver.bebas_iuran, biaya_layanan: await biayaLayanan(),
    tarif: tarifAktif ? tarifAktif.nominal : 0,
    tunggakan, total_tunggakan: tunggakan.reduce((a, b) => a + b.sisa, 0),
    rincian_bulan,
    khusus: await iuranKhususDriver(slug),
  };
}
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    let b = {};
    if (req.method === 'POST') b = await req.json().catch(() => ({}));
    else { const u = new URL(req.url); b = { t: u.searchParams.get('t'), jumlah: u.searchParams.get('jumlah') }; }
    const t = String(b.t || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(t)) return out({ ok: false, error: 'Link tidak valid' }, 400);

    const portal = await db(`driver_portal?select=driver_slug&token=eq.${t}&limit=1`);
    const slug = Array.isArray(portal) && portal[0] ? portal[0].driver_slug : null;
    if (!slug) return out({ ok: false, error: 'Link tidak dikenali' }, 404);
    const drows = await db(`drivers?select=name,is_active,bebas_iuran,iuran_mulai,created_at&slug=eq.${encodeURIComponent(slug)}&limit=1`);
    const driver = Array.isArray(drows) ? drows[0] : null;
    if (!driver) return out({ ok: false, error: 'Data driver tidak ditemukan' }, 404);
    const aksesBayarPinjaman = b.tujuan === 'pinjaman' || (b.aksi === 'info' && !!b.pinjaman_id);
    if (driver.is_active === false && !aksesBayarPinjaman) return out({ ok: false, error: 'Akun mitra tidak aktif' }, 403);

    if (b.aksi === 'info') {
      const pinjamanId = String(b.pinjaman_id || '');
      if (pinjamanId) {
        if (!/^[0-9a-f-]{36}$/i.test(pinjamanId)) return out({ ok:false, error:'Link pinjaman tidak valid' },400);
        const pin = (await db(`kas_pinjaman?select=id,driver_slug,jumlah,tanggal,keterangan&id=eq.${pinjamanId}&limit=1`) || [])[0];
        if (!pin || pin.driver_slug !== slug) return out({ok:false,error:'Pinjaman tidak ditemukan'},404);
        const cicilan = await db(`kas_pinjaman_cicilan?select=jumlah&pinjaman_id=eq.${pinjamanId}`);
        const dibayar = (cicilan||[]).reduce((s,x)=>s+Number(x.jumlah||0),0);
        return out({ok:true,mode:'pinjaman',driver_name:driver.name,pinjaman_id:pin.id,nominal:Number(pin.jumlah),dibayar,sisa:Math.max(0,Number(pin.jumlah)-dibayar),biaya_layanan:await biayaLayanan()});
      }
      return out(await info(slug, driver));
    }

    const tujuan = b.tujuan === 'pinjaman' ? 'pinjaman' : (b.tujuan === 'khusus' ? 'khusus' : 'kas');
    let jumlah = Math.round(Number(b.jumlah));
    let iuranId = null, pinjamanId = null, namaItem = 'Setoran kas mitra';
    if (tujuan === 'pinjaman') {
      pinjamanId = String(b.pinjaman_id || '');
      if (!/^[0-9a-f-]{36}$/i.test(pinjamanId)) return out({ok:false,error:'Pinjaman tidak valid'},400);
      const pin = (await db(`kas_pinjaman?select=id,driver_slug,jumlah&id=eq.${pinjamanId}&limit=1`) || [])[0];
      if (!pin || pin.driver_slug !== slug) return out({ok:false,error:'Pinjaman tidak ditemukan'},404);
      const cicilan = await db(`kas_pinjaman_cicilan?select=jumlah&pinjaman_id=eq.${pinjamanId}`);
      const dibayar = (cicilan||[]).reduce((s,x)=>s+Number(x.jumlah||0),0);
      const sisa = Math.max(0,Number(pin.jumlah)-dibayar);
      if (sisa <= 0) return out({ok:false,error:'Pinjaman ini sudah lunas'},409);
      if (!Number.isFinite(jumlah) || jumlah <= 0) jumlah = sisa;
      if (jumlah > sisa) return out({ok:false,error:`Maksimal ${sisa} (sisa pinjaman)`},400);
      if (jumlah < 1000 && jumlah !== sisa) return out({ok:false,error:'Jumlah minimal Rp1.000'},400);
      namaItem = 'Cicilan pinjaman kas';
    } else if (tujuan === 'khusus') {
      iuranId = parseInt(b.iuran_id, 10);
      const daftar = await iuranKhususDriver(slug);
      const iu = daftar.find((x) => x.id === iuranId);
      if (!iu) return out({ ok: false, error: 'Iuran tidak ditemukan atau sudah ditutup' }, 404);
      if (iu.sisa <= 0) return out({ ok: false, error: 'Iuran ini sudah lunas. Terima kasih!' }, 409);
      if (!Number.isFinite(jumlah) || jumlah <= 0) jumlah = iu.sisa;
      if (jumlah > iu.sisa) return out({ ok: false, error: `Maksimal ${iu.sisa} (sisa iuran ini)` }, 400);
      if (jumlah < Math.min(1000, iu.sisa)) return out({ ok: false, error: 'Jumlah minimal Rp1.000' }, 400);
      namaItem = `Iuran: ${iu.judul}`.slice(0, 50);
    } else {
      if (!Number.isFinite(jumlah) || jumlah < 1000) return out({ ok: false, error: 'Jumlah minimal Rp1.000' }, 400);
      if (jumlah > 50_000_000) return out({ ok: false, error: 'Jumlah terlalu besar' }, 400);
    }
    const biaya = await biayaLayanan();
    const total = jumlah + biaya;

    const orderId = `KAS-${slug}-${Date.now()}${Math.floor(Math.random() * 900 + 100)}`.slice(0, 60);   // + 3 angka acak: tidak mungkin bertabrakan
    const pending = await db('kas_pending', {
      method: 'POST',
      body: JSON.stringify({ order_id: orderId, driver_slug: slug, jumlah, status: 'pending', tujuan, iuran_khusus_id: iuranId, pinjaman_id: pinjamanId, biaya_layanan: biaya }),
    });
    const pendingRow = Array.isArray(pending) ? pending[0] : pending;

    const serverKey = Deno.env.get('MIDTRANS_SERVER_KEY');
    const isProd = String(Deno.env.get('MIDTRANS_IS_PRODUCTION') || 'false') === 'true';
    const snapUrl = isProd ? 'https://app.midtrans.com/snap/v1/transactions' : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
    const items = [{ id: tujuan === 'khusus' ? `iuran-${iuranId}` : (tujuan === 'pinjaman' ? 'pinjaman' : 'kas'), price: jumlah, quantity: 1, name: namaItem }];
    if (biaya > 0) items.push({ id: 'biaya-layanan', price: biaya, quantity: 1, name: 'Biaya layanan' });

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    let snap;
    try {
      const r = await fetch(snapUrl, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + btoa(serverKey + ':'), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          transaction_details: { order_id: orderId, gross_amount: total },
          item_details: items,
          customer_details: { first_name: driver.name || 'Mitra' },
          enabled_payments: METODE,
        }),
        signal: ctl.signal,
      });
      snap = await r.json();
      if (!r.ok) throw new Error('midtrans_error:' + JSON.stringify(snap));
    } finally {
      clearTimeout(timer);
    }
    await db(`kas_pending?id=eq.${pendingRow.id}`, { method: 'PATCH', body: JSON.stringify({ snap_token: snap.token }) });
    return out({ ok: true, order_id: orderId, snap_token: snap.token, jumlah, biaya_layanan: biaya, total, tujuan, pinjaman_id: pinjamanId, driver_name: driver.name });
  } catch (e) {
    console.error('create-kas-payment error', String(e));
    const timeout = String(e).includes('Abort');
    return out({ ok: false, error: timeout ? 'Midtrans/database tidak menjawab, coba lagi' : 'Terjadi kesalahan' }, timeout ? 504 : 500);
  }
});
