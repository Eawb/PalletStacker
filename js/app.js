/* Pallet Stacker - the app: inputs, live calculation in a Web Worker, 3D view, build steps, layer plans,
 * import and export, printed load sheet. Everything is in mm and kg. */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  let framed = false;
  try { framed = window.self !== window.top; } catch (e) { framed = true; }

  const STORE = 'pallet-stacker-v1';
  const COLORS = ['#2f6fde', '#e4572e', '#17a589', '#8e5bd8', '#d4447f', '#6f8f1f', '#1f9ec4', '#a5673f', '#5b6b85', '#c2410c', '#0f766e', '#7c3aed'];
  // UK and Euro pallets only, plus any size typed in.
  const PRESETS = [
    { id: 'uk', label: 'UK standard, 1200 × 1000', length: 1200, width: 1000, deckHeight: 150 },
    { id: 'eur1', label: 'Euro EUR1, 1200 × 800', length: 1200, width: 800, deckHeight: 144 },
    { id: 'eur6', label: 'Half Euro, 800 × 600', length: 800, width: 600, deckHeight: 144 },
    { id: 'custom', label: 'Custom size' },
  ];
  // The standard pallet with this length and width, if there is one.
  const presetFor = pal => {
    const m = PRESETS.find(p => p.length != null && Math.abs(p.length - pal.length) < 1 && Math.abs(p.width - pal.width) < 1);
    return m ? m.id : 'custom';
  };
  // Saved pallets: kept in this browser, each with a name and every pallet setting. One that is picked in the
  // pallet type list is state.preset 'saved:<key>'.
  const PAL_LIB = 'pallet-stacker-saved-pallets-v1';
  const PAL_FIELDS = ['length', 'width', 'deckHeight', 'maxHeight', 'maxWeight', 'overhang', 'palletWeight'];
  let savedPallets = [];
  try {
    const l = JSON.parse(localStorage.getItem(PAL_LIB));
    if (Array.isArray(l)) savedPallets = l.filter(p => p && p.key && p.name && +p.length > 0 && +p.width > 0);
  } catch (e) { /* nothing saved yet, or storage unavailable */ }
  const palOf = id => savedPallets.find(p => 'saved:' + p.key === id);
  // Box types are identified by a letter (A, B, C… in list order) and their size. maxLoad: kg that may rest on
  // top of one box (null = no limit).
  const SAMPLE = [
    { length: 330, width: 230, height: 300, weight: 11, qty: 15 },
    { length: 445, width: 300, height: 120, weight: 10.2, qty: 24 },
    { length: 270, width: 180, height: 330, weight: 9.2, qty: 46 },
    { length: 390, width: 300, height: 330, weight: 6.5, qty: 20, maxLoad: 40 },
    { length: 560, width: 280, height: 260, weight: 2.4, qty: 12, maxLoad: 15 },
    { length: 600, width: 400, height: 350, weight: 1.2, qty: 4, stackable: false },
  ];
  // Millimetres and kilograms only. Shown and typed values go through these, so a unit change stays in one place.
  const METRIC = { len: 'mm', wt: 'kg', toL: v => v, fromL: v => v, toW: v => v, fromW: v => v, dl: 0 };

  let uid = 0;
  const newId = () => 'p' + Date.now().toString(36) + (uid++).toString(36);
  const safeColor = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#888888');
  const letter = i => { let s = '', n = i; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
  const nextColor = list => COLORS.find(c => !list.some(p => p.color === c)) || COLORS[list.length % COLORS.length];
  const withIds = list => list.reduce((out, p) => { out.push(Object.assign({ id: newId(), upright: true, stackable: true, maxLoad: null, color: nextColor(out) }, p)); return out; }, []);

  function defaults() {
    return {
      preset: 'uk', sample: true,
      pallet: { length: 1200, width: 1000, deckHeight: 150, maxHeight: 1800, maxWeight: 1000, overhang: 0, palletWeight: 25 },
      // useWeights false: stack by size only (weights are kept, just not used).
      options: { minSupport: 0.8, heavyBottom: true, interlock: true, useWeights: true },
      products: withIds(SAMPLE),
    };
  }
  function load() {
    const d = defaults();
    try {
      const s = JSON.parse(localStorage.getItem(STORE));
      if (s && s.pallet && Array.isArray(s.products)) {
        return {
          // A pallet type no longer offered (US, Australian, Asian) keeps its size as a custom one.
          preset: PRESETS.some(p => p.id === s.preset) || palOf(s.preset) ? s.preset : 'custom', sample: !!s.sample,
          pallet: Object.assign(d.pallet, s.pallet), options: Object.assign(d.options, s.options),
          // An untouched sample is refreshed, so it always shows the current example.
          products: s.sample ? withIds(SAMPLE)
            : s.products.map(p => Object.assign({ id: newId(), upright: true, stackable: true, maxLoad: null, color: '#888888' }, p, { color: safeColor(p.color) })),
        };
      }
    } catch (e) { /* storage unavailable or corrupt: start fresh */ }
    return d;
  }
  let state = load();
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ } }, 250);
  }

  /* ---------------- units and formatting ---------------- */
  const U = () => METRIC;
  const nf = (v, d) => Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
  const fmtL = mm => nf(U().toL(mm), U().dl) + ' ' + U().len;
  const fmtLn = mm => nf(U().toL(mm), U().dl);
  const fmtW = kg => { const v = U().toW(kg); return nf(v, v >= 100 ? 0 : 1) + ' ' + U().wt; };
  const fmtWn = kg => { const v = U().toW(kg); return nf(v, v >= 100 ? 0 : 1); };
  const inVal = (v, kind) => (v == null || v === '' || !Number.isFinite(+v) ? '' : String(+(kind === 'wt' ? U().toW(+v) : U().toL(+v)).toFixed(2)));
  const parseIn = (s, kind) => {
    const v = parseFloat(String(s).replace(',', '.'));
    if (!Number.isFinite(v) || v < 0) return null;
    return kind === 'wt' ? U().fromW(v) : U().fromL(v);
  };
  const pct = v => Math.round(v * 100) + '%';

  /* ---------------- elements ---------------- */
  const el = {
    palBtn: $('#palBtn'), palBtnText: $('#palBtnText'), palMenu: $('#palMenu'),
    products: $('#products'), prodCount: $('#prodCount'), sampleNote: $('#sampleNote'),
    tabs: $('#tabs'), status: $('#status'), canvas: $('#canvas'), stage: $('#stage'), tip: $('#tip'), empty: $('#empty'),
    step: $('#step'), stepText: $('#stepText'), play: $('#stepPlay'), warn: $('#warn'), facts: $('#facts'),
    levels: $('#levels'), toast: $('#toast'),
    sup: $('#optSupport'), supOut: $('#supOut'), heavy: $('#optHeavy'), interlock: $('#optInterlock'), weights: $('#optWeights'),
    palKeep: $('#palKeep'), palForm: $('#palForm'), palName: $('#palName'), palCancel: $('#palCancel'),
  };
  const weightsOn = () => state.options.useWeights !== false;
  if (framed) $('#printBtn').hidden = true;
  $('#exportBtn').textContent = framed ? 'Copy setup' : 'Export';

  /* ---------------- deleting saved box types and pallets ----------------
   * Only the × in the + Add box type list and in the pallet type list delete a saved one, and only after a second
   * click: the row turns into "Delete <name>? Delete / Cancel", with Cancel focused. Escape also cancels. */
  function askDelete(li, name, onDelete, onCancel) {
    li.classList.add('am-ask');
    li.askCancel = onCancel;
    li.innerHTML = `<span class="am-ask-q">Delete <b>${esc(name)}</b>?</span>` +
      '<span class="ask-btns"><button type="button" class="am-yes" data-ask="yes">Delete</button><button type="button" class="am-no" data-ask="no">Cancel</button></span>';
    li.addEventListener('click', function answer(e) {
      const a = e.target.closest('[data-ask]');
      if (!a) return;
      e.stopPropagation(); // keep the list open
      li.removeEventListener('click', answer);
      (a.dataset.ask === 'yes' ? onDelete : onCancel)();
    });
    $('.am-no', li).focus();
  }
  // Escape inside a "Delete …?" row cancels it rather than closing the list.
  function cancelAsk(e) {
    const ask = e.key === 'Escape' && e.target.closest && e.target.closest('.am-ask');
    if (!ask || !ask.askCancel) return false;
    e.stopPropagation();
    ask.askCancel();
    return true;
  }
  const rowOf = (menu, key) => { const x = $(`[data-forget="${CSS.escape(key)}"]`, menu); return x && x.closest('li'); };

  /* ---------------- saved pallets ----------------
   * Picking a saved pallet in the pallet type list fills in every pallet setting, and the × beside it in the
   * list deletes it (after asking). The bookmark beside the list saves the pallet under a name, is filled yellow
   * while a saved pallet is picked unchanged, and saves changes to it; it never deletes. */
  const storePallets = () => { try { localStorage.setItem(PAL_LIB, JSON.stringify(savedPallets)); } catch (e) { /* storage unavailable */ } };
  const palKey = name => 'name:' + name.trim().toLowerCase();
  const palFields = src => PAL_FIELDS.reduce((o, f) => { o[f] = Number.isFinite(+src[f]) ? +src[f] : 0; return o; }, {});
  // '' = not a saved pallet; 'same' = a saved pallet, unchanged; 'changed' = a saved pallet with other settings.
  function palletSavedState() {
    const sp = palOf(state.preset);
    if (!sp) return '';
    const now = palFields(state.pallet), was = palFields(sp);
    return PAL_FIELDS.every(f => Math.abs(now[f] - was[f]) < 1e-6) ? 'same' : 'changed';
  }
  const PAL_TIP = {
    '': 'Save this pallet to pick it again later',
    same: 'Saved. To delete it, use × in the pallet type list',
    changed: 'Save these changes to this saved pallet',
  };
  function paintPalletKeep() {
    const s = palletSavedState(), b = el.palKeep;
    b.classList.toggle('on', s === 'same');
    b.title = PAL_TIP[s];
    b.setAttribute('aria-label', PAL_TIP[s]);
  }
  // Pallet sizes written like the standard ones: "1200 × 800".
  const palSize = p => `${Math.round(+p.length)} × ${Math.round(+p.width)}`;
  const presetLabel = id => {
    const sp = palOf(id), p = PRESETS.find(x => x.id === id);
    return sp ? `${sp.name}, ${palSize(sp)}` : p ? p.label : 'Custom size';
  };

  /* The pallet type list opens under the Pallet heading: standard pallets, saved pallets (each with its delete
     button) and Custom size. */
  function renderPalletPicker() {
    el.palBtnText.textContent = presetLabel(state.preset);
    const item = (v, title, sub) => `<button type="button" class="am-item pm-item" data-pick="${esc(v)}" aria-current="${state.preset === v}">` +
      `<span class="am-t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></button>`;
    const w = weightsOn();
    const details = p => [palSize(p), `${nf(p.maxHeight, 0)} mm high`, +p.overhang > 0 ? `${nf(p.overhang, 0)} mm overhang` : '',
      w && +p.maxWeight > 0 ? `max ${fmtW(p.maxWeight)}` : ''].filter(Boolean).join(' · ');
    const named = savedPallets.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    el.palMenu.innerHTML =
      `<p class="am-h">Standard pallets</p><ul class="am-list">${PRESETS.filter(p => p.length).map(p => `<li>${item(p.id, p.label)}</li>`).join('')}</ul>` +
      '<p class="am-h">Saved pallets</p>' +
      (named.length
        ? `<ul class="am-list">${named.map(p => `<li>${item('saved:' + p.key, p.name, details(p))}` +
          `<button type="button" class="am-del" data-forget="${esc(p.key)}" title="Delete this saved pallet (asks first)" aria-label="Delete saved pallet ${esc(p.name)}">&times;</button></li>`).join('')}</ul>`
        : '<p class="pm-none">None yet. The bookmark beside the list saves the pallet you have set up.</p>') +
      `<ul class="am-list pm-other"><li>${item('custom', 'Custom size', 'Type your own size below')}</li></ul>`;
  }
  function openPalletMenu(open) {
    el.palMenu.hidden = !open;
    el.palBtn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    openSavePallet(false);
    renderPalletPicker();
    ($('.pm-item[aria-current=true]', el.palMenu) || $('.pm-item', el.palMenu)).focus();
  }
  // A saved pallet brings back every setting; a standard one sets its size and pallet height.
  function pickPallet(v) {
    const p = PRESETS.find(x => x.id === v), sp = palOf(v);
    state.preset = v;
    if (sp) Object.assign(state.pallet, palFields(sp));
    else if (p && p.length) Object.assign(state.pallet, { length: p.length, width: p.width, deckHeight: p.deckHeight });
    renderPallet();
    changed();
  }
  function deleteSavedPallet(key) {
    const sp = savedPallets.find(p => p.key === key);
    if (!sp) return;
    const before = savedPallets.slice(), preset = state.preset;
    savedPallets = savedPallets.filter(p => p !== sp);
    // The pallet settings stay as they are; the list just stops naming the deleted pallet.
    if (state.preset === 'saved:' + key) state.preset = presetFor(state.pallet);
    palletsChanged(); changed(false);
    toast(`Deleted saved pallet ${sp.name}`, () => { savedPallets = before; state.preset = preset; palletsChanged(); changed(false); });
  }
  el.palBtn.addEventListener('click', e => { e.stopPropagation(); openPalletMenu(el.palMenu.hidden); });
  el.palBtn.addEventListener('keydown', e => { if (e.key === 'ArrowDown' && el.palMenu.hidden) { e.preventDefault(); openPalletMenu(true); } });
  el.palMenu.addEventListener('click', e => {
    e.stopPropagation(); // a deleted row has left the page before the click would reach the document
    const del = e.target.closest('[data-forget]');
    if (del) {
      const key = del.dataset.forget, sp = savedPallets.find(p => p.key === key);
      if (!sp) return;
      renderPalletPicker(); // puts back any other row still asking
      askDelete(rowOf(el.palMenu, key), sp.name, () => {
        deleteSavedPallet(key);
        // Focus a pallet name, never another delete button.
        ($('.pm-item[data-pick^="saved:"]', el.palMenu) || $('.pm-item', el.palMenu)).focus();
      }, () => {
        renderPalletPicker();
        const x = $(`[data-forget="${CSS.escape(key)}"]`, el.palMenu);
        if (x) x.focus();
      });
      return;
    }
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    openPalletMenu(false);
    pickPallet(b.dataset.pick);
    el.palBtn.focus();
  });
  // Up and down arrows move through the list; Escape closes it.
  el.palMenu.addEventListener('keydown', e => {
    if (cancelAsk(e)) return;
    if (e.key === 'Escape') { openPalletMenu(false); el.palBtn.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = $$('.pm-item', el.palMenu), a = document.activeElement;
    let i = items.indexOf(a);
    if (i < 0 && a.closest('li')) i = items.indexOf($('.pm-item', a.closest('li')));
    e.preventDefault();
    items[clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, items.length - 1)].focus();
  });
  document.addEventListener('click', () => { if (!el.palMenu.hidden) openPalletMenu(false); });

  function palletsChanged() { storePallets(); renderPalletPicker(); paintPalletKeep(); }
  function openSavePallet(open) {
    el.palForm.hidden = !open;
    if (!open) return;
    if (!el.palMenu.hidden) { el.palMenu.hidden = true; el.palBtn.setAttribute('aria-expanded', 'false'); }
    const std = PRESETS.find(p => p.id === state.preset && p.length);
    el.palName.value = std ? std.label.split(',')[0] : `Custom ${palSize(state.pallet)}`;
    el.palName.focus();
    el.palName.select();
  }
  el.palKeep.addEventListener('click', () => {
    const s = palletSavedState(), sp = palOf(state.preset), before = savedPallets.slice(), preset = state.preset;
    const undo = () => { savedPallets = before; state.preset = preset; palletsChanged(); changed(false); };
    if (s === 'same') {
      toast(`${sp.name} is saved. To delete it, use × in the pallet type list.`); // the bookmark never deletes
    } else if (s === 'changed') {
      savedPallets = savedPallets.map(p => (p === sp ? Object.assign({ key: sp.key, name: sp.name }, palFields(state.pallet)) : p));
      palletsChanged(); changed(false);
      toast(`Updated saved pallet ${sp.name}`, undo);
    } else openSavePallet(el.palForm.hidden);
  });
  el.palForm.addEventListener('submit', e => {
    e.preventDefault();
    const name = el.palName.value.trim().slice(0, 40);
    if (!name) { el.palName.focus(); return; }
    const before = savedPallets.slice(), preset = state.preset, key = palKey(name);
    const had = savedPallets.some(p => p.key === key);
    savedPallets = savedPallets.filter(p => p.key !== key).concat(Object.assign({ key, name }, palFields(state.pallet)));
    state.preset = 'saved:' + key;
    openSavePallet(false);
    palletsChanged(); changed(false);
    el.palKeep.focus();
    toast(had ? `Updated saved pallet ${name}` : `Saved pallet ${name}. Pick it from the pallet type list.`,
      () => { savedPallets = before; state.preset = preset; palletsChanged(); changed(false); });
  });
  el.palCancel.addEventListener('click', () => { openSavePallet(false); el.palKeep.focus(); });
  el.palForm.addEventListener('keydown', e => { if (e.key === 'Escape') { openSavePallet(false); el.palKeep.focus(); } });

  /* ---------------- rendering the inputs ---------------- */
  function renderPallet() {
    for (const inp of $$('[data-p]')) inp.value = inVal(state.pallet[inp.dataset.p], inp.dataset.u);
    for (const i of $$('.uL')) i.textContent = U().len;
    for (const i of $$('.uW')) i.textContent = U().wt;
    renderPalletPicker();
    paintPalletKeep();
    el.sup.value = Math.round(state.options.minSupport * 100);
    el.supOut.textContent = el.sup.value + '%';
    el.heavy.checked = state.options.heavyBottom;
    el.interlock.checked = state.options.interlock;
    el.weights.checked = weightsOn();
    // Weights off hides every weight field, figure and column (see .wt in the styles).
    document.documentElement.classList.toggle('no-wt', !weightsOn());
  }

  // A box type's size as typed, length × width × height, in mm.
  const sizeText = p => (+p.length > 0 && +p.width > 0 && +p.height > 0
    ? `${fmtLn(p.length)} × ${fmtLn(p.width)} × ${fmtLn(p.height)} ${U().len}` : 'Size not set');
  const maxLoadHint = p => (p.stackable === false ? 'Nothing' : 'No limit');
  // A box type's name: the one the user gave it, or "Box A" from its place in the list.
  const NAME_MAX = 40;
  const customName = p => String(p.name == null ? '' : p.name).trim();
  const nameText = (p, i) => customName(p) || 'Box ' + letter(i);
  // Name fields grow with their text (for browsers without CSS field-sizing).
  const nameSize = (value, i) => Math.max(6, (value || 'Box ' + letter(i)).length + 1);

  /* ---------------- saved box types ----------------
   * Kept in this browser apart from the current load, so "Clear all", "Sample load" and imports leave them
   * alone. A saved box type keeps every setting except the quantity (name, size, weight, max on top, both ticks
   * and its colour); it is added back with a quantity of 1. It is matched by name, or by size when it has no
   * name of its own, so saving again updates it. The bookmark on a card only saves; a saved box type is deleted
   * with the × in the + Add box type list, after asking. */
  const LIB = 'pallet-stacker-saved-v1';
  const LIB_FIELDS = ['name', 'length', 'width', 'height', 'weight', 'maxLoad', 'upright', 'stackable'];
  let library = [];
  try {
    const l = JSON.parse(localStorage.getItem(LIB));
    // Box types saved before quantities were left out may still carry one: drop it.
    if (Array.isArray(l)) library = l.filter(e => e && +e.length > 0 && +e.width > 0 && +e.height > 0).map(({ qty, ...e }) => e);
  } catch (e) { /* nothing saved yet, or storage unavailable */ }
  const storeLibrary = () => { try { localStorage.setItem(LIB, JSON.stringify(library)); } catch (e) { /* storage unavailable */ } };
  const libKey = p => { const n = customName(p).toLowerCase(); return n ? 'name:' + n : `size:${+p.length}x${+p.width}x${+p.height}`; };
  const libEntry = p => ({
    key: libKey(p), name: customName(p), length: +p.length, width: +p.width, height: +p.height, weight: +p.weight || 0,
    maxLoad: p.maxLoad == null || p.maxLoad === '' ? null : +p.maxLoad,
    upright: p.upright !== false, stackable: p.stackable !== false, color: safeColor(p.color),
  });
  const libTitle = e => e.name || sizeText(e);
  // '' = not saved; 'same' = saved exactly like this; 'changed' = saved under this name with other settings.
  function savedState(p) {
    const e = library.find(x => x.key === libKey(p));
    if (!e) return '';
    const now = libEntry(p), str = v => String(v == null ? '' : v);
    return LIB_FIELDS.every(f => str(e[f]) === str(now[f])) ? 'same' : 'changed';
  }
  const KEEP_TIP = {
    '': 'Save this box type to add it again later',
    same: 'Saved. To delete it, use × in the + Add box type list',
    changed: 'Save these changes to your saved box type',
  };
  // The bookmark on each card: filled when the card matches its saved box type.
  function paintKeep(b, p) {
    const s = savedState(p);
    b.classList.toggle('on', s === 'same');
    b.title = KEEP_TIP[s];
    b.setAttribute('aria-label', KEEP_TIP[s]);
  }
  function refreshKeeps() {
    for (const li of $$('.prod', el.products)) {
      const p = state.products.find(x => x.id === li.dataset.id), b = $('[data-act=keep]', li);
      if (p && b) paintKeep(b, p);
    }
  }
  function libraryChanged() { storeLibrary(); refreshKeeps(); renderAddMenu(); }
  function saveBoxType(p) {
    const before = library.slice(), i = library.findIndex(e => e.key === libKey(p)), title = libTitle(libEntry(p));
    // Already saved like this: the bookmark never deletes, it only says where to.
    if (i >= 0 && savedState(p) === 'same') { toast(`${title} is saved. To delete it, use × in the + Add box type list.`); return; }
    let msg;
    if (i >= 0) { library[i] = libEntry(p); msg = `Updated saved box type ${title}`; }
    else { library.push(libEntry(p)); msg = `Saved ${title}. Add it again from + Add box type.`; }
    libraryChanged();
    toast(msg, () => { library = before; libraryChanged(); });
  }

  function renderProducts() {
    const u = U();
    const num = (p, k, kind, label, extra) =>
      `<label${kind === 'wt' ? ' class="wt"' : ''}>${label}<input type="number" inputmode="decimal" min="0" step="any" data-k="${k}" value="${k === 'maxLoad' && p.stackable === false ? '' : inVal(p[k], kind)}"${extra || ''}></label>`;
    el.products.innerHTML = state.products.map((p, i) => `
      <li class="prod" data-id="${esc(p.id)}">
        <div class="r1">
          <label class="chip" style="--c:${safeColor(p.color)}" title="Change colour">${letter(i)}<input type="color" data-k="color" value="${safeColor(p.color)}" aria-label="Colour for box ${letter(i)}"></label>
          <span class="ttl">
            <label class="rename" title="Rename this box type">
              <input class="bname" data-k="name" value="${esc(customName(p))}" placeholder="Box ${letter(i)}" maxlength="${NAME_MAX}" size="${nameSize(customName(p), i)}" autocomplete="off" spellcheck="false" aria-label="Name of box ${letter(i)}">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-8 8H2.5v-3z M9 4l3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
            </label>
            <b data-size>${esc(sizeText(p))}</b>
          </span>
          <button type="button" class="keep" data-act="keep"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.75h8v12.5l-4-3-4 3z"/></svg></button>
          <button type="button" class="del" data-act="del" aria-label="Remove ${esc(nameText(p, i))}">&times;</button>
        </div>
        <div class="r2">
          ${num(p, 'length', 'len', `Length (${u.len})`)}${num(p, 'width', 'len', `Width (${u.len})`)}${num(p, 'height', 'len', `Height (${u.len})`)}
          ${num(p, 'weight', 'wt', `Weight (${u.wt})`)}
          ${num(p, 'maxLoad', 'wt', `Max on top (${u.wt})`, ` placeholder="${maxLoadHint(p)}"${p.stackable === false ? ' disabled' : ''}`)}
          <label>Quantity<input type="number" inputmode="numeric" min="0" step="1" data-k="qty" value="${esc(p.qty)}"></label>
        </div>
        <div class="r3">
          <label class="tog"><input type="checkbox" data-k="upright" ${p.upright !== false ? 'checked' : ''}> Top only up</label>
          <label class="tog"><input type="checkbox" data-k="top" ${p.stackable === false ? 'checked' : ''}> Nothing on top</label>
          <span class="pinfo" data-info></span>
        </div>
      </li>`).join('');
    refreshKeeps();
    renderCount();
    el.sampleNote.hidden = !state.sample;
    productInfo();
  }
  function renderCount() {
    const n = state.products.length, boxes = state.products.reduce((t, p) => t + (Math.floor(+p.qty) || 0), 0);
    el.prodCount.textContent = n ? `${n} ${n === 1 ? 'type' : 'types'} · ${nf(boxes, 0)} boxes` : '';
  }

  // Per-product line under each card: layer pattern, which pallets, or why it could not be placed.
  function productInfo() {
    for (const li of $$('.prod', el.products)) {
      const id = li.dataset.id, info = $('[data-info]', li);
      let text = '', bad = false;
      if (result && result.ok) {
        const miss = result.unplaced.filter(u => u.pid === id);
        if (miss.length) { bad = true; text = miss.map(u => `${u.count} not placed: ${u.reason.toLowerCase()}`).join('; '); }
        else {
          const on = result.pallets.map((p, i) => (p.counts[id] ? i + 1 : 0)).filter(Boolean);
          const li2 = result.layerInfo[id];
          const parts = [];
          if (li2) parts.push(`${li2.perLayer} per layer`);
          if (on.length) parts.push((on.length > 1 ? 'pallets ' : 'pallet ') + on.join(', '));
          text = parts.join(' · ');
        }
      }
      info.textContent = text;
      info.classList.toggle('bad', bad);
      li.classList.toggle('problem', bad);
    }
  }

  /* ---------------- input events ---------------- */
  function changed(recalc) {
    save();
    closeClearAsk(false); // its box count may be out of date now
    // Any change to the load goes back to the best plan (see Regenerate).
    if (recalc !== false) { variant = 0; stopRegen(); schedule(); }
  }

  $('.setup').addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.p) {
      const v = parseIn(t.value, t.dataset.u);
      t.setAttribute('aria-invalid', String(v == null && t.value !== ''));
      if (v == null) return;
      state.pallet[t.dataset.p] = v;
      // A picked saved pallet stays picked while it is edited (its bookmark offers to save the changes);
      // otherwise the list follows the size typed.
      if (!palOf(state.preset) && ['length', 'width', 'deckHeight'].includes(t.dataset.p)) {
        state.preset = presetFor(state.pallet);
        renderPalletPicker();
      }
      paintPalletKeep();
      changed();
    } else if (t === el.sup) {
      state.options.minSupport = +t.value / 100;
      el.supOut.textContent = t.value + '%';
      changed();
    }
  });
  $('.setup').addEventListener('change', e => {
    const t = e.target;
    if (t === el.heavy) { state.options.heavyBottom = t.checked; changed(); }
    else if (t === el.weights) { state.options.useWeights = t.checked; renderPallet(); renderResult(true); renderAddMenu(); changed(); }
    else if (t === el.interlock) { state.options.interlock = t.checked; changed(); }
  });

  const prodOf = t => { const li = t.closest('.prod'); return li && state.products.find(p => p.id === li.dataset.id); };
  el.products.addEventListener('input', e => {
    const t = e.target, p = prodOf(t), k = t.dataset.k;
    if (!p || !k) return;
    state.sample = false;
    if (k === 'name') {
      // Names only label the plan; they never change the stacking, so no recalculation.
      p.name = t.value.slice(0, NAME_MAX);
      const i = state.products.indexOf(p);
      t.size = nameSize(t.value, i);
      $('[data-act=del]', t.closest('.prod')).setAttribute('aria-label', 'Remove ' + nameText(p, i));
      renderResult(true);
      changed(false);
      return;
    }
    if (k === 'color') {
      p.color = safeColor(t.value);
      t.closest('.chip').style.setProperty('--c', p.color);
      renderResult(true);
      changed(false);
      return;
    }
    if (k === 'upright' || k === 'top') return;
    if (k === 'maxLoad' && t.value.trim() === '' && !(t.validity && t.validity.badInput)) {
      p.maxLoad = null; // blank: no limit
      t.setAttribute('aria-invalid', 'false');
      changed();
      return;
    }
    let v;
    if (k === 'qty') { v = parseInt(t.value, 10); if (!(v >= 0)) v = null; }
    else v = parseIn(t.value, k === 'weight' || k === 'maxLoad' ? 'wt' : 'len');
    t.setAttribute('aria-invalid', String(v == null && t.value !== ''));
    if (v == null) return;
    p[k] = v;
    if (k === 'qty') renderCount();
    if (k === 'length' || k === 'width' || k === 'height') $('[data-size]', t.closest('.prod')).textContent = sizeText(p);
    changed();
  });
  el.products.addEventListener('change', e => {
    const t = e.target, p = prodOf(t), k = t.dataset.k;
    if (!p) return;
    if (k === 'name') { p.name = customName(p); t.value = p.name; changed(false); }
    if (k === 'upright') { p.upright = t.checked; state.sample = false; changed(); }
    if (k === 'top') {
      p.stackable = !t.checked;
      state.sample = false;
      // While "nothing on top" is ticked the limit field is off and blank; the limit comes back when unticked.
      const ml = $('[data-k=maxLoad]', t.closest('.prod'));
      ml.disabled = !p.stackable;
      ml.placeholder = maxLoadHint(p);
      ml.value = p.stackable ? inVal(p.maxLoad, 'wt') : '';
      changed();
    }
  });
  // After any edit on a card, show whether it still matches its saved box type (these run after the above).
  const repaintKeep = e => {
    const li = e.target.closest('.prod'), p = prodOf(e.target), b = li && $('[data-act=keep]', li);
    if (p && b) paintKeep(b, p);
  };
  el.products.addEventListener('input', repaintKeep);
  el.products.addEventListener('change', repaintKeep);
  // Enter in a name field finishes the rename.
  el.products.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset.k === 'name') { e.preventDefault(); e.target.blur(); }
    // Escape while a card asks "Remove …?" keeps the box type.
    const asking = e.key === 'Escape' && e.target.closest('.prod.asking');
    if (asking) { e.preventDefault(); cancelRemove(asking, true); }
  });
  el.products.addEventListener('click', e => {
    const k = e.target.closest('[data-act=keep]');
    if (k) { saveBoxType(prodOf(k)); return; }
    const yes = e.target.closest('[data-act=del-yes]');
    if (yes) { removeBoxType(prodOf(yes)); return; }
    const no = e.target.closest('[data-act=del-no]');
    if (no) { cancelRemove(no.closest('.prod'), true); return; }
    const b = e.target.closest('[data-act=del]');
    if (b) askRemove(b.closest('.prod'));
  });
  // The × on a card asks first: a bar across the top of the card, "Remove <name> from this load?", with Cancel
  // focused. Only one card asks at a time.
  function askRemove(li) {
    for (const other of $$('.prod.asking', el.products)) cancelRemove(other, false);
    const p = prodOf(li), i = state.products.indexOf(p);
    li.classList.add('asking');
    li.insertAdjacentHTML('afterbegin', `<div class="prod-ask"><span>Remove <b>${esc(nameText(p, i))}</b> (${esc(sizeText(p))}) from this load?</span>` +
      '<span class="ask-btns"><button type="button" class="am-yes" data-act="del-yes">Remove</button><button type="button" class="am-no" data-act="del-no">Cancel</button></span></div>');
    $('[data-act=del-no]', li).focus();
  }
  function cancelRemove(li, refocus) {
    const bar = $('.prod-ask', li);
    if (bar) bar.remove();
    li.classList.remove('asking');
    if (refocus) $('[data-act=del]', li).focus();
  }
  function removeBoxType(p) {
    const i = state.products.indexOf(p);
    if (i < 0) return;
    const before = snapshotProducts();
    const label = `${nameText(p, i)} (${sizeText(p)})`;
    state.products = state.products.filter(x => x !== p);
    state.sample = false;
    renderProducts();
    changed();
    toast(`Removed ${label}`, () => restoreProducts(before));
    // Keep the keyboard nearby: the card that took its place, the one before, or the add button.
    const next = el.products.children[Math.min(i, state.products.length - 1)];
    (next ? $('[data-act=del]', next) : $('#addProd')).focus();
  }
  /* "+ Add box type": with nothing saved it adds a blank box type straight away; otherwise it opens a list of
     a blank one and every saved box type. */
  const addBtn = $('#addProd'), addMenu = $('#addMenu'), savedList = $('#savedList');
  function renderAddMenu() {
    const has = library.length > 0;
    addBtn.innerHTML = '+ Add box type' + (has ? ' <span class="caret" aria-hidden="true">&#9662;</span>' : '');
    if (has) addBtn.setAttribute('aria-expanded', String(!addMenu.hidden));
    else { addBtn.removeAttribute('aria-expanded'); addMenu.hidden = true; }
    const w = weightsOn();
    const rows = library.slice().sort((a, b) => libTitle(a).localeCompare(libTitle(b), undefined, { numeric: true, sensitivity: 'base' }));
    savedList.innerHTML = rows.map(e => {
      const bits = [];
      if (e.name) bits.push(sizeText(e));
      if (w) bits.push(fmtW(e.weight));
      if (w && e.stackable && e.maxLoad != null) bits.push(`max ${fmtW(e.maxLoad)} on top`);
      if (!e.stackable) bits.push('nothing on top');
      if (!e.upright) bits.push('any side up');
      return `<li><button type="button" class="am-item" data-add="${esc(e.key)}"><span class="sw" style="--c:${safeColor(e.color)}"></span>` +
        `<span class="am-t"><b>${esc(libTitle(e))}</b><small>${esc(bits.join(' · '))}</small></span></button>` +
        `<button type="button" class="am-del" data-forget="${esc(e.key)}" title="Delete this saved box type (asks first)" aria-label="Delete saved box type ${esc(libTitle(e))}">&times;</button></li>`;
    }).join('');
  }
  function openAddMenu(open) {
    addMenu.hidden = !open;
    if (library.length) addBtn.setAttribute('aria-expanded', String(open));
    if (open) { addMenu.scrollIntoView({ block: 'nearest' }); $('.am-blank', addMenu).focus(); }
  }
  function addCard(p, focusKey) {
    state.products.push(Object.assign({ id: newId() }, p, { color: p.color || nextColor(state.products) }));
    state.sample = false;
    renderProducts();
    changed();
    const li = el.products.lastElementChild;
    if (li) { li.scrollIntoView({ block: 'nearest' }); const f = $(`[data-k=${focusKey}]`, li); f.focus(); f.select(); }
  }
  const addBlank = () => addCard({ length: 400, width: 300, height: 250, weight: 5, maxLoad: null, qty: 10, upright: true, stackable: true }, 'length');
  function addSaved(e) {
    if (!e) return;
    const color = safeColor(e.color), taken = state.products.some(p => safeColor(p.color) === color);
    // A saved box type comes back with every saved setting and a quantity of 1, ready to change for this load.
    addCard({
      name: e.name, length: e.length, width: e.width, height: e.height, weight: e.weight, maxLoad: e.maxLoad,
      qty: 1, upright: e.upright, stackable: e.stackable, color: taken ? null : color,
    }, 'qty');
  }
  addBtn.addEventListener('click', () => { if (!library.length) addBlank(); else openAddMenu(addMenu.hidden); });
  addMenu.addEventListener('click', e => {
    const forget = e.target.closest('[data-forget]');
    if (forget) {
      const key = forget.dataset.forget, entry = library.find(x => x.key === key);
      if (!entry) return;
      renderAddMenu(); // puts back any other row still asking
      askDelete(rowOf(addMenu, key), libTitle(entry), () => {
        const before = library.slice();
        library = library.filter(x => x.key !== key);
        libraryChanged();
        toast(`Deleted saved box type ${libTitle(entry)}`, () => { library = before; libraryChanged(); });
        (library.length ? $('.am-blank', addMenu) : addBtn).focus();
      }, () => {
        renderAddMenu();
        const x = $(`[data-forget="${CSS.escape(key)}"]`, addMenu);
        if (x) x.focus();
      });
      return;
    }
    const b = e.target.closest('[data-add]');
    if (!b) return;
    openAddMenu(false);
    if (b.dataset.add === 'blank') addBlank(); else addSaved(library.find(x => x.key === b.dataset.add));
  });
  // Clicks inside the add area never close the list (a removed row is gone from the page by the time the
  // click reaches the document); clicks anywhere else do, and so does Escape.
  $('.addwrap').addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', () => { if (!addMenu.hidden) openAddMenu(false); });
  $('.addwrap').addEventListener('keydown', e => {
    if (cancelAsk(e)) return;
    if (e.key === 'Escape' && !addMenu.hidden) { openAddMenu(false); addBtn.focus(); }
  });

  /* Clear all asks first, in a bar under it, with Cancel focused; Escape or pressing Clear all again cancels. */
  const clearBtn = $('#clearBtn'), clearAsk = $('#clearAsk');
  function closeClearAsk(refocus) {
    if (clearAsk.hidden) return;
    clearAsk.hidden = true;
    clearAsk.innerHTML = '';
    clearBtn.setAttribute('aria-expanded', 'false');
    if (refocus) clearBtn.focus();
  }
  clearBtn.addEventListener('click', () => {
    if (!state.products.length) return;
    if (!clearAsk.hidden) { closeClearAsk(true); return; }
    const n = state.products.length, boxes = state.products.reduce((t, p) => t + (Math.floor(+p.qty) || 0), 0);
    clearAsk.innerHTML = `<span>Remove all <b>${n} box ${n === 1 ? 'type' : 'types'}</b> (${nf(boxes, 0)} boxes) from this load?</span>` +
      '<span class="ask-btns"><button type="button" class="am-yes" data-clear="yes">Clear all</button><button type="button" class="am-no" data-clear="no">Cancel</button></span>';
    clearAsk.hidden = false;
    clearBtn.setAttribute('aria-expanded', 'true');
    $('[data-clear=no]', clearAsk).focus();
  });
  clearAsk.addEventListener('click', e => {
    const a = e.target.closest('[data-clear]');
    if (!a) return;
    if (a.dataset.clear === 'no') { closeClearAsk(true); return; }
    closeClearAsk(false);
    const before = snapshotProducts();
    state.products = [];
    state.sample = false;
    renderProducts(); changed();
    toast('All box types cleared', () => restoreProducts(before));
    clearBtn.focus();
  });
  clearAsk.addEventListener('keydown', e => { if (e.key === 'Escape') closeClearAsk(true); });

  function snapshotProducts() { return { products: JSON.parse(JSON.stringify(state.products)), sample: state.sample }; }
  function restoreProducts(s) { state.products = s.products; state.sample = s.sample; renderProducts(); changed(); }

  /* ---------------- toast ---------------- */
  let toastTimer = 0;
  function toast(msg, undo) {
    el.toast.innerHTML = `<span>${esc(msg)}</span>` + (undo ? '<button type="button">Undo</button>' : '');
    el.toast.hidden = false;
    if (undo) $('button', el.toast).onclick = () => { el.toast.hidden = true; undo(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, undo ? 8000 : 3500);
  }

  /* ---------------- calculation (Web Worker, with a main-thread fallback) ---------------- */
  let result = null, calcInput = null, job = 0, timer = 0, worker = null, workerOK = true, busy = false, pendingInput = null;
  let resultSeq = 0;
  // "Regenerate" asks the engine for the next plan that ties with the best one: every box placed, the same
  // number of pallets (options.variant: 0 = the best plan, 1 = the next, and round again).
  let variant = 0, regenerating = false, regenShownAt = 0, regenTimer = 0;
  const regenBtn = $('#regenBtn'), regenEl = $('#regen');

  function buildInput() {
    return {
      pallet: Object.assign({}, state.pallet),
      options: Object.assign({}, state.options, { variant }),
      products: state.products.map((p, i) => ({
        id: p.id, name: nameText(p, i), length: +p.length, width: +p.width, height: +p.height,
        weight: +p.weight || 0, qty: Math.floor(+p.qty) || 0, upright: p.upright !== false, stackable: p.stackable !== false,
        maxLoad: p.maxLoad == null || p.maxLoad === '' || !Number.isFinite(+p.maxLoad) ? null : +p.maxLoad,
      })),
    };
  }
  function makeWorker() {
    try {
      const src = 'self.PalletPacker=(' + window.PalletPackerFactory.toString() + ')();' +
        'self.onmessage=function(e){var r;try{r=self.PalletPacker.solve(e.data.input)}catch(err){r={ok:false,error:String(err&&err.message||err)}}self.postMessage({id:e.data.id,result:r})};';
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = e => { busy = false; if (e.data.id === job) done(e.data.result); };
      w.onerror = e => { e.preventDefault && e.preventDefault(); workerOK = false; worker = null; busy = false; inline(pendingInput); };
      return w;
    } catch (e) { workerOK = false; return null; }
  }
  function schedule() {
    clearTimeout(timer);
    setStatus('busy', 'Working it out…');
    timer = setTimeout(calc, 300);
  }
  function calc() {
    const input = buildInput();
    pendingInput = input;
    job++;
    if (workerOK && window.PalletPackerFactory && window.Worker && window.Blob) {
      if (busy && worker) { worker.terminate(); worker = null; }
      if (!worker) worker = makeWorker();
      if (worker) { busy = true; worker.postMessage({ id: job, input }); return; }
    }
    inline(input);
  }
  function inline(input) {
    const id = job;
    setTimeout(() => {
      if (id !== job) return;
      let r;
      try { r = window.PalletPacker.solve(input || buildInput()); } catch (e) { r = { ok: false, error: e.message }; }
      done(r);
    }, 16);
  }
  function done(r) {
    const regen = regenerating;
    stopRegen();
    if (!r || !r.ok) { setStatus('err', (r && r.error) || 'Something went wrong.'); return; }
    calcInput = pendingInput;
    r.seq = ++resultSeq;
    result = r;
    current = clamp(current, 0, Math.max(0, r.pallets.length - 1));
    setStatus('', regen && r.plan ? planNote(r) : `Updated in ${r.ms < 1000 ? r.ms + ' ms' : (r.ms / 1000).toFixed(1) + ' s'}`);
    renderResult(false);
  }
  function planNote(r) {
    const n = r.totals.pallets, on = `on ${n} ${n === 1 ? 'pallet' : 'pallets'}`;
    return r.plan.of > 1 ? `Plan ${r.plan.option} of ${r.plan.of} ${on}${r.plan.option === 1 ? ' (the best)' : ''}` : `No other plan found ${on}`;
  }

  /* Regenerate: a loading graphic covers the 3D view while the next plan is worked out. */
  const canRegen = () => !!(result && result.ok && result.pallets.length);
  function startRegen() {
    if (!canRegen() || regenerating) return;
    variant++;
    regenerating = true;
    clearTimeout(regenTimer);
    clearTimeout(timer);
    stopPlay();
    regenEl.hidden = false;
    regenShownAt = Date.now();
    regenBtn.disabled = true;
    regenBtn.setAttribute('aria-busy', 'true');
    setStatus('busy', 'Working out another plan…');
    calc();
  }
  // The graphic stays up for at least 0.7 s, so even a quick answer reads as a fresh plan.
  function stopRegen() {
    regenerating = false;
    if (regenEl.hidden) return;
    clearTimeout(regenTimer);
    regenTimer = setTimeout(() => {
      regenEl.hidden = true;
      regenBtn.removeAttribute('aria-busy');
      regenBtn.disabled = !canRegen();
    }, Math.max(0, 700 - (Date.now() - regenShownAt)));
  }
  regenBtn.addEventListener('click', startRegen);
  function setStatus(kind, text) {
    el.status.className = 'status' + (kind ? ' ' + kind : '');
    el.status.textContent = text;
  }

  /* ---------------- results ---------------- */
  let current = 0, step = 0, playTimer = 0, viewer = null;
  const productById = id => state.products.find(p => p.id === id);
  const colorOf = id => { const p = productById(id); return p ? safeColor(p.color) : '#888888'; };
  const sizeOf = id => { const p = productById(id); return p ? sizeText(p) : 'removed box type'; };
  const letterOf = id => { const i = state.products.findIndex(p => p.id === id); return i < 0 ? '?' : letter(i); };
  const nameOf = id => { const i = state.products.findIndex(p => p.id === id); return i < 0 ? 'Removed box type' : nameText(state.products[i], i); };
  // Next to a letter chip: the name and size, or the size alone when the box type has no name of its own
  // (the chip already says "A").
  const labelHtml = id => {
    const p = productById(id), n = p ? customName(p) : '';
    return n ? `${esc(n)} <span class="sz">${esc(sizeOf(id))}</span>` : esc(sizeOf(id));
  };
  const labelText = id => { const p = productById(id), n = p ? customName(p) : ''; return n ? `${n}, ${sizeOf(id)}` : sizeOf(id); };
  const dims = () => {
    const p = (calcInput || buildInput()).pallet;
    return { length: +p.length, width: +p.width, deck: +p.deckHeight || 0, overhang: +p.overhang || 0, tare: +p.palletWeight || 0, maxHeight: +p.maxHeight };
  };
  const chip = id => `<span class="dot" style="--c:${colorOf(id)}">${esc(letterOf(id))}</span>`;

  function renderResult(cosmetic) {
    productInfo();
    renderKpis();
    const r = result;
    const has = r && r.ok && r.pallets.length > 0;
    el.empty.hidden = has;
    if (!regenerating && regenEl.hidden) regenBtn.disabled = !has;
    if (!has) {
      el.empty.textContent = !state.products.length ? 'Add a box type to see the stacking plan.'
        : !r ? 'Working out the best stack…' : 'Nothing could be placed. Check the sizes and limits.';
      el.tabs.innerHTML = ''; el.facts.innerHTML = ''; el.levels.innerHTML = '';
      el.step.max = 0; el.stepText.textContent = '';
      renderWarn();
      if (viewer) viewer.setScene({ length: dims().length, width: dims().width, deck: dims().deck, overhang: dims().overhang, loadHeight: 0, boxes: [] }, true);
      return;
    }
    const many = r.pallets.length > 6;
    el.tabs.innerHTML = r.pallets.map((p, i) =>
      `<button type="button" role="tab" aria-selected="${i === current}" data-i="${i}" aria-label="Pallet ${i + 1}, ${p.boxes.length} boxes">${many ? i + 1 : 'Pallet ' + (i + 1)}${many ? '' : `<small>${p.boxes.length}</small>`}</button>`).join('');
    renderWarn();
    renderPalletView(cosmetic);
  }

  function renderKpis() {
    const r = result && result.ok ? result : null;
    $('#kPallets').textContent = r ? nf(r.totals.pallets, 0) : '–';
    $('#kWeight').textContent = r ? fmtW(r.totals.weight) : '–';
  }

  function renderWarn() {
    const r = result;
    if (!r || !r.ok || !r.unplaced.length) { el.warn.innerHTML = ''; el.warn.className = ''; return; }
    const n = r.unplaced.reduce((t, u) => t + u.count, 0);
    el.warn.className = 'warn';
    el.warn.innerHTML = `<h3>${nf(n, 0)} ${n === 1 ? 'box' : 'boxes'} could not be stacked</h3><ul>` +
      r.unplaced.map(u => `<li>${u.count} × ${esc(nameOf(u.pid))} (${esc(sizeOf(u.pid))}): ${esc(u.reason.toLowerCase())}</li>`).join('') + '</ul>';
  }

  function sceneFor(i) {
    const d = dims(), p = result.pallets[i];
    return {
      length: d.length, width: d.width, deck: d.deck, overhang: d.overhang, loadHeight: p.loadHeight,
      boxes: p.boxes.map(b => Object.assign({}, b, { color: colorOf(b.pid) })),
    };
  }

  let shownKey = '';
  function renderPalletView(cosmetic) {
    const p = result.pallets[current], d = dims();
    const key = result.seq + ':' + current; // a new result (a regenerated plan too) starts the view afresh
    const fresh = key !== shownKey;
    shownKey = key;
    if (viewer) viewer.setScene(sceneFor(current), !fresh || !!cosmetic || viewer.seen);
    if (viewer) viewer.seen = true;
    if (fresh) step = p.boxes.length;
    stopPlay();
    el.step.max = p.boxes.length;
    renderFacts(p, d);
    renderLevels(p, d);
    setStep(step);
  }

  function renderFacts(p, d) {
    const off = Math.hypot(p.cogOffset.x, p.cogOffset.y);
    el.facts.innerHTML = `
      <dl class="figs">
        <div><dt>Height with pallet</dt><dd>${fmtLn(p.totalHeight)}<small>${U().len}</small></dd></div>
        <div class="wt"><dt>Gross weight</dt><dd>${fmtWn(p.weight + d.tare)}<small>${U().wt}</small></dd></div>
        <div><dt>Space used</dt><dd>${pct(p.spaceUsed)}<small>of the limit</small></dd></div>
        <div><dt>Boxes</dt><dd>${nf(p.boxes.length, 0)}<small>on ${p.levels.length} ${p.levels.length === 1 ? 'level' : 'levels'}</small></dd></div>
        <div><dt>${weightsOn() ? 'Weight' : 'Load'} off centre</dt><dd>${fmtLn(off)}<small>${U().len}</small></dd></div>
        <div><dt>Least support</dt><dd>${p.minSupport}%<small>of a base</small></dd></div>
      </dl>
      ${mixTable(p)}`;
  }

  // Box types on a pallet: how many, their weight, and the most weight resting on any one of those boxes
  // (against its "max on top" limit, when it has one).
  function mixTable(p) {
    const idx = id => state.products.findIndex(x => x.id === id);
    const ids = Object.keys(p.counts).sort((a, b) => idx(a) - idx(b));
    const rows = ids.map(id => {
      const bs = p.boxes.filter(b => b.pid === id);
      const wt = bs.reduce((t, b) => t + b.wt, 0), most = Math.max(...bs.map(b => b.load || 0)), lim = bs[0].maxLoad;
      const onTop = lim === 0 ? '–' : lim ? `${fmtWn(most)} / ${fmtW(lim)}` : most < 0.05 ? '–' : fmtW(most);
      return `<tr><td>${chip(id)}${labelHtml(id)}</td><td class="n">${p.counts[id]}</td><td class="n wt">${fmtW(wt)}</td><td class="n wt">${onTop}</td></tr>`;
    });
    return `<table class="mix">
      <thead><tr><th>Box type</th><th class="n">Boxes</th><th class="n wt">Weight</th>
        <th class="n wt" title="The most weight resting on any one box of this type, and its limit">Most on top</th></tr></thead>
      <tbody>${rows.join('')}</tbody></table>`;
  }

  /* Top-down drawing of one level: boxes on this level in colour, what they stand among greyed out. */
  function levelSvg(p, li, d) {
    const L = d.length, W = d.width, o = d.overhang, pad = 30 + o;
    const vbW = L + 2 * pad, fs = vbW * 0.075, vbH = W + 2 * pad + fs * 1.3;
    const z = p.levels[li].z, Y = (y, h) => W - y - h;
    let s = `<svg viewBox="${-pad} ${-pad} ${vbW} ${vbH}" role="img" aria-label="Level ${li + 1} from above">`;
    s += `<rect class="deck" x="0" y="0" width="${L}" height="${W}" stroke-width="${fs * 0.08}"/>`;
    for (const b of p.boxes) {
      if (b.z < z && b.z + b.dz >= z) s += `<rect class="below" x="${b.x}" y="${Y(b.y, b.dy)}" width="${b.dx}" height="${b.dy}" stroke-width="${fs * 0.06}"/>`;
    }
    for (const b of p.boxes) {
      if (b.z !== z) continue;
      s += `<rect class="bx" data-step="${b.step}" x="${b.x}" y="${Y(b.y, b.dy)}" width="${b.dx}" height="${b.dy}" fill="${colorOf(b.pid)}" stroke-width="${fs * 0.1}"/>`;
      const t = Math.min(fs, Math.min(b.dx, b.dy) * 0.62);
      if (t > fs * 0.42) s += `<text x="${b.x + b.dx / 2}" y="${Y(b.y, b.dy) + b.dy / 2}" font-size="${t}">${esc(letterOf(b.pid))}</text>`;
    }
    s += `<text class="front" x="${L / 2}" y="${W + pad * 0.4 + fs * 0.75}" font-size="${fs * 0.72}">Front</text></svg>`;
    return s;
  }
  function levelCaption(p, li, d) {
    const z = p.levels[li].z, counts = {};
    for (const b of p.boxes) if (b.z === z) counts[b.pid] = (counts[b.pid] || 0) + 1;
    const where = z === 0 ? 'on the pallet' : fmtL(z) + ' up';
    const list = Object.keys(counts).map(id => `${letterOf(id)} × ${counts[id]}`).join(' · ');
    return { where, list, n: p.levels[li].steps.length };
  }
  function renderLevels(p, d) {
    el.levels.innerHTML = p.levels.map((lv, li) => {
      const c = levelCaption(p, li, d);
      return `<button type="button" class="lvl" data-li="${li}" aria-label="Level ${li + 1}, ${c.n} boxes, ${c.where}. Show the build up to here.">
        <h3>Level ${li + 1}<span>${esc(c.where)}</span></h3>${levelSvg(p, li, d)}<p>${c.n} ${c.n === 1 ? 'box' : 'boxes'}: ${esc(c.list)}</p></button>`;
    }).join('');
  }

  /* ---------------- build steps ---------------- */
  function setStep(s) {
    if (!result || !result.ok || !result.pallets[current]) return;
    const p = result.pallets[current], n = p.boxes.length;
    step = clamp(s, 0, n);
    el.step.value = step;
    if (viewer) viewer.setStep(step, step < n);
    let html;
    if (step === n) html = `<b>All ${n} boxes.</b> Use ‹ › or play to see the order to load them.`;
    else if (step === 0) html = '<b>Empty pallet.</b> Press play to watch it being built.';
    else {
      const b = p.boxes[step - 1];
      html = `<b>Box ${step} of ${n}:</b> ${chip(b.pid)}${esc(labelText(b.pid))}, level ${b.level + 1}, ` +
        `${fmtL(Math.max(0, b.x))} from the left and ${fmtL(Math.max(0, b.y))} from the front`;
    }
    el.stepText.innerHTML = html;
    const cur = step > 0 && step < n ? p.boxes[step - 1] : null;
    for (const c of $$('.lvl', el.levels)) c.classList.toggle('on', !!cur && +c.dataset.li === cur.level);
    for (const r of $$('.bx.cur', el.levels)) r.classList.remove('cur');
    if (cur) { const r = $(`.bx[data-step="${cur.step}"]`, el.levels); if (r) r.classList.add('cur'); }
  }
  function stopPlay() {
    if (playTimer) { clearInterval(playTimer); playTimer = 0; }
    el.play.innerHTML = '&#9654;';
    el.play.setAttribute('aria-label', 'Play the build sequence');
  }
  el.play.addEventListener('click', () => {
    if (playTimer) { stopPlay(); return; }
    if (!result || !result.ok || !result.pallets[current]) return;
    const n = result.pallets[current].boxes.length;
    if (step >= n) setStep(0);
    el.play.innerHTML = '&#10074;&#10074;';
    el.play.setAttribute('aria-label', 'Pause');
    playTimer = setInterval(() => { setStep(step + 1); if (step >= n) stopPlay(); }, n > 120 ? 120 : 260);
  });
  $('#stepPrev').addEventListener('click', () => { stopPlay(); setStep(step - 1); });
  $('#stepNext').addEventListener('click', () => { stopPlay(); setStep(step + 1); });
  el.step.addEventListener('input', () => { stopPlay(); setStep(+el.step.value); });
  el.levels.addEventListener('click', e => {
    const c = e.target.closest('.lvl');
    if (!c) return;
    stopPlay();
    const lv = result.pallets[current].levels[+c.dataset.li];
    setStep(lv.steps[lv.steps.length - 1]);
    for (const x of $$('.lvl', el.levels)) x.classList.toggle('on', x === c);
  });
  el.tabs.addEventListener('click', e => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    current = +b.dataset.i;
    for (const t of $$('[role=tab]', el.tabs)) t.setAttribute('aria-selected', String(t === b));
    renderPalletView(false);
  });
  el.tabs.addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = $$('[role=tab]', el.tabs), i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const j = clamp(i + (e.key === 'ArrowRight' ? 1 : -1), 0, tabs.length - 1);
    tabs[j].focus(); tabs[j].click();
  });

  /* ---------------- 3D view ---------------- */
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.appendChild(probe);
  const cssColor = v => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };
  function themeViewer() {
    if (viewer) viewer.setColors({ bg: cssColor('--stage'), floor: cssColor('--floor'), tape: '#ffcc00', hi: '#ffcc00', wood: '#c99a5e' });
  }
  try { viewer = window.createPalletViewer(el.canvas, { onHover: showTip }); } catch (e) { viewer = null; }
  if (!viewer) $('#nogl').hidden = false;
  themeViewer();
  if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeViewer);
  new MutationObserver(themeViewer).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });

  for (const b of $$('.views button')) {
    b.addEventListener('click', () => {
      for (const x of $$('.views button')) x.classList.toggle('on', x === b);
      if (viewer) viewer.setView(b.dataset.view);
    });
  }
  function showTip(b, x, y) {
    if (!b) { el.tip.hidden = true; return; }
    const sr = el.stage.getBoundingClientRect();
    const onTop = b.maxLoad === 0 ? 'Nothing on top'
      : `${fmtW(b.load || 0)} on top` + (b.maxLoad ? ` (max ${fmtW(b.maxLoad)})` : '');
    const w = weightsOn();
    el.tip.innerHTML = `<b>${chip(b.pid)}${esc(nameOf(b.pid))}</b>` +
      `<span>${esc(sizeOf(b.pid))}${w ? ' · ' + fmtW(b.wt) : ''}</span><br>` +
      `<span>Box ${b.step}, level ${b.level + 1} · ${b.support}% supported</span>` +
      (w ? `<br><span>${esc(onTop)}</span>` : '');
    el.tip.hidden = false;
    const tw = el.tip.offsetWidth, th = el.tip.offsetHeight;
    let left = x - sr.left + 16, top = y - sr.top + 16;
    if (left + tw > sr.width - 8) left = x - sr.left - tw - 16;
    if (top + th > sr.height - 8) top = y - sr.top - th - 16;
    el.tip.style.left = Math.max(8, left) + 'px';
    el.tip.style.top = Math.max(8, top) + 'px';
  }

  /* ---------------- copy, export, import ---------------- */
  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg); return; } catch (e) { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    toast(ok ? msg : 'Copying is blocked here. Select the text and copy it yourself.');
  }
  function summaryText() {
    const r = result;
    if (!r || !r.ok) return '';
    const d = dims(), lines = [`Pallet Stacker plan: ${r.totals.pallets} ${r.totals.pallets === 1 ? 'pallet' : 'pallets'}, ${r.totals.placed} of ${r.totals.boxes} boxes stacked`];
    r.pallets.forEach((p, i) => {
      lines.push('', `Pallet ${i + 1} of ${r.pallets.length}: ${p.boxes.length} boxes, ${fmtL(p.totalHeight)} high with pallet` + (weightsOn() ? `, ${fmtW(p.weight + d.tare)} gross` : ''));
      for (const id of Object.keys(p.counts)) lines.push(`  ${letterOf(id)}  ${labelText(id)}: ${p.counts[id]} ${p.counts[id] === 1 ? 'box' : 'boxes'}`);
    });
    if (r.unplaced.length) {
      lines.push('', 'Not stacked:');
      for (const u of r.unplaced) lines.push(`  ${letterOf(u.pid)}  ${labelText(u.pid)}: ${u.count} ${u.count === 1 ? 'box' : 'boxes'}, ${u.reason.toLowerCase()}`);
    }
    return lines.join('\n').replace(/ /g, ' ');
  }
  $('#copyBtn').addEventListener('click', () => copyText(summaryText(), 'Plan summary copied'));
  $('#exportBtn').addEventListener('click', () => {
    // Sizes in mm and weights in kg.
    const data = { app: 'Pallet Stacker', version: 2, units: 'metric', pallet: state.pallet, options: state.options,
      boxTypes: state.products.map(p => ({ name: customName(p), length: p.length, width: p.width, height: p.height, weight: p.weight, maxLoad: p.maxLoad == null ? null : p.maxLoad, qty: p.qty, upright: p.upright, stackable: p.stackable, color: p.color })) };
    const json = JSON.stringify(data, null, 2);
    if (framed) { copyText(json, 'Setup copied. Paste it into Paste or import to load it again.'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = 'pallet-setup.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  const dlg = $('#importDlg');
  $('#importBtn').addEventListener('click', () => {
    $('#impMsg').textContent = ''; $('#impMsg').className = 'imp-msg';
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    $('#impText').focus();
  });
  $('#impCancel').addEventListener('click', () => dlg.close ? dlg.close() : dlg.removeAttribute('open'));
  $('#impFile').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { $('#impText').value = String(rd.result || ''); };
    rd.readAsText(f);
  });
  $('#impForm').addEventListener('submit', e => {
    e.preventDefault();
    const out = parseImport($('#impText').value);
    const msg = $('#impMsg');
    if (out.error) { msg.className = 'imp-msg'; msg.textContent = out.error; return; }
    const before = snapshotProducts();
    for (const p of out.products) if (p.maxLoad === 0) { p.stackable = false; p.maxLoad = null; } // 0 on top = nothing on top
    if (out.setup) {
      if (out.setup.pallet) Object.assign(state.pallet, out.setup.pallet);
      if (out.setup.options) Object.assign(state.options, out.setup.options);
      state.preset = presetFor(state.pallet);
    }
    const fresh = out.products.reduce((acc, p) => { acc.push(Object.assign({ id: newId(), upright: true, stackable: true, maxLoad: null }, p, { color: safeColor(p.color) !== '#888888' ? p.color : nextColor(($('#impReplace').checked ? [] : state.products).concat(acc)) })); return acc; }, []);
    state.products = $('#impReplace').checked ? fresh : state.products.concat(fresh);
    state.sample = false;
    renderPallet(); renderProducts(); changed();
    dlg.close ? dlg.close() : dlg.removeAttribute('open');
    $('#impText').value = '';
    toast(`Added ${fresh.length} box ${fresh.length === 1 ? 'type' : 'types'}` + (out.skipped ? `, skipped ${out.skipped} unreadable ${out.skipped === 1 ? 'row' : 'rows'}` : ''), () => restoreProducts(before));
  });

  function parseImport(text) {
    text = String(text || '').trim();
    if (!text) return { error: 'Paste some rows or choose a file first.' };
    if (text[0] === '{' || text[0] === '[') {
      let data;
      try { data = JSON.parse(text); } catch (e) { return { error: 'That looks like JSON but could not be read.' }; }
      const list = Array.isArray(data) ? data : data.boxTypes || data.products;
      if (!Array.isArray(list)) return { error: 'No box types found in that JSON.' };
      const products = list.map(p => ({
        name: String(p.name == null ? '' : p.name).trim().slice(0, NAME_MAX),
        length: +p.length, width: +p.width, height: +p.height, weight: +p.weight || 0,
        maxLoad: p.maxLoad == null || p.maxLoad === '' || !(+p.maxLoad >= 0) ? null : +p.maxLoad,
        qty: Math.max(0, Math.floor(+p.qty || 0)), upright: p.upright !== false, stackable: p.stackable !== false, color: p.color,
      })).filter(p => p.length > 0 && p.width > 0 && p.height > 0);
      if (!products.length) return { error: 'No box types with a length, width and height were found.' };
      return { products, setup: Array.isArray(data) ? null : data, skipped: list.length - products.length };
    }
    const rows = text.split(/\r?\n/).filter(l => l.trim());
    const delim = rows[0].includes('\t') ? '\t' : (rows[0].split(';').length > rows[0].split(',').length ? ';' : ',');
    const split = line => {
      const out = []; let cur = '', q = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
        else if (ch === delim && !q) { out.push(cur.trim()); cur = ''; }
        else cur += ch;
      }
      out.push(cur.trim());
      return out;
    };
    const cells = rows.map(split);
    const numOf = s => parseFloat(String(s || '').replace(/\s/g, '').replace(delim === ',' ? /(?!)/ : ',', '.'));
    const isNum = s => String(s == null ? '' : s).trim() !== '' && Number.isFinite(numOf(s));
    const yes = s => /^(y|yes|true|1|x|✓|ja|oui|si)$/i.test(String(s || '').trim());
    const isFlag = s => /^(y|yes|n|no|true|false|x|✓|ja|nein|oui|non|si)$/i.test(String(s || '').trim());
    // With a header row, columns are found by name. Without one the order is: an optional name, then length,
    // width, height, weight, quantity, then optionally max on top, top only up and nothing on top.
    let col = null, start = 0;
    if (!cells[0].some(isNum)) {
      start = 1;
      const h = cells[0].map(c => c.toLowerCase()), used = new Set();
      const find = re => { const i = h.findIndex((c, j) => !used.has(j) && re.test(c)); if (i >= 0) used.add(i); return i; };
      // Most specific first, so "nothing on top" is not taken for "max on top", nor "max weight" for "weight".
      // "Top only up" is the stay-upright column, not "nothing on top".
      const top = find(/nothing on top|top only(?! up)|fragile|no stack|non.?stack/);
      const stackable = find(/^stackable|can stack/);
      const maxLoad = find(/on top|max.*(load|kg|lb|weight)|load limit|crush|stack(ing)? (limit|strength)/);
      col = {
        top, stackable, maxLoad, length: find(/^l\b|^len|length/), width: find(/^w\b|^wid|width/), height: find(/^h\b|^hei|height/),
        weight: find(/weight|^kg|^lb|mass|^wt/), qty: find(/qty|quant|count|units|boxes|cases|cartons/), upright: find(/top only up|way up|upright|orient/),
      };
      // The name last, so it never takes a size column; a name or description beats a code.
      col.name = -1;
      for (const re of [/name/, /desc|product|item/, /label|^box\b|type/, /sku|code|ref/]) if ((col.name = find(re)) >= 0) break;
      if (col.length < 0 || col.width < 0 || col.height < 0) return { error: 'Could not find length, width and height columns in the header row.' };
    }
    const products = [];
    let skipped = 0;
    for (const r of cells.slice(start)) {
      let L, W, H, wt, q, name = '', ml = '', up = '', top = '', stk = '';
      if (col) {
        const at = i => (i >= 0 ? r[i] : '');
        [L, W, H] = [col.length, col.width, col.height].map(i => numOf(r[i]));
        wt = col.weight >= 0 ? numOf(r[col.weight]) : 0;
        q = col.qty >= 0 ? numOf(r[col.qty]) : 1;
        name = at(col.name); ml = at(col.maxLoad); up = at(col.upright); top = at(col.top); stk = at(col.stackable);
      } else {
        const o = isNum(r[0]) ? 0 : 1, rest = r.slice(o + 5);
        if (o) name = r[0];
        [L, W, H, wt, q] = [0, 1, 2, 3, 4].map(k => numOf(r[o + k]));
        // Rows without a max-on-top column go straight on to the yes/no columns.
        if (isFlag(rest[0])) [up, top] = rest; else [ml, up, top] = rest;
      }
      if (!(L > 0 && W > 0 && H > 0)) { skipped++; continue; }
      const mlv = isNum(ml) ? numOf(ml) : NaN;
      products.push({
        name: String(name || '').trim().slice(0, NAME_MAX),
        length: U().fromL(L), width: U().fromL(W), height: U().fromL(H),
        weight: Number.isFinite(wt) ? U().fromW(wt) : 0, qty: Number.isFinite(q) && q >= 0 ? Math.floor(q) : 1,
        maxLoad: mlv >= 0 ? U().fromW(mlv) : null,
        upright: up ? yes(up) : true,
        stackable: stk ? yes(stk) : !(top && yes(top)),
      });
    }
    if (!products.length) return { error: 'No rows with a length, width and height were found.' };
    return { products, skipped };
  }

  /* ---------------- printed load sheet ---------------- */
  $('#printBtn').addEventListener('click', () => {
    const r = result;
    if (!r || !r.ok || !r.pallets.length) { toast('Nothing to print yet.'); return; }
    const d = dims(), date = new Date().toLocaleDateString();
    const parts = r.pallets.map((p, i) => {
      let img = '';
      if (viewer) { viewer.setScene(sceneFor(i), false); viewer.setStep(p.boxes.length, false); img = viewer.snapshot(); }
      return `<section class="ps">
        <h1>Pallet ${i + 1} of ${r.pallets.length}</h1>
        <p class="meta">${date} · ${p.boxes.length} boxes · ${fmtL(p.totalHeight)} high with pallet${weightsOn() ? ` · ${fmtW(p.weight + d.tare)} gross` : ''} · ${pct(p.spaceUsed)} of the space used</p>
        <div class="row">${img ? `<img src="${img}" alt="3D view of pallet ${i + 1}">` : '<div></div>'}
          ${mixTable(p)}</div>
        <div class="lv">${p.levels.map((lv, li) => { const c = levelCaption(p, li, d); return `<div><h3>Level ${li + 1} · ${esc(c.where)}</h3>${levelSvg(p, li, d)}<p>${c.n} boxes: ${esc(c.list)}</p></div>`; }).join('')}</div>
      </section>`;
    });
    $('#printSheet').innerHTML = parts.join('');
    if (viewer) { viewer.setScene(sceneFor(current), true); setStep(step); }
    window.print();
  });

  /* ---------------- start ---------------- */
  renderPallet();
  renderProducts();
  renderAddMenu();
  renderResult(false);
  setStatus('busy', 'Working it out…');
  calc();

  /* ---------------- offline use and installing ----------------
   * Served from a web address (https://, or http://localhost), the app links its manifest and registers sw.js,
   * which keeps a copy of every file so the app opens with no internet and can be installed on tablets and
   * phones. Opened as a file, or inside claude.ai, neither applies and nothing changes. */
  if (/^https?:$/.test(location.protocol) && !framed) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = 'manifest.webmanifest';
    document.head.appendChild(link);
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* offline copy unavailable */ }); });
    }
  }
})();
