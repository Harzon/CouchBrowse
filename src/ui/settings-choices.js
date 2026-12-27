'use strict';
// A native drop-down list cannot be driven with a gamepad, so each one is shown as a row of buttons.
(() => {
  const all = [...document.querySelectorAll('select')].map(select => {
    const box = document.createElement('div');
    box.className = 'choices';
    const buttons = [...select.options].map(option => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = option.textContent;
      b.addEventListener('click', () => { select.value = option.value; draw(); });
      box.append(b);
      return b;
    });
    const draw = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === select.selectedIndex)));
    select.hidden = true;
    // Outside the <label>, or a click on the label text would press the first button.
    select.closest('label').after(box);
    draw();
    return draw;
  });
  // settings.js fills in the saved values after loading and saving; redraw then.
  const fill = window.show;
  window.show = settings => { fill(settings); all.forEach(draw => draw()); };
})();
