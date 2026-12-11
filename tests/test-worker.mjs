// Tests du relais Nous deux (node tests/test-worker.mjs) : Cloudflare, Firebase et GIPHY sont simulés.
import w from '../worker/worker.js';
const store=new Map();
const MEDIAS={async put(k,body,o){const b=new Uint8Array(await new Response(body).arrayBuffer());store.set(k,{b,o})},
  async get(k){const v=store.get(k);if(!v)return null;return {body:v.b,size:v.b.length,writeHttpMetadata:h=>h.set('Content-Type',v.o.httpMetadata.contentType)}},
  async head(k){const v=store.get(k);return v?{size:v.b.length,customMetadata:v.o.customMetadata}:null},
  async delete(k){store.delete(k)}};
const cacheMem=new Map();globalThis.caches={default:{async match(r){const v=cacheMem.get(r.url);return v?v.clone():undefined},async put(r,rep){cacheMem.set(r.url,rep.clone())}}};
const env={MEDIAS,FB_API_KEY:'x',EMAILS:'gillio2323@gmail.com,diovana2304@gmail.com',GIPHY_KEY:'CLE_TEST',GIF_MAX_MO:'1'};
const GIF=new Uint8Array([71,73,70,56,57,97,1,0,1,0,0,0,0,59]);
let appelsGiphy=0;
globalThis.fetch=async(u,o)=>{u=String(u);
  if(u.includes('accounts:lookup')){const t=JSON.parse(o.body).idToken;return new Response(JSON.stringify(t==='gillio'?{users:[{email:'Gillio2323@gmail.com'}]}:t==='diovana'?{users:[{email:'diovana2304@gmail.com'}]}:t==='autre'?{users:[{email:'pirate@x.com'}]}:{}))}
  if(u.startsWith('https://api.giphy.com/')){appelsGiphy++;if(!u.includes('api_key=CLE_TEST'))return new Response('{}',{status:401});
    return new Response(JSON.stringify({data:[{id:'a1',title:'Bisou',images:{fixed_width:{url:'https://media1.giphy.com/media/a1/200w.gif'},downsized_medium:{url:'https://media1.giphy.com/media/a1/giphy.gif',width:'480',height:'270'}}}],pagination:{total_count:50}}))}
  if(u.includes('giphy.com/media/ok'))return new Response(GIF,{headers:{'Content-Type':'image/gif','Content-Length':String(GIF.length)}});
  if(u.includes('giphy.com/media/html'))return new Response('<html>',{headers:{'Content-Type':'text/html'}});
  return new Response('?',{status:404})};
const B='https://nous-deux.gillio2323.workers.dev';
const req=(p,{method='POST',body,tok,type='application/json',headers={}}={})=>w.fetch(new Request(B+p,{method,headers:{'Content-Type':type,...(tok?{'X-Id-Token':tok}:{}),...headers},body}),env);
const post=(p,obj,tok)=>req(p,{body:JSON.stringify(obj),tok});
let ok=0,ko=0;const t=(n,c)=>{c?ok++:ko++;console.log((c?'✔':'✘')+' '+n)};

// Recherche GIPHY via le relais
let r=await req('/giphy?q=bisou',{method:'GET'});t('recherche sans connexion → 403',r.status===403);
r=await req('/giphy?q=bisou',{method:'GET',tok:'autre'});t('recherche par un compte étranger → 403',r.status===403);
r=await req('/giphy?q=bisou',{method:'GET',tok:'gillio'});let d=await r.json();
t('recherche romantique → GIFs + page suivante',r.status===200&&d.gifs.length===1&&d.gifs[0].url.endsWith('giphy.gif')&&d.suite===1);
t('la clé GIPHY n\'apparaît jamais dans la réponse',!JSON.stringify(d).includes('CLE_TEST'));
const avant=appelsGiphy;r=await req('/giphy?q=Bisou',{method:'GET',tok:'diovana'});t('même recherche servie par le cache (quota GIPHY préservé)',r.status===200&&appelsGiphy===avant);
r=await req('/giphy?q=danse%20sensuelle',{method:'GET',tok:'diovana'});t('recherche sensuelle → 200',r.status===200);
r=await w.fetch(new Request(B+'/giphy?q=x',{headers:{'X-Id-Token':'gillio'}}),{...env,GIPHY_KEY:''});t('clé absente du relais → 503 explicite',r.status===503);
r=await req('/giphy/etat',{method:'GET'});d=await r.json();t('état de la clé consultable sans la révéler',d.cle===true);

// Affichage d'un GIF GIPHY via le relais
r=await req('/gp?u='+encodeURIComponent('https://media0.giphy.com/media/ok/giphy.gif'),{method:'GET'});t('GIF GIPHY servi par le relais (affichage iPhone)',r.status===200&&r.headers.get('Content-Type')==='image/gif');
r=await req('/gp?u='+encodeURIComponent('https://evil.com/x.gif'),{method:'GET'});t('relais d\'affichage limité à GIPHY → 400',r.status===400);
r=await req('/gp?u='+encodeURIComponent('https://media.giphy.com/media/html/x.gif'),{method:'GET'});t('contenu non-image refusé → 404',r.status===404);

// Import d'un GIF GIPHY dans R2
r=await post('/gif',{source:'https://media2.giphy.com/media/ok/giphy.gif'},'gillio');d=await r.json();
t('import GIF GIPHY → URL privée R2',r.status===200&&d.url.startsWith(B+'/m/gifs/'));
const g=await w.fetch(new Request(d.url),env);t('relecture du GIF importé (animation intacte, octets identiques)',g.status===200&&g.headers.get('Content-Type')==='image/gif'&&(await g.arrayBuffer()).byteLength===GIF.length);
r=await post('/gif',{source:'https://evil.com/x.gif'},'gillio');t('import depuis un autre site → 400',r.status===400);
r=await post('/gif',{source:'https://media.giphy.com/media/html/x.gif'},'gillio');t('import d\'un contenu non-GIF → 502',r.status===502);
r=await post('/gif',{source:'https://media2.giphy.com/media/ok/giphy.gif'});t('import sans connexion → 403',r.status===403);

// Import depuis la galerie (/envoi)
r=await req('/envoi',{body:GIF,type:'image/gif',tok:'diovana'});d=await r.json();t('GIF de la galerie accepté, rangé dans gifs/',r.status===200&&d.url.includes('/m/gifs/')&&d.url.endsWith('.gif'));
const cleDiovana=d.url;
r=await req('/envoi',{body:new TextEncoder().encode('<script>alert(1)</script>'),type:'image/gif',tok:'diovana'});t('faux GIF (contenu piégé) refusé → 415',r.status===415);
r=await req('/envoi',{body:new Uint8Array(2*1024*1024),type:'image/gif',tok:'diovana'});t('GIF trop volumineux refusé → 413',r.status===413);
r=await req('/envoi',{body:GIF,type:'image/gif'});t('import sans connexion → 403',r.status===403);

// Stickers (WhatsApp)
const PNG=new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]);
const WEBP=new TextEncoder().encode('RIFF\x10\x00\x00\x00WEBPVP8X');
r=await req('/envoi',{body:WEBP,type:'image/webp',tok:'gillio',headers:{'X-Dossier':'stickers'}});d=await r.json();t('sticker WebP accepté, rangé dans stickers/',r.status===200&&d.url.includes('/m/stickers/')&&d.url.endsWith('.webp'));
r=await req('/envoi',{body:PNG,type:'image/png',tok:'gillio',headers:{'X-Dossier':'stickers'}});d=await r.json();t('sticker PNG accepté (format conservé)',r.status===200&&d.url.endsWith('.png'));
r=await req('/envoi',{body:PNG,type:'image/webp',tok:'gillio',headers:{'X-Dossier':'stickers'}});t('sticker dont le contenu ne correspond pas au type → 415',r.status===415);
r=await req('/envoi',{body:new Uint8Array([0xff,0xd8,0xff]),type:'image/jpeg',tok:'gillio',headers:{'X-Dossier':'stickers'}});t('format non autorisé pour un sticker → 415',r.status===415);
r=await w.fetch(new Request(B+'/envoi',{method:'POST',headers:{'Content-Type':'image/png','X-Id-Token':'gillio','X-Dossier':'stickers'},body:new Uint8Array(6*1024*1024)}),{...env,STICKER_MAX_MO:'5'});t('sticker trop lourd (> 5 Mo) → 413',r.status===413);

// Suppression
r=await post('/supprimer',{url:cleDiovana},'gillio');t('Gillio ne peut pas supprimer le GIF d\'Diovana → 403',r.status===403);
r=await post('/supprimer',{url:cleDiovana},'diovana');d=await r.json();t('Diovana supprime son GIF',r.status===200&&d.ok);
r=await w.fetch(new Request(cleDiovana),env);t('le GIF supprimé n\'est plus accessible → 404',r.status===404);
r=await post('/supprimer',{url:'https://ailleurs.com/m/x'},'diovana');t('suppression hors du relais refusée → 400',r.status===400);

// Non-régression
r=await w.fetch(new Request(B+'/'),env);t('page du relais toujours active',(await r.text()).includes('relais'));
r=await req('/envoi',{body:new Uint8Array([0xff,0xd8,0xff]),type:'image/jpeg',tok:'gillio'});d=await r.json();t('envoi de photo inchangé',r.status===200&&d.url.endsWith('.jpg'));
console.log(`${ok} réussis, ${ko} échoués`);process.exit(ko?1:0);
