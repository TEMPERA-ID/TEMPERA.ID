// Edge Function: driver-foto -- foto tugas driver (halaman mitra)
// POST {token, aksi:'status'}  -> trip yang boleh difoto + jumlah foto + jam server
// POST {token, aksi:'unggah', order_id, foto:'data:image/jpeg;base64,...', foto_bersih, lokasi, lat, lng, akurasi, jam_hp}
// Aturan (server yang memutuskan, bukan HP):
//  - hanya driver yang DITUGASKAN (assigned_driver) pada pesanan berbayar (dp_paid/paid/confirmed)
//  - hanya dalam jendela: 1 jam sebelum jam jemput s.d. (jam jemput + durasi paket + 1 jam)
//    durasi dari nama armada ("12 Jam"); bila tidak terbaca = 12 jam; jam jemput tak terbaca = seluruh hari trip
//  - maksimal 5 foto per pesanan (dijaga unique(order_id, nomor) di database)
//  - jam di HP harus selisih <= 10 menit dari jam server; jam resmi = diambil_pada (server)
// Foto disimpan di bucket privat 'trip-foto' (<id pesanan>/<nomor>.jpg; salinan bersih <nomor>_bersih.jpg).
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const jawab = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const e = encodeURIComponent;
const BAYAR = ['dp_paid', 'paid', 'confirmed'];
const MAKS_FOTO = 5, SEBELUM_MS = 3600000, SESUDAH_MS = 3600000, TOLERANSI_JAM_HP_MS = 10 * 60000, MAKS_BYTE = 700000;

async function dbJson(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
  if (!r.ok) throw new Error(`db ${r.status} ${path.split('?')[0]}: ${await r.text()}`);
  return r.json();
}
async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// sama dengan driver-dashboard
async function sesi(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const s = (await dbJson(`driver_sessions?select=id,driver_slug,session_version,expires_at&token_hash=eq.${await sha256(token)}&limit=1`))[0];
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  const a = (await dbJson(`driver_auth?select=pin_hash,session_version&driver_slug=eq.${e(s.driver_slug)}&limit=1`))[0];
  if (!a || !a.pin_hash || a.session_version !== s.session_version) return null;
  const d = (await dbJson(`drivers?select=slug,name,is_active&slug=eq.${e(s.driver_slug)}&limit=1`))[0];
  if (!d || d.is_active === false) return null;
  return d;
}

// jendela foto sebuah pesanan (ms epoch)
function jendela(o: any) {
  const tgl = String(o.trip_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) return null;
  const hari0 = Date.parse(`${tgl}T00:00:00+07:00`);
  const m = /^(\d{1,2})[.:](\d{2})/.exec(String(o.trip_time || '').trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return { mulai: hari0, selesai: hari0 + 86400000 };
  const jemput = hari0 + (+m[1]) * 3600000 + (+m[2]) * 60000;
  let dur = 12;
  const d = /(\d{1,2})\s*jam/i.exec(String(o.fleet_name || ''));
  if (d && +d[1] >= 1 && +d[1] <= 48) dur = +d[1];
  return { mulai: jemput - SEBELUM_MS, selesai: jemput + dur * 3600000 + SESUDAH_MS };
}
const iso = (ms: number) => new Date(ms).toISOString();

async function ambilPesanan(slug: string, order_id: string) {
  const r = await dbJson(`orders?select=id,order_id,status,trip_date,trip_time,fleet_name,assigned_driver&order_id=eq.${e(order_id)}&limit=1`);
  const o = r[0];
  if (!o || o.assigned_driver !== slug || !BAYAR.includes(o.status)) return null;
  return o;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jawab({ ok: false, error: 'Metode tidak didukung' }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    const d = await sesi(b?.token);
    if (!d) return jawab({ ok: false, error: 'Sesi berakhir. Silakan masuk lagi.', keluar: true }, 401);
    const slug = e(d.slug);
    const sekarang = Date.now();

    if (b.aksi === 'status') {
      const dari = new Date(sekarang + 7 * 3600000 - 2 * 86400000).toISOString().slice(0, 10);
      const sampai = new Date(sekarang + 7 * 3600000 + 86400000).toISOString().slice(0, 10);
      const psn = await dbJson(`orders?select=id,order_id,trip_date,trip_time,fleet_name&assigned_driver=eq.${slug}&status=in.(${BAYAR.join(',')})&trip_date=gte.${dari}&trip_date=lte.${sampai}&limit=20`);
      const ids = psn.map((o: any) => o.id);
      const foto = ids.length ? await dbJson(`trip_foto?select=order_id&order_id=in.(${ids.join(',')})`) : [];
      const hitung: Record<string, number> = {};
      foto.forEach((f: any) => { hitung[f.order_id] = (hitung[f.order_id] || 0) + 1; });
      return jawab({
        ok: true, sekarang: iso(sekarang), maks: MAKS_FOTO,
        trip: psn.map((o: any) => {
          const j = jendela(o);
          const n = hitung[o.id] || 0;
          return { order_id: o.order_id, jumlah: n, buka: !!j && sekarang >= j.mulai && sekarang <= j.selesai && n < MAKS_FOTO, mulai: j ? iso(j.mulai) : null, selesai: j ? iso(j.selesai) : null };
        }),
      });
    }

    if (b.aksi === 'unggah') {
      const o = await ambilPesanan(d.slug, String(b.order_id || ''));
      if (!o) return jawab({ ok: false, error: 'Pesanan ini bukan tugasmu atau belum berbayar.' }, 403);
      const j = jendela(o);
      if (!j || sekarang < j.mulai || sekarang > j.selesai) return jawab({ ok: false, error: 'Di luar jam tugas. Foto hanya bisa diambil 1 jam sebelum jemput sampai 1 jam setelah selesai.' }, 403);
      const jamHp = Date.parse(String(b.jam_hp || ''));
      if (!Number.isFinite(jamHp) || Math.abs(jamHp - sekarang) > TOLERANSI_JAM_HP_MS) return jawab({ ok: false, error: 'Jam di HP tidak sesuai. Aktifkan jam otomatis di pengaturan HP, lalu coba lagi.' }, 400);
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.foto || ''));
      if (!m) return jawab({ ok: false, error: 'Format foto tidak valid.' }, 400);
      let bin: Uint8Array;
      try { bin = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)); } catch { return jawab({ ok: false, error: 'Foto rusak.' }, 400); }
      if (bin.length > MAKS_BYTE || bin.length < 2000 || bin[0] !== 0xff || bin[1] !== 0xd8) return jawab({ ok: false, error: 'Foto tidak valid atau terlalu besar.' }, 400);
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const lokasi = String(b.lokasi || '').slice(0, 250) || null;
      const kode = /^[A-Z0-9]{12}$/.test(String(b.kode || '')) ? String(b.kode) : null;   // Kode Foto yang tercetak di stempel

      const mb = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.foto_bersih || ''));
      let binB: Uint8Array | null = null;
      if (mb) { try { const t = Uint8Array.from(atob(mb[1]), (c) => c.charCodeAt(0)); if (t.length <= 600000 && t.length > 2000 && t[0] === 0xff && t[1] === 0xd8) binB = t; } catch { /* abaikan */ } }

      // ambil nomor kosong 1..5; unique(order_id, nomor) menjaga batas saat dua unggahan bersamaan
      let baris: any = null;
      for (let n = 1; n <= MAKS_FOTO && !baris; n++) {
        const r = await fetch(`${SB_URL}/rest/v1/trip_foto`, {
          method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({ order_id: o.id, nomor: n, driver_slug: d.slug, path: `${o.id}/${n}.jpg`, lokasi, kode, lat: num(b.lat), lng: num(b.lng), akurasi: num(b.akurasi) }),
        });
        if (r.ok) baris = (await r.json())[0];
        else if (r.status !== 409) throw new Error(`insert foto ${r.status}: ${await r.text()}`);
      }
      if (!baris) return jawab({ ok: false, error: `Foto sudah ${MAKS_FOTO} untuk pesanan ini.` }, 409);
      const up = await fetch(`${SB_URL}/storage/v1/object/trip-foto/${baris.path}`, {
        method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, body: bin,
      });
      if (!up.ok) {
        console.error('upload foto gagal', up.status, await up.text());
        await fetch(`${SB_URL}/rest/v1/trip_foto?id=eq.${baris.id}`, { method: 'DELETE', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
        return jawab({ ok: false, error: 'Foto gagal disimpan. Coba lagi.' }, 500);
      }
      if (binB) { // salinan bersih: gagal tidak membatalkan foto bukti
        const pb = `${o.id}/${baris.nomor}_bersih.jpg`;
        const ub = await fetch(`${SB_URL}/storage/v1/object/trip-foto/${pb}`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, body: binB });
        if (ub.ok) await fetch(`${SB_URL}/rest/v1/trip_foto?id=eq.${baris.id}`, { method: 'PATCH', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ bersih_path: pb, galeri_status: 'menunggu' }) });
        else console.error('upload bersih gagal', ub.status, await ub.text());
      }
      return jawab({ ok: true, nomor: baris.nomor });
    }
    return jawab({ ok: false, error: 'Aksi tidak dikenal.' }, 400);
  } catch (err) {
    console.error('driver-foto error', err);
    return jawab({ ok: false, error: 'Terjadi gangguan di server. Coba lagi sebentar lagi.' }, 500);
  }
});
