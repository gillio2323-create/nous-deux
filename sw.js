// Service worker « Nous deux » : installation, démarrage rapide et alertes.
const C='nous-deux-v4';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['./','index.html','manifest.webmanifest','icon-192.png','icon-512.png'])));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return; // Firebase / Cloudinary : toujours en direct
  e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request)));
});

// ---------- Alertes reçues même quand l'appli est fermée ----------
self.addEventListener('push',e=>{
  let d={};
  try{const j=e.data?e.data.json():{};d=j.data||j.notification||j}catch(_){d={corps:e.data?e.data.text():''}}
  const titre=d.titre||d.title||'Nous deux 💞';
  e.waitUntil((async()=>{
    await self.registration.showNotification(titre,{body:d.corps||d.body||'',icon:'icon-192.png',badge:'icon-192.png',tag:d.tag||'nous-deux',renotify:true,vibrate:[80,40,80],data:{url:'./'}});
    try{if(self.navigator&&self.navigator.setAppBadge)await self.navigator.setAppBadge(1)}catch(_){}
  })());
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{
    for(const c of l){if('focus' in c)return c.focus()}
    return clients.openWindow('./');
  }));
});
