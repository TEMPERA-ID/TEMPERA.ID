// Edge Function: dokumen-manual-mitra
// Penerbitan dan daftar dokumen manual dari dashboard Mitra.
// Pemilik dokumen selalu diambil dari sesi server, bukan dari input klien.
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const jawab = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const e = encodeURIComponent;
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!r.ok) throw new Error(`db ${r.status}: ${(await r.text()).slice(0, 300)}`);
  if (r.status === 204) return null;
  return r.json();
}
async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map(x => x.toString(16).padStart(2, '0')).join('');
}
async function sesi(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const hash = await sha256(token);
  const rows = await db(`driver_sessions?select=driver_slug,session_version,expires_at&token_hash=eq.${hash}&limit=1`);
  const s = rows[0];
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  const auth = await db(`driver_auth?select=pin_hash,session_version&driver_slug=eq.${e(s.driver_slug)}&limit=1`);
  if (!auth[0]?.pin_hash || auth[0].session_version !== s.session_version) return null;
  const drivers = await db(`drivers?select=slug,name,driver_code,plate,vehicle_type,is_active&slug=eq.${e(s.driver_slug)}&limit=1`);
  return drivers[0] && drivers[0].is_active !== false ? drivers[0] : null;
}
const bersih = (v: unknown, max = 240) => String(v ?? '').trim().slice(0, max);
const tanggal = (v: unknown) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? '')); if (!m) return false; const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))); return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]); };
function validasi(data: any, jenis: string) {
  const wajib = ['customer_name','trip_date','trip_time','fleet_name'];
  for (const k of wajib) if (!bersih(data?.[k], 120)) return `Kolom ${k} wajib diisi.`;
  if (!tanggal(data.trip_date)) return 'Tanggal perjalanan tidak valid.';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(data.trip_time))) return 'Jam perjalanan tidak valid.';
  if (jenis === 'invoice') {
    const total = Number(data.total);
    if (!Number.isSafeInteger(total) || total < 0) return 'Total invoice harus berupa angka rupiah yang valid.';
    const statusBayar = ['belum_dicatat','dp_dicatat','lunas_dicatat'];
    if (!statusBayar.includes(data.payment_status || 'belum_dicatat')) return 'Status pembayaran tidak valid.';
    const paid = data.paid_amount == null ? 0 : Number(data.paid_amount);
    if (!Number.isSafeInteger(paid) || paid < 0 || paid > total) return 'Nominal pembayaran tidak valid.';
    const status = data.payment_status || 'belum_dicatat';
    if (status === 'belum_dicatat' && paid !== 0) return 'Pembayaran harus Rp0 jika status belum dicatat.';
    if (status === 'dp_dicatat' && !(paid > 0 && paid < total)) return 'DP harus lebih dari Rp0 dan kurang dari total invoice.';
    if (status === 'lunas_dicatat' && paid !== total) return 'Nominal dibayar harus sama dengan total jika status lunas.';
  }
  return null;
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jawab({ ok: false, error: 'Metode tidak didukung.' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const driver = await sesi(body.token);
    if (!driver) return jawab({ ok: false, keluar: true, error: 'Sesi berakhir. Silakan masuk lagi.' }, 401);
    const aksi = body.aksi;
    if (aksi === 'daftar') {
      const rows = await db(`manual_documents?select=id,jenis,nomor,token,status,data,revisi,dibuat_pada&driver_slug=eq.${e(driver.slug)}&order=dibuat_pada.desc&limit=100`);
      const siteRows = await db('app_settings?select=key,value&key=eq.site_url');
      const site = String(siteRows[0]?.value || 'https://tempera.id').replace(/\/+$/, '');
      return jawab({ ok: true, documents: rows.map(row => ({ ...row, url: `${site}/${row.jenis === 'invoice' ? 'invoice.html' : 'surat-jalan.html'}?t=${row.token}` })) });
    }
    if (aksi !== 'buat') return jawab({ ok: false, error: 'Aksi tidak dikenal.' }, 400);
    const paymentId = String(body.kas_pending_id || '');
    let pending: any = null;
    let gratis: any = null;
    let jenis = '';
    let data: any = {};
    if (/^[0-9a-f-]{36}$/i.test(paymentId)) {
      const pendingRows = await db(`kas_pending?select=id,driver_slug,jumlah,status,tujuan,dokumen_jenis,dokumen_data,manual_document_id&id=eq.${e(paymentId)}&limit=1`);
      pending = pendingRows[0];
      if (!pending || pending.driver_slug !== driver.slug || pending.tujuan !== 'dokumen' || Number(pending.jumlah) !== 10000)
        return jawab({ ok: false, error: 'Pembayaran donasi tidak ditemukan atau tidak sesuai.' }, 403);
      if (pending.status !== 'selesai') return jawab({ ok: false, error: 'Pembayaran donasi belum terkonfirmasi. Dokumen belum dapat diterbitkan.' }, 402);
      const existing = await db(`manual_documents?select=id,jenis,nomor,token,status,data,revisi,dibuat_pada&kas_pending_id=eq.${e(paymentId)}&limit=1`);
      if (existing[0]) {
        const siteRows = await db('app_settings?select=key,value&key=eq.site_url');
        const site = String(siteRows[0]?.value || 'https://tempera.id').replace(/\\/+$/, '');
        const row = existing[0], halaman = row.jenis === 'invoice' ? 'invoice.html' : 'surat-jalan.html';
        return jawab({ ok: true, document: { ...row, url: `${site}/${halaman}?t=${row.token}` }, sudah_terbit: true });
      }
      jenis = pending.dokumen_jenis;
      data = pending.dokumen_data && typeof pending.dokumen_data === 'object' && !Array.isArray(pending.dokumen_data) ? pending.dokumen_data : {};
    } else {
      const freeRows = await db(`dokumen_gratis_mitra?select=id,jenis&driver_slug=eq.${e(driver.slug)}&jenis=eq.surat_jalan&digunakan_pada=is.null&order=dibuat_pada.asc&limit=1`);
      gratis = freeRows[0];
      if (!gratis) return jawab({ ok: false, error: 'Pembayaran donasi wajib diselesaikan sebelum dokumen diterbitkan.' }, 402);
      jenis = gratis.jenis;
      if (jenis !== 'surat_jalan') return jawab({ ok: false, error: 'Kuota gratis hanya berlaku untuk surat jalan.' }, 403);
      data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};
    }
    if (!['invoice','surat_jalan'].includes(jenis)) return jawab({ ok: false, error: 'Jenis dokumen tidak valid.' }, 400);
    const err = validasi(data, jenis);
    if (err) return jawab({ ok: false, error: err }, 400);
    const aman: Record<string, unknown> = {
      customer_name: bersih(data.customer_name, 120),
      customer_wa: bersih(data.customer_wa, 20),
      trip_date: String(data.trip_date),
      trip_time: String(data.trip_time),
      fleet_name: bersih(data.fleet_name, 100),
      pax: Math.max(1, Math.min(100, Number(data.pax) || 1)),
      pickup_note: bersih(data.pickup_note, 500),
      destinations: bersih(data.destinations, 1000),
      driver_name: bersih(driver.name, 120),
      driver_code: bersih(driver.driver_code, 40),
      vehicle_type: bersih(driver.vehicle_type, 80),
      plate: bersih(driver.plate, 30),
    };
    if (jenis === 'invoice') {
      aman.total = Number(data.total);
      aman.base_price = Number(data.total);
      aman.discount = 0;
      aman.payment_status = data.payment_status || 'belum_dicatat';
      aman.paid_amount = data.paid_amount == null ? 0 : Number(data.paid_amount);
      aman.payment_note = bersih(data.payment_note, 200);
    }
    const token = crypto.randomUUID().replaceAll('-', '');
    const created = await db('manual_documents?select=id,jenis,nomor,token,status,data,revisi,dibuat_pada', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ jenis, token, driver_slug: driver.slug, data: aman, kas_pending_id: pending ? paymentId : null, dokumen_gratis_id: gratis?.id || null }),
    });
    const row = created[0];
    if (gratis) {
      const used = await db(`dokumen_gratis_mitra?id=eq.${e(gratis.id)}&digunakan_pada=is.null`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ digunakan_pada: new Date().toISOString(), manual_document_id: row.id }),
      });
      if (!used?.length) throw new Error('Kuota gratis sudah digunakan oleh permintaan lain');
    }
    const tahun = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric' });
    const nomor = jenis === 'invoice'
      ? `INV-M-${tahun}-${String(row.id).padStart(5, '0')}`
      : `SJ-M-${tahun}-${String(row.id).padStart(5, '0')}`;
    const updated = await db(`manual_documents?id=eq.${row.id}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ nomor }),
    });
    const siteRows = await db('app_settings?select=key,value&key=eq.site_url');
    const site = String(siteRows[0]?.value || 'https://tempera.id').replace(/\/+$/, '');
    const halaman = jenis === 'invoice' ? 'invoice.html' : 'surat-jalan.html';
    return jawab({ ok: true, document: { ...row, nomor, url: `${site}/${halaman}?t=${token}` } }, 201);
  } catch (err) {
    console.error('dokumen-manual-mitra', err);
    return jawab({ ok: false, error: 'Gagal memproses dokumen. Coba lagi.' }, 500);
  }
});
