'use strict';
const $ = id => document.getElementById(id);
const api = window.shieldHistory;
let groups = [];
const open = new Set(); // names of groups the person expanded
let armed = null;

const when = t => {
  const d = new Date(t), today = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? 'Today ' + time : d.toLocaleDateString() + ' ' + time;
};
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

function render() {
  const q = $('search').value.trim().toLowerCase();
  const hit = item => item.slug.toLowerCase().includes(q) || item.title.toLowerCase().includes(q) || item.url.toLowerCase().includes(q);
  const shown = groups.map(g => {
    const siteHit = !q || g.name.includes(q) || g.hosts.some(h => h.includes(q));
    const folders = g.folders.map(f => ({ ...f, items: siteHit || f.name.toLowerCase().includes(q) ? f.items : f.items.filter(hit) }))
      .filter(f => f.items.length);
    return { ...g, folders };
  }).filter(g => g.folders.length);
  $('empty').hidden = shown.length > 0;
  $('groups').replaceChildren(...shown.map(g => {
    const pages = g.folders.reduce((n, f) => n + f.items.length, 0);
    const box = document.createElement('details');
    box.open = open.has(g.name) || !!q;
    box.addEventListener('toggle', () => { if (box.open) open.add(g.name); else open.delete(g.name); });
    const del = el('button', { type: 'button', textContent: 'Remove site', title: 'Remove all of ' + g.name });
    del.addEventListener('click', async e => {
      e.preventDefault();
      groups = await api.call('removeSite', g.name);
      render();
    });
    box.append(el('summary', {}, el('span', { className: 'name', textContent: g.name }),
      el('span', { className: 'meta', textContent: g.hosts.join(' \u00B7 ') + ' \u00B7 last ' + when(g.last) }),
      el('span', { className: 'count', textContent: String(pages) }), del));

    for (const folder of g.folders) {
      const sub = document.createElement('details');
      sub.className = 'folder';
      const key = g.name + folder.name;
      sub.open = open.has(key) || !!q;
      sub.addEventListener('toggle', () => { if (sub.open) open.add(key); else open.delete(key); });
      const wipe = el('button', { type: 'button', textContent: 'Remove folder', title: 'Remove everything under ' + folder.name });
      wipe.addEventListener('click', async e => {
        e.preventDefault();
        groups = await api.call('remove', folder.items.flatMap(i => i.urls));
        render();
      });
      sub.append(el('summary', {}, el('span', { className: 'dir', textContent: folder.name }),
        el('span', { className: 'meta', textContent: when(folder.last) }),
        el('span', { className: 'count', textContent: String(folder.items.length) }), wipe));
      const list = document.createElement('ul');
      for (const item of folder.items) {
        const link = el('a', { href: item.url },
          el('span', { className: 'slug', textContent: item.slug }),
          el('span', { className: 'title', textContent: item.title && item.title !== item.slug ? item.title : '' }));
        link.title = item.url;
        const x = el('button', { type: 'button', textContent: '\u2715', title: 'Remove from history' });
        x.addEventListener('click', async () => { groups = await api.call('remove', item.urls); render(); });
        list.append(el('li', {}, link, el('span', { className: 'when', textContent: when(item.time) }), x));
      }
      sub.append(list);
      box.append(sub);
    }
    return box;
  }));
}

// Two presses, no pop-up dialog (a game controller cannot answer one).
$('clear').addEventListener('click', async () => {
  const button = $('clear');
  if (!armed) {
    button.textContent = 'Press again to clear';
    button.classList.add('danger');
    armed = setTimeout(() => { armed = null; button.textContent = 'Clear all history'; button.classList.remove('danger'); }, 4000);
    return;
  }
  clearTimeout(armed);
  armed = null;
  button.textContent = 'Clear all history';
  button.classList.remove('danger');
  groups = await api.call('clear');
  render();
});
$('search').addEventListener('input', render);

(api ? api.call('get') : Promise.resolve([])).then(result => { groups = result; render(); });
