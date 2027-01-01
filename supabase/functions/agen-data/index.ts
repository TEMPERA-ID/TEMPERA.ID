// Edge Function: agen-data -- data baca-saja untuk agent grup WhatsApp TEMPERA.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const ok = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
Deno.serve(async (req) => {
  try {
    const kunci = (Deno.env.get('AGEN_DATA_KEY') ?? '').trim();
    if (!kunci || (req.headers.get('x-agen-key') ?? '') !== kunci) return ok({ ok: false, error: 'tidak berwenang' }, 401);
    const url = new URL(req.url), aksi = url.searchParams.get('aksi') ?? 'kas', bulan = url.searchParams.get('bulan'), jenis = url.searchParams.get('jenis');
    const supaUrl = Deno.env.get('SUPABASE_URL')!, serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const sb = createClient(supaUrl, serviceKey, { auth: { persistSession: false } });
    const wib = (ms = 0) => new Date(Date.now() + 7 * 3600000 + ms * 86400000).toISOString().slice(0, 10);
    const galat = (m: string) => ok({ ok: false, error: m }, 500);
    // Operasi antrean laporan kas memakai koneksi service_role internal yang sama dengan data kas.
    if (aksi === 'kas_laporan_buat_job') {
      if (req.method !== 'POST') return ok({ok:false,error:'method tidak diizinkan'},405);
      const b = await req.json().catch(() => null);
      if (!b || typeof b.p_group_id !== 'string' || typeof b.p_requester !== 'string' || !b.p_snapshot || !Array.isArray(b.p_messages) || !b.p_messages.length) return ok({ok:false,error:'payload antrean tidak valid'},400);
      const {data,error} = await sb.rpc('kas_laporan_buat_job', {p_group_id:b.p_group_id,p_requester:b.p_requester,p_snapshot:b.p_snapshot,p_messages:b.p_messages});
      if(error) return galat('kas_laporan_buat_job: '+error.message);
      return ok(data);
    }
    if (aksi === 'kas_laporan_ambil_pesan') {
      if (req.method !== 'POST') return ok({ok:false,error:'method tidak diizinkan'},405);
      const {data,error} = await sb.rpc('kas_laporan_ambil_pesan');
      if(error) return galat('kas_laporan_ambil_pesan: '+error.message);
      return ok(data ?? []);
    }
    if (aksi === 'kas_laporan_selesai_pesan') {
      if (req.method !== 'POST') return ok({ok:false,error:'method tidak diizinkan'},405);
      const b = await req.json().catch(() => null);
      if (!b || !Number.isInteger(Number(b.p_id)) || typeof b.p_ok !== 'boolean') return ok({ok:false,error:'payload penyelesaian tidak valid'},400);
      const {data,error} = await sb.rpc('kas_laporan_selesai_pesan', {p_id:Number(b.p_id),p_ok:b.p_ok,p_error:b.p_error==null?null:String(b.p_error)});
      if(error) return galat('kas_laporan_selesai_pesan: '+error.message);
      return ok(data ?? {ok:true});
    }

    // Secret API key baru bukan JWT. Untuk REST gunakan apikey saja agar gateway memilih service_role.
    async function bacaRest<T>(tabel: string, pilih: string, urut?: string): Promise<T[]> {
      const u = new URL('/rest/v1/' + tabel, supaUrl); u.searchParams.set('select', pilih); if (urut) u.searchParams.set('order', urut);
      const r = await fetch(u, { headers: { apikey: serviceKey, Accept: 'application/json' } });
      const body = await r.text(); if (!r.ok) throw new Error(tabel + ': HTTP ' + r.status + ' ' + body.slice(0, 300));
      return JSON.parse(body) as T[];
    }
    async function dataKas() {
      const [kr, ir, khusus] = await Promise.all([
        sb.from('kas_transaksi').select('id,tanggal,jenis,jumlah,keterangan,driver_slug,kas_pending_id').order('tanggal', { ascending: true }),
        bacaRest<any>('iuran_khusus','id,judul'),
        bacaRest<any>('iuran_khusus_bayar','iuran_id,jumlah,tanggal,kas_pending_id,keterangan')
      ]);
      if (kr.error) throw new Error('kas_transaksi: ' + kr.error.message);
      const transaksi = (kr.data ?? []) as any[];
      const idKas = new Set(transaksi.filter((x) => x.kas_pending_id).map((x) => String(x.kas_pending_id)));
      return { transaksi, khusus: khusus.filter((x) => !x.kas_pending_id || !idKas.has(String(x.kas_pending_id))) };
    }
    if (aksi === 'rincian') {
      const tipe = String(jenis || '').toLowerCase();
      if (!['pemasukan','pengeluaran'].includes(tipe)) return ok({ok:false,error:'jenis rincian tidak valid'},400);
      let q=sb.from('kas_transaksi').select('tanggal,jenis,jumlah,keterangan').order('tanggal',{ascending:true}).limit(500);
      if (bulan && /^\d{4}-\d{2}$/.test(bulan)) { const [y,m]=bulan.split('-').map(Number); q=q.gte('tanggal',bulan+'-01').lt('tanggal',m===12?(y+1)+'-01-01':y+'-'+String(m+1).padStart(2,'0')+'-01'); }
      const {data,error}=await q; if(error)return galat('rincian kas: '+error.message);
      const transaksi=((data??[]) as any[]).filter(x=>tipe==='pengeluaran'?Number(x.jumlah)<0:Number(x.jumlah)>0);
      return ok({ok:true,jenis:tipe,bulan:bulan&&/^\d{4}-\d{2}$/.test(bulan)?bulan:null,transaksi:transaksi.map(x=>({tanggal:String(x.tanggal),jenis:String(x.jenis||''),jumlah:Math.abs(Number(x.jumlah)||0),keterangan:String(x.keterangan||'Tanpa keterangan')}))});
    }
    if (aksi==='saldo'||aksi==='laporan') {
      const {transaksi,khusus}=await dataKas(); const saldo=transaksi.reduce((t,x)=>t+(Number(x.jumlah)||0),0)+khusus.reduce((t,x)=>t+(Number(x.jumlah)||0),0);
      const terakhir=[...transaksi.map(x=>String(x.tanggal)),...khusus.map(x=>String(x.tanggal))].sort().at(-1)??null;
      if(aksi==='saldo')return ok({ok:true,saldo,transaksi:transaksi.length+khusus.length,terakhir});
      const rentang=bulan&&/^\d{4}-\d{2}$/.test(bulan)?bulan:null,per:Record<string,any>={};
      const ambil=(tanggal:string)=>{const b=String(tanggal||'').slice(0,7);if(!/^\d{4}-\d{2}$/.test(b)||rentang&&b!==rentang)return null;return per[b]??={iuran_kas:0,iuran_khusus:0,komisi_admin:0,pemasukan_lain:0,pengeluaran:0};};
      for(const x of transaksi){const p=ambil(x.tanggal);if(!p)continue;const n=Number(x.jumlah)||0;if(n<0)p.pengeluaran+=Math.abs(n);else if(x.jenis==='setoran_driver')p.iuran_kas+=n;else if(x.jenis==='komisi_admin')p.komisi_admin+=n;else if(n>0)p.pemasukan_lain+=n;}
      for(const x of khusus){const p=ambil(x.tanggal);if(p)p.iuran_khusus+=Number(x.jumlah)||0;}
      const keys=Object.keys(per).sort();for(const b of keys){const p=per[b];p.total_pemasukan=p.iuran_kas+p.iuran_khusus+p.komisi_admin+p.pemasukan_lain;p.surplus_defisit=p.total_pemasukan-p.pengeluaran;}
      const total=keys.reduce((a,b)=>{for(const k of ['iuran_kas','iuran_khusus','komisi_admin','pemasukan_lain','pengeluaran','total_pemasukan','surplus_defisit'])a[k]=(a[k]||0)+per[b][k];return a;},{} as Record<string,number>);
      if (aksi==='laporan') {
        const [pj,ci,dr,portal,siteRow]=await Promise.all([
          sb.from('kas_pinjaman').select('id,driver_slug,jumlah,tanggal,keterangan').order('tanggal',{ascending:true}).order('created_at',{ascending:true}).limit(10000),
          sb.from('kas_pinjaman_cicilan').select('pinjaman_id,jumlah,tanggal').limit(10000),
          sb.from('drivers').select('slug,name,driver_code').limit(10000),
          sb.from('driver_portal').select('driver_slug,token').limit(10000),
          sb.from('app_settings').select('value').eq('key','site_url').maybeSingle()
        ]);
        const e=pj.error||ci.error||dr.error||portal.error||siteRow.error;if(e)return galat('data pinjaman/link pembayaran: '+e.message);
        const nama:Record<string,any>={};for(const x of (dr.data??[]) as any[])nama[x.slug]=x;
        const tokenBySlug:Record<string,string>={};for(const x of (portal.data??[]) as any[])tokenBySlug[x.driver_slug]=String(x.token||'');
        const site=String(siteRow.data?.value||'https://tempera.id').replace(/\/+$/,'');
        const linkKas=(slug:string)=>tokenBySlug[slug]?site+'/kas-bayar.html?t='+encodeURIComponent(tokenBySlug[slug])+'&bayar=tunggakan':null;
        const bayar:Record<string,number>={};
        for(const x of (ci.data??[]) as any[])bayar[String(x.pinjaman_id)]=(bayar[String(x.pinjaman_id)]||0)+(Number(x.jumlah)||0);
        const daftar=((pj.data??[]) as any[]).map(x=>({id:x.id,driver_slug:x.driver_slug,nama:nama[x.driver_slug]?.name||x.driver_slug,kode:nama[x.driver_slug]?.driver_code||'',tanggal:x.tanggal,jumlah:Number(x.jumlah)||0,terbayar:bayar[String(x.id)]||0,sisa:Math.max(0,(Number(x.jumlah)||0)-(bayar[String(x.id)]||0)),keterangan:x.keterangan||'',link_bayar:tokenBySlug[x.driver_slug]?site+'/kas-bayar.html?t='+encodeURIComponent(tokenBySlug[x.driver_slug])+'&pinjaman='+encodeURIComponent(String(x.id)):null}));
        const pinjaman={jumlah_peminjam:daftar.length,total:daftar.reduce((a,x)=>a+x.jumlah,0),terbayar:daftar.reduce((a,x)=>a+x.terbayar,0),sisa:daftar.reduce((a,x)=>a+x.sisa,0),daftar:[...daftar].sort((a,b)=>String(a.nama).localeCompare(String(b.nama),'id'))};
        // Teks kanonis disusun di server dari seluruh baris, bukan diringkas ulang oleh model.
        const rp=(n:number)=>'Rp'+Math.round(Number(n)||0).toLocaleString('id-ID');
        pinjaman['teks_lengkap']=[
          '*RIWAYAT PINJAMAN ANGGOTA*',
          ...pinjaman.daftar.flatMap((x:any)=>[
            '',
            '👤 *'+x.nama+'*',
            '🆔 '+(x.kode||x.driver_slug),
            '💰 Jumlah pinjaman: '+rp(x.jumlah),
            '📅 Tanggal pencairan: '+String(x.tanggal||'-').split('-').reverse().join('-'),
            '📋 *RIWAYAT CICILAN*',
            x.terbayar>0?'Total cicilan tercatat: '+rp(x.terbayar):'Belum ada pembayaran cicilan.',
            '💵 Total dibayar: '+rp(x.terbayar),
            '⚠️ Sisa pinjaman: '+rp(x.sisa),
            '🔗 Link pembayaran cicilan: '+(x.link_bayar||'Link belum tersedia')
          ])
        ].join('\\n');
        const [anggotaKas, anggotaData] = await Promise.all([
          sb.rpc('rekap_iuran', {p_slug:null}),
          sb.from('drivers').select('slug,name,driver_code')
        ]);
        if (anggotaKas.error || anggotaData.error) return galat('rincian status iuran: '+(anggotaKas.error||anggotaData.error).message);
        const anggotaNama:Record<string,any>={};
        for (const x of (anggotaData.data??[]) as any[]) anggotaNama[x.slug]=x;
        const iuran_bulanan=((anggotaKas.data??[]) as any[]).filter(x=>!rentang || String(x.bulan).slice(0,7)===rentang).map(x=>({
          bulan:String(x.bulan),nama:String(x.nama||''),kode:String(x.kode||''),driver_slug:String(x.driver_slug||''),tagihan:Number(x.tagihan)||0,terbayar:Number(x.terbayar)||0,
          sisa:Math.max(0,(Number(x.tagihan)||0)-(Number(x.terbayar)||0)),link_bayar_kas:linkKas(String(x.driver_slug||''))
        }));
        const transaksi_detail=transaksi.map(x=>({
          tanggal:String(x.tanggal),jenis:String(x.jenis||''),jumlah:Number(x.jumlah)||0,
          nama:anggotaNama[x.driver_slug]?.name||'',kode:anggotaNama[x.driver_slug]?.driver_code||'',
          keterangan:String(x.keterangan||'Tanpa keterangan')
        })).sort((a,b)=>(a.tanggal).localeCompare(b.tanggal));
        return ok({ok:true,bulan:rentang,saldo,total,per_bulan:keys.map(b=>({bulan:b,...per[b]})),pinjaman,transaksi_detail,iuran_bulanan});
      }
      return ok({ok:true,bulan:rentang,saldo,total,per_bulan:keys.map(b=>({bulan:b,...per[b]}))});
    }
    if(aksi==='driver'){const r=await sb.from('drivers').select('name,driver_code,is_active').order('driver_code');if(r.error)return galat('drivers: '+r.error.message);const d=(r.data??[]) as any[];return ok({ok:true,aktif:d.filter(x=>x.is_active!==false).map(x=>({nama:x.name,kode:x.driver_code})),nonaktif:d.filter(x=>x.is_active===false).map(x=>({nama:x.name,kode:x.driver_code}))});}
    if(aksi==='pesanan'||aksi==='tugas'){const S=['dp_paid','paid','confirmed'],r=await sb.from('orders').select('status,created_at,trip_date,trip_time,fleet_name,pax,assigned_driver,driver_slug,destinations').order('created_at',{ascending:false}).limit(600);if(r.error)return galat('orders: '+r.error.message);const o=(r.data??[]) as any[],hari=wib(),besok=wib(1),lusa=wib(2),slug=(x:any)=>x.assigned_driver||x.driver_slug||'';if(aksi==='pesanan'){const h=o.filter(x=>new Date(new Date(x.created_at).getTime()+7*3600000).toISOString().slice(0,10)===hari);return ok({ok:true,hari,baru_hari_ini:h.length,berbayar_hari_ini:h.filter(x=>[...S,'completed'].includes(x.status)).length,menunggu_bayar:o.filter(x=>x.status==='pending'&&String(x.trip_date)>=hari).length,perlu_driver:o.filter(x=>S.slice(0,2).includes(x.status)&&!slug(x)&&String(x.trip_date)>=hari).length,trip_hari_ini:o.filter(x=>String(x.trip_date)===hari&&S.includes(x.status)).length,trip_besok:o.filter(x=>String(x.trip_date)===besok&&S.includes(x.status)).length});}const dr=await sb.from('drivers').select('name,driver_code,slug');const nama:Record<string,string>={};for(const d of (dr.data??[]) as any[])nama[String(d.slug||String(d.driver_code).toLowerCase())]=d.name;const datar=(v:any):string[]=>v==null?[]:Array.isArray(v)?v.flatMap(datar):typeof v==='object'?Object.values(v).flatMap(datar):[String(v)];const tugas=o.filter(x=>S.includes(x.status)&&[hari,besok,lusa].includes(String(x.trip_date))).map(x=>({tanggal:String(x.trip_date),jam:x.trip_time||'',armada:x.fleet_name||'',pax:x.pax||null,driver:slug(x)?(nama[slug(x)]||slug(x)):null,tujuan:datar(x.destinations).join(', ').slice(0,80)})).sort((a,b)=>(a.tanggal+a.jam).localeCompare(b.tanggal+b.jam));return ok({ok:true,hari,besok,lusa,tugas});}
    if(aksi==='khusus'){const [i,p,b,d]=await Promise.all([sb.from('iuran_khusus').select('id,judul,status,batas').order('id',{ascending:false}),sb.from('iuran_khusus_peserta').select('iuran_id,driver_slug,nominal'),sb.from('iuran_khusus_bayar').select('iuran_id,driver_slug,jumlah,tanggal,keterangan').order('tanggal',{ascending:true}),sb.from('drivers').select('slug,name,driver_code')]);const e=i.error||p.error||b.error||d.error;if(e)return galat('iuran_khusus: '+e.message);const dr:Record<string,any>={};for(const x of (d.data??[]) as any[])dr[x.slug]=x;const judul:Record<string,string>={};for(const x of (i.data??[]) as any[])judul[String(x.id)]=x.judul;const pembayaran=((b.data??[]) as any[]).map(x=>({judul:judul[String(x.iuran_id)]||'Iuran khusus',nama:dr[x.driver_slug]?.name??x.driver_slug,tanggal:x.tanggal,jumlah:Number(x.jumlah)||0,keterangan:x.keterangan||''}));const iuran=((i.data??[]) as any[]).map(x=>({judul:x.judul,status:x.status,batas:x.batas,peserta:((p.data??[]) as any[]).filter(q=>q.iuran_id===x.id).map(q=>{const terbayar=((b.data??[]) as any[]).filter(y=>y.iuran_id===x.id&&y.driver_slug===q.driver_slug).reduce((t,y)=>t+(Number(y.jumlah)||0),0),nominal=Number(q.nominal)||0;return{nama:dr[q.driver_slug]?.name??q.driver_slug,kode:dr[q.driver_slug]?.driver_code??'',nominal,terbayar,sisa:Math.max(0,nominal-terbayar)};})}));return ok({ok:true,iuran,pembayaran});}
    if(aksi!=='kas')return ok({ok:false,error:'aksi tidak dikenal'},400);
    const r=await sb.rpc('rekap_iuran',{p_slug:null});if(r.error)return galat('rekap_iuran: '+r.error.message);const bi=new Date(Date.now()+7*3600000).toISOString().slice(0,7),per:Record<string,any>={};
    for(const x of (r.data??[]) as any[]){const b=String(x.bulan).slice(0,7),a=per[x.driver_slug]??={nama:x.nama,kode:x.kode,tagihan:0,terbayar:0,tunggakan:0,ditagih:false,bulan:{}};if(b<=bi)a.bulan[b]=[Number(x.tagihan)||0,Number(x.terbayar)||0];if(b===bi){a.tagihan=Number(x.tagihan)||0;a.terbayar=Number(x.terbayar)||0;a.ditagih=(Number(x.tagihan)||0)>0;}if(b<=bi)a.tunggakan+=Math.max(0,(Number(x.tagihan)||0)-(Number(x.terbayar)||0));}
    return ok({ok:true,bulan:bi,tarif_ada:((r.data??[]) as any[]).some(x=>(Number(x.tagihan)||0)>0),anggota:Object.values(per)});
  } catch(e){return ok({ok:false,error:String(e)},500);}
});
