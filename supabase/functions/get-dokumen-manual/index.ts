// Mengambil dokumen manual berdasarkan token rahasia. Tidak membuka data berdasarkan nomor dokumen.
const SB_URL=Deno.env.get('SUPABASE_URL')??'';
const SB_KEY=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')??'';
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type'};
const out=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...CORS,'Content-Type':'application/json','Cache-Control':'no-store'}});
async function db(path){const r=await fetch(`${SB_URL}/rest/v1/${path}`,{headers:{apikey:SB_KEY,Authorization:`Bearer ${SB_KEY}`}});if(!r.ok)throw new Error('db '+r.status);return r.json();}
const enc=new TextEncoder();
async function hmacHex(key,msg){const k=await crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);const s=await crypto.subtle.sign('HMAC',k,enc.encode(msg));return [...new Uint8Array(s)].map(x=>x.toString(16).padStart(2,'0')).join('');}
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
 try{
  const u=new URL(req.url),t=String(u.searchParams.get('t')||'').toLowerCase();
  if(!/^[a-f0-9]{32}$/.test(t))return out({ok:false,error:'Token dokumen tidak valid.'},400);
  const rows=await db(`manual_documents?select=jenis,nomor,token,status,data,revisi,dibuat_pada,driver_slug&token=eq.${t}&limit=1`);
  const d=rows[0];if(!d)return out({ok:false,error:'Dokumen tidak ditemukan.'},404);
  if(u.searchParams.get('mode')==='verify'){
   if(d.jenis!=='surat_jalan')return out({ok:false,error:'Token bukan surat jalan.'},400);
   const x=d.data||{},active=d.status==='aktif';
   const state=!active?'dibatalkan':String(x.trip_date||'')<today()?'lewat':'sah';
   return out({ok:true,state,verification:{sj_no:d.nomor,trip_date:x.trip_date,trip_time:x.trip_time,customer_name:x.customer_name,fleet_name:x.fleet_name,driver_name:x.driver_name,plate:x.plate}});
  }
  const [settings,drivers]=await Promise.all([
   db('app_settings?select=key,value&key=in.(company_name,company_tagline,company_address,company_contact,company_logo_url,site_url,invoice_footer,sj_signer_name,sj_signer_title,sj_stamp_url,sj_note)'),
   db(`drivers?select=is_active&slug=eq.${encodeURIComponent(d.driver_slug)}&limit=1`)
  ]);
  const s={};for(const x of settings)s[x.key]=x.value;
  const company={name:s.company_name||'Tempera',tagline:s.company_tagline||'',address:s.company_address||'',contact:s.company_contact||'',logo_url:s.company_logo_url||'',footer:s.invoice_footer||''};
  const site=String(s.site_url||'https://tempera.id').replace(/\/+$/,'');
  const x=d.data||{},active=d.status==='aktif';
  if(d.jenis==='invoice'){
   const paid=Number(x.paid_amount||0),total=Number(x.total||0);
   return out({ok:true,invoice:{invoice_no:d.nomor,order_id:d.nomor,status:'manual',manual:true,payment_status:x.payment_status||'belum_dicatat',customer_name:x.customer_name,customer_wa:x.customer_wa?String(x.customer_wa).replace(/\\d(?=\\d{3})/g,'•'):'',fleet_name:x.fleet_name,trip_date:x.trip_date,trip_time:x.trip_time,pax:x.pax,pickup_note:x.pickup_note,destinations:{custom:x.destinations?[x.destinations]:[]},base_price:total,cross_cost:0,discount:0,total,paid_at:null,payment_type:'manual',payment_mode:'lunas',dp_amount:null,dp_percent_applied:null,sisa_tunai:Math.max(0,total-paid),dp_paid_at:null,product_type:'rental',rincian:null,paid_amount:paid,payment_note:x.payment_note},company:{...company,footer:s.invoice_footer||''}});
  }
  const rev=Number(d.revisi||1),code=(await hmacHex(d.token,`${d.nomor}.${rev}`)).slice(0,16);
  const state=!active?'dibatalkan':String(x.trip_date||'')<today()?'lewat':'sah';
  const siteUrl=`${site}/verifikasi-manual.html?t=${encodeURIComponent(d.token)}`;
  return out({ok:true,state,hari_ini:state==='sah'&&x.trip_date===today(),surat:{sj_no:d.nomor,rev,terbit:d.dibuat_pada,customer_name:x.customer_name,pax:x.pax,trip_date:x.trip_date,trip_time:x.trip_time,pickup_note:x.pickup_note||'',fleet_name:x.fleet_name,destinations:{custom:x.destinations?[x.destinations]:[]},driver_name:x.driver_name,driver_code:x.driver_code,vehicle_type:x.vehicle_type,plate:x.plate,driver_aktif:drivers[0]?.is_active!==false},verify:{n:d.nomor,r:rev,c:code,url:siteUrl},site_url:site,company,signer:{name:s.sj_signer_name||'',title:s.sj_signer_title||'',stamp_url:s.sj_stamp_url||''},note:s.sj_note||''});
 }catch(e){console.error('get-dokumen-manual',e);return out({ok:false,error:'Dokumen gagal dimuat.'},500);}
});
