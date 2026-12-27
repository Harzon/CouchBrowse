'use strict';
/* A random Unsplash photo behind the home screen. No API key: it picks from this set of photos,
   served by Unsplash's image server. */
window.unsplash = (() => {
  const PHOTOS = [
    ['photo-1516655855035-d5215bcb5604', 'Mark Koch'],
    ['photo-1503614472-8c93d56e92ce', 'John Lee'],
    ['photo-1559310589-2673bfe16970', 'Adam Vradenburg'],
    ['photo-1603979649806-5299879db16b', 'Ansgar Scheffold'],
    ['photo-1594175268654-e60bea6c037c', 'Jenn Wood'],
    ['photo-1583244685026-d8519b5e3d21', 'Claudia Chiavazza'],
    ['photo-1600298882525-1ac025c98b68', 'Nathan Dumlao'],
    ['photo-1473448912268-2022ce9509d8', 'Luca Bravo'],
    ['photo-1596003903067-bf5762ad5c19', 'Alexey Murzin'],
    ['photo-1439853949127-fa647821eba0', 'Daniel Roe'],
    ['photo-1777833415010-5befdd621600', 'Roger Benz'],
    ['photo-1783611066016-59e16b0ac1c8', 'Roger Benz'],
    ['photo-1778510093540-0da0986f7d95', 'Timo Wielink'],
    ['photo-1778510092958-c952c661b807', 'Timo Wielink'],
    ['photo-1776184982893-8791c5c8c96c', 'Jesse Barker'],
    ['photo-1501785888041-af3ef285b470', 'Pietro De Grandi'],
    ['photo-1501786223405-6d024d7c3b8d', 'Pietro De Grandi'],
    ['photo-1511300636408-a63a89df3482', 'Luca Micheli'],
    ['photo-1519681393784-d120267933ba', 'Benjamin Voros'],
    ['photo-1485470733090-0aae1788d5af', 'Daniel Leone'],
    ['photo-1511884642898-4c92249e20b6', 'pine watt'],
    ['photo-1477346611705-65d1883cee1e', 'John Towner'],
    ['photo-1554629947-334ff61d85dc', 'Mads Schmidt Rasmussen'],
    ['photo-1480497490787-505ec076689f', 'Tim Stief'],
    ['photo-1540979388789-6cee28a1cdc9', 'Boris Baldinger'],
    ['photo-1506905925346-21bda4d32df4', 'Sam Ferrara'],
    ['photo-1786513426338-f9de21c2315e', 'Abishigan Raguraam'],
    ['photo-1783638204102-c20f956b5663', 'Slava Auchynnikau'],
    ['photo-1781099999671-08a6de4f36df', 'Pascal Debrunner'],
    ['photo-1765476608471-c30c09564def', 'Marek Piwnicki'],
    ['photo-1782771116101-0320275aa1b2', 'Alin Gavriliuc'],
  ];
  const UTM = 'utm_source=couchbrowse&utm_medium=referral';
  const LAST = 'couchbrowse.lastPhoto';

  const load = src => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(src);
    img.onerror = reject;
    img.src = src;
  });

  // Resolves to { src, by, link }, or null when nothing could be loaded (no internet).
  return async function randomPhoto() {
    let last = null;
    try { last = localStorage.getItem(LAST); } catch { /* storage unavailable */ }
    const pool = PHOTOS.filter(p => p[0] !== last);
    const width = Math.min(3840, Math.max(1280, Math.round(screen.width * devicePixelRatio)));
    for (let attempt = 0; attempt < 3 && pool.length; attempt++) {
      const [[id, by]] = pool.splice(Math.floor(Math.random() * pool.length), 1);
      try {
        const src = await load(`https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=80`);
        try { localStorage.setItem(LAST, id); } catch { /* storage unavailable */ }
        return { src, by, link: `https://unsplash.com/?${UTM}` };
      } catch { /* try another one */ }
    }
    return null;
  };
})();
