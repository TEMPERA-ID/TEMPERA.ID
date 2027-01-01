// Edge Function: create-dokumen-payment
// Membuat pembayaran donasi Rp10.000 sebelum dokumen manual diterbitkan.
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const jawab = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const e = encodeURIComponent;
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json',
      Prefer: init.method === 'POST' ? 'return=representation' : 'return=minimal', ...(init.headers || {}) },
    signal: AbortSignal.timeout(10000),
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${raw.slice(0,250)}`);
  return raw ? JSON.parse(raw) : null;
}
async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map(x => x.toString(16).padStart(2, '0')).join('');
}
async function sesi(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const hash = await sha256(token);
  const rows = await db(`driver_sessions?select=driver_slug,session_version,expires_at&token_hash=eq.${hash}&limit=1`);
  const s = rows?.[0];
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  const auth = await db(`driver_auth?select=pin_hash,session_version&driver_slug=eq.${e(s.driver_slug)}&limit=1`);
  if (!auth?.[0]?.pin_hash || auth[0].session_version !== s.session_version) return null;
  const drivers = await db(`drivers?select=name,is_active&slug=eq.${e(s.driver_slug)}&limit=1`);
  return drivers?.[0] && drivers[0].is_active !== false ? { ...drivers[0], slug: s.driver_slug } : null;
}
const bersih = (v: unknown, max = 240) => String(v ?? '').trim().slice(0, max);
function validasi(data: any, jenis: string) {
  for (const k of ['customer_name','trip_date','trip_time','fleet_name']) if (!bersih(data?.[k],120)) return `Kolom ${k} wajib diisi.`;
  const tanggal = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(data.trip_date ?? ''));
  if (!tanggal) return 'Tanggal perjalanan tidak valid.';
  const t = new Date(Date.UTC(Number(tanggal[1]), Number(tanggal[2]) - 1, Number(tanggal[3])));
  if (t.getUTCFullYear() !== Number(tanggal[1]) || t.getUTCMonth() !== Number(tanggal[2]) - 1 || t.getUTCDate() !== Number(tanggal[3])) return 'Tanggal perjalanan tidak valid.';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(data.trip_time))) return 'Jam perjalanan tidak valid.';
  if (jenis === 'invoice') {
    const total = Number(data.total), paid = data.paid_amount == null ? 0 : Number(data.paid_amount);
    if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(paid) || paid < 0 || paid > total) return 'Nominal invoice tidak valid.';
    const st = data.payment_status || 'belum_dicatat';
    if (!['belum_dicatat','dp_dicatat','lunas_dicatat'].includes(st)) return 'Status pembayaran tidak valid.';
    if ((st === 'belum_dicatat' && paid !== 0) || (st === 'dp_dicatat' && !(paid > 0 && paid < total)) || (st === 'lunas_dicatat' && paid !== total)) return 'Rincian pembayaran invoice tidak sesuai.';
  }
  return null;
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jawab({ok:false,error:'Metode tidak didukung.'},405);
  try {
    const body = await req.json().catch(() => ({}));
    const driver = await sesi(body.token);
    if (!driver) return jawab({ok:false,keluar:true,error:'Sesi berakhir. Silakan masuk lagi.'},401);
    const jenis = body.jenis;
    if (!['invoice','surat_jalan'].includes(jenis)) return jawab({ok:false,error:'Jenis dokumen tidak valid.'},400);
    const d = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};
    const err = validasi(d,jenis);
    if (err) return jawab({ok:false,error:err},400);
    const data: Record<string, unknown> = {
      customer_name: bersih(d.customer_name,120), customer_wa: bersih(d.customer_wa,20),
      trip_date: String(d.trip_date), trip_time: String(d.trip_time), fleet_name: bersih(d.fleet_name,100),
      pax: Math.max(1,Math.min(100,Number(d.pax)||1)), pickup_note: bersih(d.pickup_note,500),
      destinations: bersih(d.destinations,1000),
    };
    if (jenis === 'invoice') Object.assign(data,{
      total:Number(d.total),base_price:Number(d.total),discount:0,
      payment_status:d.payment_status||'belum_dicatat',paid_amount:d.paid_amount==null?0:Number(d.paid_amount),
      payment_note:bersih(d.payment_note,200),
    });
    if (jenis === 'surat_jalan') {
      const free = await db(`dokumen_gratis_mitra?select=id&driver_slug=eq.${e(driver.slug)}&jenis=eq.surat_jalan&digunakan_pada=is.null&limit=1`);
      if (free?.length) return jawab({ok:true,gratis:true,jenis:'surat_jalan',driver_name:driver.name});
    }
    const serverKey = Deno.env.get('MIDTRANS_SERVER_KEY');
    if (!serverKey) throw new Error('MIDTRANS_SERVER_KEY belum diatur');
    const orderId = `KAS-DOKUMEN-${driver.slug}-${Date.now()}${Math.floor(Math.random()*900+100)}`.slice(0,80);
    const pending = await db('kas_pending',{
      method:'POST',
      body:JSON.stringify({order_id:orderId,driver_slug:driver.slug,jumlah:10000,status:'pending',tujuan:'dokumen',biaya_layanan:0,dokumen_jenis:jenis,dokumen_data:data}),
    });
    const prod = String(Deno.env.get('MIDTRANS_IS_PRODUCTION')||'false') === 'true';
    const url = prod ? 'https://app.midtrans.com/snap/v1/transactions' : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
    const r = await fetch(url,{
      method:'POST',headers:{Authorization:'Basic '+btoa(serverKey+':'),'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({transaction_details:{order_id:orderId,gross_amount:10000},
        item_details:[{id:'donasi-dokumen',price:10000,quantity:1,name:'Donasi pembuatan dokumen'}],
        customer_details:{first_name:driver.name||'Mitra'},enabled_payments:['other_qris']}),
      signal:AbortSignal.timeout(15000),
    });
    const snap = await r.json().catch(()=>null);
    if (!r.ok || !snap?.token) {
      await db(`kas_pending?id=eq.${pending[0].id}`, {method:'PATCH',body:JSON.stringify({status:'gagal'})});
      throw new Error('Midtrans gagal membuat transaksi');
    }
    await db(`kas_pending?id=eq.${pending[0].id}`,{method:'PATCH',body:JSON.stringify({snap_token:snap.token})});
    return jawab({ok:true,order_id:orderId,kas_pending_id:pending[0].id,snap_token:snap.token,jumlah:10000,driver_name:driver.name});
  } catch(err) {
    console.error('create-dokumen-payment',err);
    return jawab({ok:false,error:'Gagal menyiapkan pembayaran donasi. Coba lagi.'},500);
  }
});
