'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const api = window.shieldHome;
  let sites = [], editing = null;
  let picture; // undefined: unchanged, '': removed, otherwise a new data URL

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, onClick) {
    const node = el('button', '', text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function face(letter, name) {
    const circle = el('span', 'letter', letter);
    const hue = [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 7);
    circle.style.background = `hsl(${hue} 55% 42%)`;
    return [circle, el('span', 'name', name)];
  }

  function showPicture(src) {
    $('preview').hidden = $('noPicture').hidden = !src;
    if (src) $('preview').src = src;
  }

  // Centre-crops any picture to a square of at most 256 pixels.
  async function shrink(file) {
    const image = await createImageBitmap(file);
    const side = Math.min(image.width, image.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(side, 256);
    canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }

  function edit(index) {
    editing = index;
    picture = undefined;
    $('sitePicture').value = '';
    $('status').textContent = '';
    showPicture(sites[index]?.icon);
    $('siteUrl').value = sites[index]?.url || '';
    $('siteName').value = sites[index]?.name || '';
    $('error').textContent = '';
    $('editor').hidden = false;
    $('siteUrl').focus();
    $('editor').scrollIntoView({ block: 'nearest' });
  }

  function closeMenu() { $('menu').hidden = true; }

  function openMenu(event, index) {
    const menu = $('menu');
    const entry = (text, action) => button(text, () => { closeMenu(); action(); });
    menu.replaceChildren(
      entry('Edit', () => edit(index)),
      entry('Create desktop shortcut', async () => {
        try {
          await api.call('shortcut', index);
          $('status').textContent = 'Shortcut for ' + sites[index].name + ' added to your desktop.';
        } catch {
          $('status').textContent = 'Could not create the shortcut.';
        }
      }),
      entry('Remove', async () => {
        sites = await api.call('remove', index);
        $('editor').hidden = true;
        render();
      }));
    menu.hidden = false;
    // The menu key reports no pointer position: open under the tile then.
    const box = event.currentTarget.getBoundingClientRect();
    const left = event.clientX || box.left, top = event.clientY || box.bottom;
    menu.style.left = Math.max(Math.min(left, innerWidth - menu.offsetWidth - 8), 0) + 'px';
    menu.style.top = Math.max(Math.min(top, innerHeight - menu.offsetHeight - 8), 0) + 'px';
  }

  function render() {
    const tiles = sites.map((site, index) => {
      const tile = el('div', 'tile');
      tile.style.setProperty('--i', Math.min(index, 14));
      const link = el('a', 'open');
      link.href = site.url;
      link.title = site.url;
      const parts = face([...site.name][0].toUpperCase(), site.name);
      if (site.icon) {
        parts[0] = el('img');
        parts[0].src = site.icon;
        parts[0].alt = '';
      }
      link.append(...parts);
      link.addEventListener('contextmenu', event => {
        event.preventDefault(); // our menu instead of the browser's
        openMenu(event, index);
      });
      tile.append(link);
      return tile;
    });
    $('sites').replaceChildren(...tiles);
  }

  $('editor').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      sites = await api.call('save', { url: $('siteUrl').value, name: $('siteName').value, index: editing, icon: picture });
      $('editor').hidden = true;
      render();
    } catch {
      $('error').textContent = 'Enter a web address, for example youtube.com';
    }
  });
  $('add').addEventListener('click', () => edit(null));

  let photo; // one Unsplash photo per visit
  let ownBackground = '';

  function paint(src) {
    document.body.style.backgroundImage = src ? `url("${src}")` : '';
    document.body.classList.toggle('custom', !!src);
  }

  // Your own picture wins; without one the home screen shows an Unsplash photo.
  async function showBackground(data) {
    ownBackground = data || '';
    $('noBackground').hidden = !ownBackground;
    $('credit').hidden = true;
    paint(ownBackground);
    if (ownBackground) return;
    photo ??= window.unsplash();
    const found = await photo;
    if (ownBackground || !found) return; // a picture was chosen meanwhile, or we are offline
    paint(found.src);
    $('credit').textContent = `Photo: ${found.by} · Unsplash`;
    $('credit').href = found.link;
    $('credit').hidden = false;
  }

  // Scales a large photo down to screen size before it is stored.
  async function screenSized(file) {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / image.width, 1600 / image.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  $('backgroundFile').addEventListener('change', async () => {
    const file = $('backgroundFile').files[0];
    $('backgroundFile').value = '';
    if (!file) return;
    try {
      showBackground(await api.call('set-background', await screenSized(file)));
      $('status').textContent = '';
    } catch {
      $('status').textContent = 'That picture could not be used.';
    }
  });
  $('noBackground').addEventListener('click', async () => showBackground(await api.call('set-background', '')));
  api.call('background').then(showBackground);
  document.addEventListener('mousedown', event => { if (!$('menu').contains(event.target)) closeMenu(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  addEventListener('scroll', closeMenu);
  $('sitePicture').addEventListener('change', async () => {
    const file = $('sitePicture').files[0];
    if (!file) return;
    try {
      picture = await shrink(file);
      showPicture(picture);
      $('error').textContent = '';
    } catch {
      $('error').textContent = 'That file could not be read as a picture.';
    }
  });
  $('noPicture').addEventListener('click', () => { picture = ''; $('sitePicture').value = ''; showPicture(''); });
  $('cancel').addEventListener('click', () => { $('editor').hidden = true; });

  api.call('get').then(list => { sites = list; render(); });
})();
