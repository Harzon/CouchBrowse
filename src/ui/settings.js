'use strict';
const $ = id => document.getElementById(id);
let lists = [];

function renderLists() {
  $('lists').replaceChildren(...lists.map((list, i) => {
    const row = document.createElement('div');
    row.className = 'row list';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = list.enabled;
    box.addEventListener('change', () => { list.enabled = box.checked; });
    const name = document.createElement('span');
    name.textContent = list.title;
    name.title = list.url;
    const info = document.createElement('small');
    info.textContent = list.error ? 'Failed: ' + list.error
      : list.updated ? 'Updated ' + new Date(list.updated).toLocaleDateString() : 'Not downloaded';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => { lists.splice(i, 1); renderLists(); });
    row.append(box, name, info, remove);
    return row;
  }));
}

function show(s) {
  for (const id of ['homePage', 'searchUrl', 'theme', 'popupMode', 'myFilters']) $(id).value = s[id];
  $('adblock').checked = s.adblock;
  $('youtubeAds').checked = s.youtubeAds;
  $('forceDark').checked = s.forceDark;
  $('controller').checked = s.controller;
  $('keyboard').checked = s.keyboard;
  $('hideCursor').checked = s.hideCursor;
  $('mouseEdgeBar').checked = s.mouseEdgeBar;
  $('startFullscreen').checked = s.startFullscreen;
  $('blockedSites').value = s.blockedSites.join('\n');
  $('popupAllow').value = s.popupAllow.join('\n');
  $('siteOff').value = s.siteOff.join('\n');
  lists = s.lists;
  renderLists();
  $('status').textContent = `${s.stats.network} network and ${s.stats.cosmetic} cosmetic filters active, ${s.stats.skipped} unsupported skipped`;
}

const collect = () => ({
  homePage: $('homePage').value, searchUrl: $('searchUrl').value, adblock: $('adblock').checked, youtubeAds: $('youtubeAds').checked,
  popupMode: $('popupMode').value, popupAllow: $('popupAllow').value, siteOff: $('siteOff').value,
  myFilters: $('myFilters').value, lists,
  theme: $('theme').value, forceDark: $('forceDark').checked, controller: $('controller').checked, keyboard: $('keyboard').checked, hideCursor: $('hideCursor').checked, mouseEdgeBar: $('mouseEdgeBar').checked, startFullscreen: $('startFullscreen').checked, blockedSites: $('blockedSites').value
});

async function save() {
  $('status').textContent = 'Saving…';
  show(await window.shield.settings('save', collect()));
}

$('form').addEventListener('submit', e => { e.preventDefault(); save(); });
$('addList').addEventListener('click', () => {
  const url = $('newList').value.trim();
  if (!/^https:\/\//i.test(url)) { $('status').textContent = 'List address must start with https://'; return; }
  if (!lists.some(l => l.url === url)) lists.push({ title: url, url, enabled: true });
  $('newList').value = '';
  save();
});
$('update').addEventListener('click', async () => {
  await save();
  $('status').textContent = 'Downloading lists…';
  show(await window.shield.settings('update'));
});
window.shield.settings('get').then(show);
