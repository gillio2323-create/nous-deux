// =====================================================================
//  Relais d'alertes « Nous deux » — à coller dans un Worker Cloudflare
//  Variables à créer dans Cloudflare (Settings → Variables and Secrets) :
//    SERVICE_ACCOUNT  (Secret) : tout le contenu du fichier JSON de compte de service Firebase
//    FB_API_KEY       (Texte)  : l'apiKey de ta config Firebase
//    EMAILS           (Texte)  : vos deux e-mails séparés par une virgule
//    TURN_KEY_ID      (Texte)  : identifiant de la clé TURN Cloudflare (pour les appels)
//    TURN_KEY_TOKEN   (Secret) : jeton API de la clé TURN Cloudflare (pour les appels)
//    GIPHY_KEY        (Secret) : clé API GIPHY (recherche de GIFs, jamais exposée dans l'appli)
//    GIF_MAX_MO       (Texte, facultatif) : taille maximale d'un GIF importé, en Mo (20 par défaut)
//    STICKER_MAX_MO   (Texte, facultatif) : taille maximale d'un sticker importé, en Mo (5 par défaut)
//  Liaison R2 (Settings → Bindings) :
//    MEDIAS           (Bucket R2) : stockage des photos, vidéos et vocaux
// =====================================================================

let cacheJeton = null; // { valeur, expire }

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Id-Token, X-Nom, X-Dossier, Range',
    };
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);

    // A) Lire une photo / vidéo / vocal stocké dans R2 (adresse longue et impossible à deviner)
    if (req.method === 'GET' && url.pathname.startsWith('/m/')) {
      if (!env.MEDIAS) return new Response('Stockage non relié', { status: 500, headers: cors });
      const cle = decodeURIComponent(url.pathname.slice(3));
      const plage = req.headers.get('Range');
      let obj, debut = 0, fin;
      if (plage) {
        const tete = await env.MEDIAS.head(cle);
        if (!tete) return new Response('Introuvable', { status: 404, headers: cors });
        const m = /bytes=(\d*)-(\d*)/.exec(plage) || [];
        if (m[1] === '' && m[2]) { debut = Math.max(0, tete.size - Number(m[2])); fin = tete.size - 1; }
        else { debut = Number(m[1] || 0); fin = m[2] ? Math.min(Number(m[2]), tete.size - 1) : tete.size - 1; }
        obj = await env.MEDIAS.get(cle, { range: { offset: debut, length: fin - debut + 1 } });
        if (!obj) return new Response('Introuvable', { status: 404, headers: cors });
        const h = new Headers(cors);
        obj.writeHttpMetadata(h);
        h.set('Accept-Ranges', 'bytes');
        h.set('Content-Range', `bytes ${debut}-${fin}/${tete.size}`);
        h.set('Content-Length', String(fin - debut + 1));
        h.set('Cache-Control', 'private, max-age=31536000, immutable');
        return new Response(obj.body, { status: 206, headers: h });
      }
      obj = await env.MEDIAS.get(cle);
      if (!obj) return new Response('Introuvable', { status: 404, headers: cors });
      const h = new Headers(cors);
      obj.writeHttpMetadata(h);
      h.set('Accept-Ranges', 'bytes');
      h.set('Content-Length', String(obj.size));
      h.set('Cache-Control', 'private, max-age=31536000, immutable');
      return new Response(obj.body, { headers: h });
    }

    // A ter) Afficher un GIF GIPHY via le relais (même origine que les photos : fiable sur iPhone)
    if (req.method === 'GET' && url.pathname === '/gp') {
      let src;
      try { src = new URL(url.searchParams.get('u') || ''); } catch (_) { return new Response('adresse invalide', { status: 400, headers: cors }); }
      if (src.protocol !== 'https:' || !/^(media\d*|i)\.giphy\.com$/.test(src.hostname)) return new Response('source non autorisée', { status: 400, headers: cors });
      const r = await fetch(src.toString(), { headers: { Accept: 'image/gif,image/webp,image/*' }, cf: { cacheTtl: 86400, cacheEverything: true } });
      const type = (r.headers.get('Content-Type') || '').split(';')[0].trim();
      if (!r.ok || !type.startsWith('image/')) return new Response('GIF indisponible', { status: 404, headers: cors });
      return new Response(r.body, { headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
    }

    // A bis) Recherche GIPHY via le relais (la clé reste secrète côté serveur)
    if (req.method === 'GET' && url.pathname === '/giphy/etat') return json({ cle: !!env.GIPHY_KEY });
    if (req.method === 'GET' && url.pathname === '/giphy') {
      try {
        const email = await verifier(req.headers.get('X-Id-Token'), env);
        if (!email) return json({ erreur: 'non autorisé' }, 403);
        if (!env.GIPHY_KEY) return json({ erreur: 'clé GIPHY absente du relais' }, 503);
        const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
        const offset = Math.max(0, Math.min(4900, parseInt(url.searchParams.get('offset') || '0', 10) || 0));
        const cacheCle = new Request(`${url.origin}/__cache/giphy?q=${encodeURIComponent(q.toLowerCase())}&offset=${offset}`);
        const cache = caches.default;
        let rep = await cache.match(cacheCle);
        if (!rep) {
          const api = q
            ? `https://api.giphy.com/v1/gifs/search?api_key=${env.GIPHY_KEY}&q=${encodeURIComponent(q)}&limit=24&offset=${offset}&rating=r&lang=fr`
            : `https://api.giphy.com/v1/gifs/trending?api_key=${env.GIPHY_KEY}&limit=24&offset=${offset}&rating=r`;
          const r = await fetch(api);
          if (!r.ok) return json({ erreur: 'GIPHY indisponible (' + r.status + ')' }, 502);
          const d = await r.json();
          const gifs = (d.data || []).filter(x => x.images?.fixed_width?.url).map(x => {
            const grand = x.images.downsized_medium || x.images.downsized || x.images.original || x.images.fixed_width;
            return { id: x.id, titre: String(x.title || '').slice(0, 80), apercu: x.images.fixed_width.url,
              url: grand.url, l: Number(grand.width) || null, h: Number(grand.height) || null };
          });
          const total = d.pagination?.total_count ?? 0;
          rep = new Response(JSON.stringify({ gifs, suite: offset + gifs.length < total && gifs.length ? offset + gifs.length : null }),
            { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } });
          await cache.put(cacheCle, rep.clone());
        }
        return new Response(rep.body, { headers: { ...cors, 'Content-Type': 'application/json' } });
      } catch (e) {
        return json({ erreur: String(e && e.message || e) }, 500);
      }
    }

    if (req.method !== 'POST') return new Response('Nous deux ♡ — relais d\'alertes actif', { headers: cors });

    // C) Supprimer un média de R2 (seulement par la personne qui l'a envoyé)
    if (url.pathname === '/supprimer') {
      try {
        if (!env.MEDIAS) return json({ erreur: 'stockage non relié' }, 500);
        const email = await verifier(req.headers.get('X-Id-Token'), env);
        if (!email) return json({ erreur: 'non autorisé' }, 403);
        const { url: cible } = await req.json();
        const prefixe = `${url.origin}/m/`;
        if (typeof cible !== 'string' || !cible.startsWith(prefixe)) return json({ erreur: 'adresse invalide' }, 400);
        const cle = decodeURIComponent(cible.slice(prefixe.length));
        const tete = await env.MEDIAS.head(cle);
        if (!tete) return json({ ok: true, deja: true });
        if ((tete.customMetadata?.par || '').toLowerCase() !== email) return json({ erreur: 'ce média ne t\'appartient pas' }, 403);
        await env.MEDIAS.delete(cle);
        return json({ ok: true });
      } catch (e) {
        return json({ erreur: String(e && e.message || e) }, 500);
      }
    }

    // B bis) Importer un GIF GIPHY dans R2 (copie privée, il reste visible même si GIPHY le retire)
    if (url.pathname === '/gif') {
      try {
        if (!env.MEDIAS) return json({ erreur: 'stockage non relié' }, 500);
        const email = await verifier(req.headers.get('X-Id-Token'), env);
        if (!email) return json({ erreur: 'non autorisé' }, 403);
        const { source } = await req.json();
        let src;
        try { src = new URL(String(source || '')); } catch (_) { return json({ erreur: 'adresse invalide' }, 400); }
        if (src.protocol !== 'https:' || !/^(media\d*|i)\.giphy\.com$/.test(src.hostname)) return json({ erreur: 'source non autorisée' }, 400);
        const r = await fetch(src.toString());
        const type = (r.headers.get('Content-Type') || '').split(';')[0].trim();
        if (!r.ok || !['image/gif', 'image/webp'].includes(type)) return json({ erreur: 'GIF introuvable' }, 502);
        if (Number(r.headers.get('Content-Length') || 0) > (Number(env.GIF_MAX_MO) || 20) * 1024 * 1024) return json({ erreur: 'GIF trop lourd' }, 413);
        const cle = `gifs/${crypto.randomUUID()}.${type === 'image/webp' ? 'webp' : 'gif'}`;
        await env.MEDIAS.put(cle, r.body, { httpMetadata: { contentType: type }, customMetadata: { par: email, source: src.toString().slice(0, 300) } });
        return json({ url: `${url.origin}/m/${cle}`, type: 'image' });
      } catch (e) {
        return json({ erreur: String(e && e.message || e) }, 500);
      }
    }

    // B) Envoyer une photo / vidéo / vocal dans R2
    if (url.pathname === '/envoi') {
      try {
        if (!env.MEDIAS) return json({ erreur: 'stockage non relié' }, 500);
        const email = await verifier(req.headers.get('X-Id-Token'), env);
        if (!email) return json({ erreur: 'non autorisé' }, 403);
        const type = (req.headers.get('Content-Type') || 'application/octet-stream').split(';')[0].trim();
        const taille = Number(req.headers.get('Content-Length') || 0);
        if (taille > 99 * 1024 * 1024) return json({ erreur: 'fichier trop lourd (99 Mo max)' }, 413);
        let corps = req.body;
        const sticker = req.headers.get('X-Dossier') === 'stickers';
        if (sticker && !['image/gif', 'image/webp', 'image/png'].includes(type)) return json({ erreur: 'format de sticker non accepté' }, 415);
        if (type === 'image/gif' || type === 'image/webp' || sticker) {
          const maxGif = (sticker ? (Number(env.STICKER_MAX_MO) || 5) : (Number(env.GIF_MAX_MO) || 20)) * 1024 * 1024;
          if (taille > maxGif) return json({ erreur: `GIF trop lourd (${Math.round(maxGif / 1048576)} Mo max)` }, 413);
          const octets = new Uint8Array(await req.arrayBuffer());
          if (octets.length > maxGif) return json({ erreur: `GIF trop lourd (${Math.round(maxGif / 1048576)} Mo max)` }, 413);
          const entete = String.fromCharCode(...octets.slice(0, 12));
          const vrai = type === 'image/gif' ? /^GIF8[79]a/.test(entete)
            : type === 'image/png' ? octets[0] === 0x89 && entete.slice(1, 4) === 'PNG'
            : entete.startsWith('RIFF') && entete.slice(8, 12) === 'WEBP';
          if (!vrai) return json({ erreur: sticker ? 'le fichier n\'est pas un vrai sticker' : 'le fichier n\'est pas un vrai GIF' }, 415);
          corps = octets;
        }
        const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
          'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'audio/webm': 'webm', 'audio/mp4': 'm4a',
          'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' })[type] || 'bin';
        const dossier = sticker ? 'stickers' : ext === 'gif' ? 'gifs' : new Date().toISOString().slice(0, 7);
        const cle = `${dossier}/${crypto.randomUUID()}${crypto.randomUUID().slice(0, 8)}.${ext}`;
        await env.MEDIAS.put(cle, corps, { httpMetadata: { contentType: type }, customMetadata: { par: email } });
        const genre = type.startsWith('video') ? 'video' : type.startsWith('audio') ? 'audio' : 'image';
        return json({ url: `${url.origin}/m/${cle}`, type: genre === 'audio' ? 'video' : genre });
      } catch (e) {
        return json({ erreur: String(e && e.message || e) }, 500);
      }
    }

    try {
      const { idToken, jetons, titre, corps, tag, action } = await req.json();

      // 1) Vérifier que l'expéditeur est bien l'un de vous deux
      const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FB_API_KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
      });
      const u = await r.json();
      const email = u.users?.[0]?.email?.toLowerCase();
      const autorises = String(env.EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
      if (!email || !autorises.includes(email)) return json({ erreur: 'non autorisé' }, 403);

      // 1 bis) Serveurs TURN pour les appels (Cloudflare Realtime)
      if (action === 'turn') {
        if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return json({ iceServers: [] });
        const t = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + env.TURN_KEY_TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: 86400 }),
        });
        const d = await t.json();
        const liste = Array.isArray(d.iceServers) ? d.iceServers : d.iceServers ? [d.iceServers] : [];
        // le port 53 est souvent bloqué : on le retire pour éviter d'attendre
        return json({ iceServers: liste.map(s => ({ ...s, urls: [].concat(s.urls).filter(u => !/:53\b/.test(u)) })) });
      }

      // 2) Jeton d'accès Google pour Firebase Cloud Messaging
      const sa = JSON.parse(env.SERVICE_ACCOUNT);
      const acces = await jetonAcces(sa);

      // 3) Envoyer l'alerte à chaque appareil de l'autre
      const resultats = [];
      for (const t of (jetons || []).slice(0, 10)) {
        const rr = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + acces, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: t,
              webpush: {
                headers: { Urgency: 'high', TTL: '86400' },
                data: { titre: String(titre || 'Nous deux 💞').slice(0, 100), corps: String(corps || '').slice(0, 200), tag: String(tag || 'nous-deux') },
              },
            },
          }),
        });
        resultats.push({ jeton: t, ok: rr.ok, statut: rr.status, invalide: rr.status === 404 || rr.status === 400 });
      }
      return json({ ok: true, resultats });
    } catch (e) {
      return json({ erreur: String(e && e.message || e) }, 500);
    }
  },
};

// ---------- Vérifie que la personne connectée est l'un de vous deux ----------
async function verifier(idToken, env) {
  if (!idToken) return null;
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FB_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  const u = await r.json();
  const email = u.users?.[0]?.email?.toLowerCase();
  const autorises = String(env.EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  return email && autorises.includes(email) ? email : null;
}

// ---------- Jeton d'accès OAuth à partir du compte de service ----------
async function jetonAcces(sa) {
  const maintenant = Math.floor(Date.now() / 1000);
  if (cacheJeton && cacheJeton.expire > maintenant + 60) return cacheJeton.valeur;

  const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const entete = enc({ alg: 'RS256', typ: 'JWT' });
  const contenu = enc({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: maintenant, exp: maintenant + 3600,
  });

  const pem = sa.private_key.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const cle = await crypto.subtle.importKey(
    'pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cle, new TextEncoder().encode(entete + '.' + contenu));
  const jwt = entete + '.' + contenu + '.' + b64url(signature);

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt,
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('Jeton Google refusé : ' + JSON.stringify(d));
  cacheJeton = { valeur: d.access_token, expire: maintenant + (d.expires_in || 3600) };
  return d.access_token;
}
