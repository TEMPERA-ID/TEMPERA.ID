// Edge Function: driver-auth  (72_driver-auth.ts) -- masuk dashboard mitra (mitra.html)
// Aksi (POST JSON {aksi, ...}):
//   kirim_kode {kode, wa, tujuan:'daftar'|'lupa'}  -> kirim kode 6 angka ke WA driver (harus cocok dengan nomor terdaftar)
//   verifikasi {kode, otp, pin}                      -> cek kode, simpan PIN baru, keluarkan semua HP lain, kembalikan token
//   masuk      {kode, pin}                            -> kembalikan token (30 hari)
//   ganti_pin  {token, pin_lama, pin_baru}            -> PIN baru, HP lain keluar, kembalikan token baru
//   keluar     {token}
// Keamanan: PIN disimpan sebagai hash PBKDF2 (garam acak); kode WA disimpan sebagai HMAC; token hanya hash-nya.
// Salah PIN 5x -> terkunci 15 menit. Kode WA: berlaku 10 menit, 5x salah hangus, kirim ulang tiap 60 dtk, maks 5/hari.
// Pesan galat sengaja umum ("Kode ID atau ... tidak cocok") supaya orang luar tidak bisa menebak kode ID mana yang ada.

const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const FONNTE_TOKEN = Deno.env.get('FONNTE_TOKEN') ?? '';

const SESI_HARI = 30, MAKS_SALAH_PIN = 5, KUNCI_MENIT = 15;
const OTP_MENIT = 10, OTP_MAKS_COBA = 5, OTP_JEDA_DETIK = 60, OTP_MAKS_HARIAN = 5;
const PBKDF2_ULANG = 100000;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const jawab = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const gagal = (pesan: string, status = 400, extra: Record<string, unknown> = {}) => jawab({ ok: false, error: pesan, ...extra }, status);

function db(path: string, init: RequestInit = {}) {
  return fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
}
async function dbJson(path: string, init: RequestInit = {}) {
  const r = await db(path, init);
  if (!r.ok) throw new Error(`db ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const acak = (n: number) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); };
async function sha256(s: string) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function hmac(s: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(SB_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
}
async function pbkdf2(pin: string, garam: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(garam), iterations: PBKDF2_ULANG }, k, 256));
}
function samaAman(a: string, b: string) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }

export function normKode(v: unknown) {
  const s = String(v ?? '').toUpperCase().replace(/\s+/g, '');
  const m = /^([A-Z]{2,5})-?(\d{1,4})$/.exec(s);
  return m ? `${m[1]}-${m[2].padStart(3, '0')}` : '';
}
export function normWA(v: unknown) {
  const raw = String(v ?? '').trim();
  let x = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return x;
  if (x.startsWith('01')) return '60' + x.slice(1);
  if (x.startsWith('0')) return '62' + x.slice(1);
  if (x.startsWith('8')) return '62' + x;
  return x;
}
export function pinLemah(pin: string, wa: string) {
  if (!/^\d{6}$/.test(pin)) return 'PIN harus 6 angka.';
  if (/^(\d)\1{5}$/.test(pin)) return 'PIN terlalu mudah ditebak (angka sama semua).';
  const naik = '01234567890', turun = '09876543210';
  if (naik.includes(pin) || turun.includes(pin)) return 'PIN terlalu mudah ditebak (angka berurutan).';
  if (['123123', '121212', '112233', '101010', '111222', '000123', '159753', '147258', '852456', '696969', '131313', '212121', '232323', '456456', '789789', '010203'].includes(pin)) return 'PIN terlalu mudah ditebak.';
  if (/^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return 'PIN terlalu mudah ditebak (pola berulang).';
  if (wa && wa.endsWith(pin)) return 'PIN tidak boleh sama dengan akhir nomor WA.';
  return '';
}

async function cariDriver(kode: string) {
  if (!kode) return null;
  const rows = await dbJson(`drivers?select=slug,name,phone,is_active,driver_code&driver_code=eq.${encodeURIComponent(kode)}&limit=1`);
  const d = Array.isArray(rows) ? rows[0] : null;
  return d && d.is_active !== false ? d : null;
}
async function ambilAuth(slug: string) {
  const rows = await dbJson(`driver_auth?select=*&driver_slug=eq.${encodeURIComponent(slug)}&limit=1`);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
async function simpanAuth(slug: string, data: Record<string, unknown>) {
  await dbJson('driver_auth?on_conflict=driver_slug', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ driver_slug: slug, ...data }) });
}
async function buatSesi(slug: string, versi: number) {
  const token = acak(32);
  await dbJson('driver_sessions', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
    driver_slug: slug, token_hash: await sha256(token), session_version: versi,
    expires_at: new Date(Date.now() + SESI_HARI * 86400000).toISOString(), last_seen_at: new Date().toISOString(),
  }) });
  return token;
}
export async function sesiDariToken(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const rows = await dbJson(`driver_sessions?select=id,driver_slug,session_version,expires_at&token_hash=eq.${await sha256(token)}&limit=1`);
  const s = Array.isArray(rows) ? rows[0] : null;
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  const a = await ambilAuth(s.driver_slug);
  if (!a || !a.pin_hash || a.session_version !== s.session_version) return null;
  const d = await dbJson(`drivers?select=slug,is_active&slug=eq.${encodeURIComponent(s.driver_slug)}&limit=1`);
  if (!Array.isArray(d) || !d[0] || d[0].is_active === false) return null;
  return { ...s, auth: a };
}
async function kirimWA(target: string, pesan: string) {
  try {
    const fd = new FormData(); fd.append('target', target); fd.append('message', pesan); fd.append('countryCode', '62');
    const r = await fetch('https://api.fonnte.com/send', { method: 'POST', headers: { Authorization: FONNTE_TOKEN }, body: fd, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    return r.ok && (!j || j.status !== false);
  } catch (_e) { return false; }
}
const TIDAK_COCOK_WA = 'Kode ID atau nomor WA tidak cocok dengan data kami. Periksa lagi, atau hubungi admin.';
const TIDAK_COCOK_PIN = 'Kode ID atau PIN salah.';

async function kirimKode(b: Record<string, unknown>) {
  const tujuan = b.tujuan === 'lupa' ? 'lupa' : 'daftar';
  const d = await cariDriver(normKode(b.kode));
  const wa = normWA(b.wa);
  if (!d || !wa || normWA(d.phone) !== wa) return gagal(TIDAK_COCOK_WA);
  const a = await ambilAuth(d.slug);
  const aktif = !!(a && a.pin_hash);
  if (tujuan === 'daftar' && aktif) return gagal('Akun ini sudah aktif. Silakan Masuk, atau pakai "Lupa PIN".', 409);
  if (tujuan === 'lupa' && !aktif) return gagal('Akun ini belum aktif. Silakan Daftar dulu.', 409);

  const lama = (await dbJson(`driver_otp?select=*&driver_slug=eq.${encodeURIComponent(d.slug)}&limit=1`))?.[0] ?? null;
  const now = Date.now();
  let hitung = 1, awal = new Date(now).toISOString();
  if (lama) {
    const jeda = (now - Date.parse(lama.sent_at)) / 1000;
    if (jeda < OTP_JEDA_DETIK) return gagal(`Tunggu ${Math.ceil(OTP_JEDA_DETIK - jeda)} detik sebelum meminta kode lagi.`, 429);
    if (now - Date.parse(lama.window_start) < 86400000) {
      if (lama.sent_count >= OTP_MAKS_HARIAN) return gagal('Terlalu sering meminta kode hari ini. Coba lagi besok atau hubungi admin.', 429);
      hitung = lama.sent_count + 1; awal = lama.window_start;
    }
  }
  const kode = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const terkirim = await kirimWA(wa, `Kode verifikasi Mitra Tempera: *${kode}*\nBerlaku ${OTP_MENIT} menit.\n\nJangan berikan kode ini kepada siapa pun, termasuk yang mengaku admin.`);
  if (!terkirim) return gagal('Kode gagal dikirim ke WhatsApp. Coba lagi sebentar lagi, atau hubungi admin.', 502);
  await dbJson('driver_otp?on_conflict=driver_slug', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({
    driver_slug: d.slug, purpose: tujuan, code_hash: await hmac(`${d.slug}:${kode}`), expires_at: new Date(now + OTP_MENIT * 60000).toISOString(),
    attempts: 0, sent_at: new Date(now).toISOString(), sent_count: hitung, window_start: awal,
  }) });
  return jawab({ ok: true, pesan: `Kode dikirim ke WhatsApp ${wa.slice(0, 4)}••••${wa.slice(-3)}.` });
}

async function verifikasi(b: Record<string, unknown>) {
  const d = await cariDriver(normKode(b.kode));
  if (!d) return gagal('Kode verifikasi salah atau sudah kedaluwarsa. Minta kode baru.');
  const o = (await dbJson(`driver_otp?select=*&driver_slug=eq.${encodeURIComponent(d.slug)}&limit=1`))?.[0] ?? null;
  if (!o || Date.parse(o.expires_at) <= Date.now() || o.attempts >= OTP_MAKS_COBA) return gagal('Kode verifikasi salah atau sudah kedaluwarsa. Minta kode baru.');
  const benar = samaAman(await hmac(`${d.slug}:${String(b.otp ?? '').trim()}`), o.code_hash);
  if (!benar) {
    await dbJson(`driver_otp?driver_slug=eq.${encodeURIComponent(d.slug)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ attempts: o.attempts + 1 }) });
    const sisa = OTP_MAKS_COBA - o.attempts - 1;
    return gagal(sisa > 0 ? `Kode verifikasi salah. Sisa ${sisa} kali percobaan.` : 'Kode verifikasi salah 5 kali dan sudah hangus. Minta kode baru.');
  }
  const pin = String(b.pin ?? '');
  const lemah = pinLemah(pin, normWA(d.phone));
  if (lemah) return gagal(lemah);   // kode belum dipakai: driver cukup ganti PIN lalu kirim lagi
  const a = await ambilAuth(d.slug);
  const versi = (a?.session_version ?? 0) + 1;   // semua HP lain otomatis keluar
  const garam = acak(16);
  await simpanAuth(d.slug, { pin_hash: await pbkdf2(pin, garam), pin_salt: garam, pin_set_at: new Date().toISOString(),
    activated_at: a?.activated_at ?? new Date().toISOString(), failed_count: 0, locked_until: null, session_version: versi });
  await db(`driver_otp?driver_slug=eq.${encodeURIComponent(d.slug)}`, { method: 'DELETE' });
  await db(`driver_sessions?driver_slug=eq.${encodeURIComponent(d.slug)}`, { method: 'DELETE' });
  return jawab({ ok: true, token: await buatSesi(d.slug, versi), nama: d.name });
}

// Cek PIN dengan hitungan salah & kunci. Hasil: 'ok' | Response galat
async function cekPin(slug: string, a: Record<string, any>, pin: string, pesanSalah: string) {
  if (a.locked_until && Date.parse(a.locked_until) > Date.now()) {
    const menit = Math.ceil((Date.parse(a.locked_until) - Date.now()) / 60000);
    return gagal(`Terlalu banyak salah. Coba lagi dalam ${menit} menit, atau pakai "Lupa PIN".`, 423);
  }
  if (/^\d{6}$/.test(pin) && samaAman(await pbkdf2(pin, a.pin_salt), a.pin_hash)) {
    if (a.failed_count || a.locked_until) await simpanAuth(slug, { failed_count: 0, locked_until: null });
    return 'ok';
  }
  const salah = (a.failed_count || 0) + 1;
  if (salah >= MAKS_SALAH_PIN) {
    await simpanAuth(slug, { failed_count: 0, locked_until: new Date(Date.now() + KUNCI_MENIT * 60000).toISOString() });
    return gagal(`Salah ${MAKS_SALAH_PIN} kali. Akun dikunci ${KUNCI_MENIT} menit.`, 423);
  }
  await simpanAuth(slug, { failed_count: salah });
  return gagal(`${pesanSalah} Sisa ${MAKS_SALAH_PIN - salah} kali percobaan.`, 401);
}

async function masuk(b: Record<string, unknown>) {
  const d = await cariDriver(normKode(b.kode));
  const a = d ? await ambilAuth(d.slug) : null;
  if (!d || !a || !a.pin_hash) return gagal(TIDAK_COCOK_PIN + ' Belum punya akun? Pilih "Daftar".', 401);
  const hasil = await cekPin(d.slug, a, String(b.pin ?? ''), TIDAK_COCOK_PIN);
  if (hasil !== 'ok') return hasil;
  return jawab({ ok: true, token: await buatSesi(d.slug, a.session_version), nama: d.name });
}

async function gantiPin(b: Record<string, unknown>) {
  const s = await sesiDariToken(b.token);
  if (!s) return gagal('Sesi berakhir. Silakan masuk lagi.', 401);
  const hasil = await cekPin(s.driver_slug, s.auth, String(b.pin_lama ?? ''), 'PIN lama salah.');
  if (hasil !== 'ok') return hasil;
  const d = (await dbJson(`drivers?select=phone&slug=eq.${encodeURIComponent(s.driver_slug)}&limit=1`))?.[0];
  const baru = String(b.pin_baru ?? '');
  const lemah = pinLemah(baru, normWA(d?.phone));
  if (lemah) return gagal(lemah);
  if (baru === b.pin_lama) return gagal('PIN baru harus berbeda dari PIN lama.');
  const versi = s.auth.session_version + 1, garam = acak(16);
  await simpanAuth(s.driver_slug, { pin_hash: await pbkdf2(baru, garam), pin_salt: garam, pin_set_at: new Date().toISOString(), failed_count: 0, locked_until: null, session_version: versi });
  await db(`driver_sessions?driver_slug=eq.${encodeURIComponent(s.driver_slug)}`, { method: 'DELETE' });
  return jawab({ ok: true, token: await buatSesi(s.driver_slug, versi) });
}

async function keluar(b: Record<string, unknown>) {
  if (typeof b.token === 'string' && /^[0-9a-f]{64}$/.test(b.token)) {
    await db(`driver_sessions?token_hash=eq.${await sha256(b.token)}`, { method: 'DELETE' });
  }
  return jawab({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return gagal('Metode tidak didukung', 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch (_e) { return gagal('Permintaan tidak valid'); }
  try {
    switch (b?.aksi) {
      case 'kirim_kode': return await kirimKode(b);
      case 'verifikasi': return await verifikasi(b);
      case 'masuk': return await masuk(b);
      case 'ganti_pin': return await gantiPin(b);
      case 'keluar': return await keluar(b);
      default: return gagal('Aksi tidak dikenal');
    }
  } catch (e) {
    console.error('driver-auth error', e);
    return gagal('Terjadi gangguan di server. Coba lagi sebentar lagi.', 500);
  }
});
