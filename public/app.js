// Studio front-end (vanilla JS).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};

let config = {};
let library = [];
const slots = { imageRefs: [], videoStart: [], videoEnd: [], storyMusic: [], editorMusic: [] };

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body && typeof opts.body !== 'string' && !(opts.body instanceof Blob) ? JSON.stringify(opts.body) : opts.body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const mediaUrl = (it) => `/media/${it.file}`;
const thumbUrl = (it) => (it.type === 'video' ? (it.thumb ? `/media/${it.thumb}` : '') : it.type === 'image' ? mediaUrl(it) : '');
const byId = (id) => library.find((x) => x.id === id);

async function refreshLibrary() {
  library = await api('/api/library');
  renderLibrary();
  renderTimeline();
}

// ---------- jobs ----------
function trackJob(job, title, onDone) {
  const el = h('div', { class: 'job' }, h('button', { class: 'x', onclick: () => el.remove() }, '×'), h('b', {}, title), h('div', { class: 'msg' }, job.message), h('div', { class: 'bar' }, h('i', { style: 'width:2%' })));
  $('#jobs').prepend(el);
  const tick = async () => {
    let j;
    try { j = await api(`/api/jobs/${job.id}`); } catch (e) { $('.msg', el).textContent = e.message; return setTimeout(tick, 4000); }
    $('.msg', el).textContent = j.status === 'error' ? j.error : j.message;
    $('.bar i', el).style.width = `${Math.round((j.progress || 0) * 100)}%`;
    if (j.status === 'running') return setTimeout(tick, 2000);
    if (j.status === 'error') { el.classList.add('error'); return; }
    await refreshLibrary();
    onDone?.(j.result);
    setTimeout(() => el.remove(), 3500);
  };
  setTimeout(tick, 1200);
}

async function startJob(path, body, title, onDone, btn) {
  try {
    if (btn) btn.disabled = true;
    const job = await api(path, { method: 'POST', body });
    trackJob(job, title, onDone);
  } catch (e) {
    alert(e.message);
    if (/API key/i.test(e.message)) $('#settingsDlg').showModal();
  } finally {
    if (btn) setTimeout(() => (btn.disabled = false), 1500);
  }
}

// ---------- cards ----------
function mediaEl(it, { controls = false } = {}) {
  if (it.type === 'image') return h('img', { src: mediaUrl(it), loading: 'lazy', alt: it.prompt || '' });
  if (it.type === 'video') return controls ? h('video', { src: mediaUrl(it), controls: true, playsinline: true }) : h('img', { src: thumbUrl(it), loading: 'lazy', alt: '' });
  return h('div', { class: 'audio-icon' }, '♪');
}

function card(it, actions = defaultActions(it)) {
  const dur = it.meta?.duration ? ` · ${it.meta.duration.toFixed(1)}s` : '';
  return h('div', { class: 'card' },
    h('div', { class: 'media', onclick: () => view(it) }, mediaEl(it), h('span', { class: 'badge' }, `${it.source}${dur}`)),
    h('div', { class: 'meta', title: it.prompt, dir: 'auto' }, it.prompt || it.file),
    h('div', { class: 'actions' }, actions));
}

function defaultActions(it) {
  const a = [];
  if (it.type === 'image') {
    a.push(h('button', { onclick: () => { addToSlot('imageRefs', it.id); go('image'); $('#imageForm [name=prompt]').focus(); } }, 'Edit'));
    a.push(h('button', { onclick: () => { slots.videoStart = [it.id]; renderSlot('videoStart'); go('video'); } }, 'Animate'));
  }
  if (it.type === 'video') {
    a.push(h('button', { title: 'Use the last frame as the start of a new shot', onclick: async () => {
      const img = await api('/api/frame', { method: 'POST', body: { media: it.id, at: 'last' } });
      await refreshLibrary(); slots.videoStart = [img.id]; renderSlot('videoStart'); go('video');
    } }, 'Continue shot'));
  }
  if (it.type !== 'audio') a.push(h('button', { onclick: () => { addClip(it.id); go('editor'); } }, '+ Timeline'));
  else a.push(h('button', { onclick: () => { slots.editorMusic = [it.id]; renderSlot('editorMusic'); project.music = it.id; saveProject(); go('editor'); } }, 'Use as music'));
  a.push(h('a', { class: 'button', href: `${mediaUrl(it)}?download`, download: it.file }, '↓'));
  a.push(h('button', { class: 'danger', title: 'Delete', onclick: async () => { if (confirm('Delete this item?')) { await api(`/api/library/${it.id}`, { method: 'DELETE' }); refreshLibrary(); } } }, '🗑'));
  return a;
}

function view(it) {
  const body = $('#viewBody');
  body.replaceChildren(it.type === 'audio' ? h('audio', { src: mediaUrl(it), controls: true }) : mediaEl(it, { controls: true }), h('p', { class: 'hint', dir: 'auto' }, it.prompt || ''));
  $('#viewDlg').showModal();
  const v = $('video', body); if (v) v.play().catch(() => {});
}
$('#viewDlg').addEventListener('close', () => $$('#viewBody video, #viewBody audio').forEach((m) => m.pause()));

function showResults(target, items) {
  const box = $(target);
  for (const it of [...items].reverse()) box.prepend(card(byId(it.id) || it));
}

// ---------- tabs ----------
function go(tab) {
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${tab}`));
  location.hash = tab;
}
$('#tabs').addEventListener('click', (e) => e.target.dataset.tab && go(e.target.dataset.tab));

// ---------- slots & picker ----------
function addToSlot(slot, id) { if (!slots[slot].includes(id)) slots[slot].push(id); renderSlot(slot); }
function renderSlot(slot) {
  const el = document.getElementById(slot);
  el.replaceChildren(...slots[slot].map((id) => {
    const it = byId(id);
    if (!it) return null;
    return h('div', { class: 'chip', title: it.prompt }, it.type === 'audio' ? `♪ ${it.prompt.slice(0, 18)}` : h('img', { src: thumbUrl(it) }),
      h('button', { type: 'button', onclick: () => { slots[slot] = slots[slot].filter((x) => x !== id); renderSlot(slot); if (slot === 'editorMusic') { project.music = null; saveProject(); } } }, '×'));
  }));
}

let pickerState = null;
function openPicker({ types, multi, onPick }) {
  pickerState = { types, multi, onPick, sel: new Set() };
  renderPicker();
  $('#pickerDlg').showModal();
}
function renderPicker() {
  const { types, sel, multi } = pickerState;
  const items = library.filter((x) => types.includes(x.type));
  $('#pickerGrid').replaceChildren(...(items.length ? items.map((it) => {
    const c = h('div', { class: `card${sel.has(it.id) ? ' sel' : ''}` }, h('div', { class: 'media' }, mediaEl(it)), h('div', { class: 'meta', dir: 'auto' }, it.prompt || it.file));
    c.addEventListener('click', () => { if (!multi) sel.clear(); sel.has(it.id) ? sel.delete(it.id) : sel.add(it.id); renderPicker(); });
    return c;
  }) : [h('p', { class: 'hint' }, 'Nothing here yet — upload a file or generate something first.')]));
}
$('#pickerOk').addEventListener('click', () => pickerState?.onPick([...pickerState.sel]));
$('#pickerUpload').addEventListener('change', async (e) => { await uploadFiles(e.target.files); e.target.value = ''; renderPicker(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  const slot = b.dataset.pick;
  openPicker({ types: b.dataset.types.split(','), multi: !!b.dataset.multi, onPick: (ids) => {
    if (b.dataset.multi) ids.forEach((id) => addToSlot(slot, id)); else { slots[slot] = ids.slice(0, 1); renderSlot(slot); }
    if (slot === 'editorMusic') { project.music = slots.editorMusic[0] || null; saveProject(); }
  } });
});

// ---------- upload ----------
async function uploadFiles(files) {
  for (const f of files) {
    try {
      await api(`/api/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f });
    } catch (e) { alert(`${f.name}: ${e.message}`); }
  }
  await refreshLibrary();
}
$('#uploadInput').addEventListener('change', async (e) => { await uploadFiles(e.target.files); e.target.value = ''; });
const dz = $('#dropzone');
['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('over')));
dz.addEventListener('drop', (e) => { e.preventDefault(); uploadFiles(e.dataTransfer.files); });

function renderLibrary() {
  const f = $('#libFilter').value;
  const items = library.filter((x) => !f || x.type === f);
  $('#libraryGrid').replaceChildren(...(items.length ? items.map((it) => card(it)) : [h('p', { class: 'hint' }, 'Your creations and uploads appear here.')]));
}
$('#libFilter').addEventListener('change', renderLibrary);

// ---------- forms ----------
const formData = (form) => Object.fromEntries(new FormData(form).entries());

$('#imageForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const body = { ...formData(e.target), refs: slots.imageRefs };
  startJob('/api/image', body, slots.imageRefs.length ? 'Editing image' : 'Creating image', (r) => showResults('#imageResults', r.items), $('[type=submit]', e.target));
});

$('#videoForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const body = { ...formData(e.target), startImage: slots.videoStart[0], endImage: slots.videoEnd[0] };
  startJob('/api/video', body, 'Filming video', (r) => showResults('#videoResults', r.items), $('[type=submit]', e.target));
});

$('#storyForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const fd = formData(e.target);
  const body = { ...fd, animate: !!fd.animate, music: slots.storyMusic[0] || null, title: fd.title || undefined };
  startJob('/api/story', body, 'Making story', (r) => {
    showResults('#storyResults', r.items);
    const btn = h('button', { onclick: () => { project = { ...defaultProject(), ...r.project }; saveProject(); syncProjectForm(); renderTimeline(); go('editor'); } }, 'Open in editor');
    $('#storyResults .card .actions')?.append(btn);
  }, $('[type=submit]', e.target));
});

// ---------- editor ----------
const defaultProject = () => ({ format: '9:16', quality: '1080', look: 'none', badge: 'none', title: '', titleAnim: 'pop', transitionDuration: 0.6, keepClipAudio: true, music: null, musicVolume: 0.6, clips: [] });
let project;
try { project = { ...defaultProject(), ...JSON.parse(localStorage.getItem('studio.project') || '{}') }; } catch { project = defaultProject(); }
function saveProject() { try { localStorage.setItem('studio.project', JSON.stringify(project)); } catch { /* ignore */ } updateInfo(); }

function addClip(id) {
  const it = byId(id);
  if (!it) return;
  const c = { media: id, transition: 'fade', caption: '', captionAnim: 'fade', captionPosition: 'bottom', captionSize: 'm', captionColor: '#ffffff', fit: 'cover' };
  if (it.type === 'image') Object.assign(c, { duration: 3, motion: 'zoom-in' });
  else Object.assign(c, { trimStart: 0, trimEnd: +(it.meta?.duration || 5).toFixed(2), speed: 1, reverse: false });
  project.clips.push(c);
  saveProject();
  renderTimeline();
}

function sel(opts, value, onChange) {
  return h('select', { onchange: (e) => onChange(e.target.value) }, opts.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: String(v) === String(value) }, l);
  }));
}
function num(value, onChange, attrs = {}) {
  return h('input', { type: 'number', value: value ?? '', step: '0.1', ...attrs, oninput: (e) => onChange(e.target.value === '' ? undefined : Number(e.target.value)) });
}
const L = (label, el, cls) => h('label', { class: cls }, label, el);

function clipLen(c) {
  const it = byId(c.media);
  if (!it) return 0;
  if (it.type === 'image') return Number(c.duration) || 3;
  return Math.max(0.3, (Number(c.trimEnd ?? it.meta?.duration ?? 5) - Number(c.trimStart || 0))) / (Number(c.speed) || 1);
}
function updateInfo() {
  const td = Number(project.transitionDuration) || 0.6;
  let total = 0;
  project.clips.forEach((c, i) => { total += clipLen(c); if (i > 0 && project.clips[i - 1].transition !== 'cut') total -= td; });
  $('#timelineInfo').textContent = project.clips.length ? `${project.clips.length} clips · about ${Math.max(0, total).toFixed(1)}s` : '';
}

function renderTimeline() {
  const tl = $('#timeline');
  if (!project.clips.length) { tl.replaceChildren(h('div', { class: 'empty' }, 'Add images or videos from your library, or create a story to fill the timeline.')); updateInfo(); return; }
  tl.replaceChildren(...project.clips.map((c, i) => {
    const it = byId(c.media);
    for (const [k, v] of Object.entries({ transition: 'fade', captionAnim: 'fade', captionPosition: 'bottom', captionSize: 'm', captionColor: '#ffffff', fit: 'cover', motion: 'none' })) c[k] ??= v;
    const set = (k) => (v) => { c[k] = v; saveProject(); };
    if (!it) return h('div', { class: 'clip' }, 'Missing media', h('button', { onclick: () => { project.clips.splice(i, 1); saveProject(); renderTimeline(); } }, 'Remove'));
    const fields = [];
    if (it.type === 'image') {
      fields.push(L('Seconds', num(c.duration, set('duration'), { min: 0.5, max: 60 })));
      fields.push(L('Animation', sel(config.motions || [], c.motion, set('motion'))));
    } else {
      fields.push(L('Start (s)', num(c.trimStart, set('trimStart'), { min: 0 })));
      fields.push(L('End (s)', num(c.trimEnd, set('trimEnd'), { min: 0 })));
      fields.push(L('Speed', sel([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((s) => [s, `${s}×`]), c.speed ?? 1, (v) => set('speed')(Number(v)))));
      fields.push(L('Reverse', h('input', { type: 'checkbox', checked: !!c.reverse, onchange: (e) => set('reverse')(e.target.checked) }), 'check'));
    }
    fields.push(L('Fit', sel([['cover', 'Fill (crop)'], ['contain', 'Fit + blur']], c.fit, set('fit'))));
    fields.push(L('Transition →', sel(config.transitions || ['fade'], c.transition, set('transition'))));
    fields.push(L('Caption', h('input', { value: c.caption || '', dir: 'auto', oninput: (e) => set('caption')(e.target.value) }), 'full'));
    fields.push(L('Text animation', sel(['fade', 'pop', 'slide', 'typewriter'], c.captionAnim, set('captionAnim'))));
    fields.push(L('Position', sel(['bottom', 'center', 'top'], c.captionPosition, set('captionPosition'))));
    fields.push(L('Size', sel([['s', 'Small'], ['m', 'Medium'], ['l', 'Large'], ['xl', 'Huge']], c.captionSize, set('captionSize'))));
    fields.push(L('Color', h('input', { type: 'color', value: c.captionColor || '#ffffff', oninput: (e) => set('captionColor')(e.target.value) })));
    const move = (d) => { const j = i + d; if (j < 0 || j >= project.clips.length) return; [project.clips[i], project.clips[j]] = [project.clips[j], project.clips[i]]; saveProject(); renderTimeline(); };
    return h('div', { class: 'clip' },
      h('div', { class: 'thumb', onclick: () => view(it) }, h('img', { src: thumbUrl(it) }), h('span', { class: 'n' }, `${i + 1} · ${it.type}`)),
      h('div', { class: 'f' }, fields),
      h('div', { class: 'tools' },
        h('button', { class: 'small', onclick: () => move(-1) }, '←'),
        h('button', { class: 'small', onclick: () => { project.clips.splice(i + 1, 0, { ...c }); saveProject(); renderTimeline(); } }, 'Duplicate'),
        h('button', { class: 'small danger', onclick: () => { project.clips.splice(i, 1); saveProject(); renderTimeline(); } }, 'Remove'),
        h('button', { class: 'small', onclick: () => move(1) }, '→')));
  }));
  updateInfo();
}

function syncProjectForm() {
  $$('[data-p]').forEach((el) => {
    const k = el.dataset.p;
    if (el.type === 'checkbox') el.checked = !!project[k]; else el.value = project[k] ?? '';
  });
  slots.editorMusic = project.music ? [project.music] : [];
  renderSlot('editorMusic');
}
$$('[data-p]').forEach((el) => el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
  const k = el.dataset.p;
  project[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value;
  saveProject();
}));

$('#addClips').addEventListener('click', () => openPicker({ types: ['image', 'video'], multi: true, onPick: (ids) => ids.forEach(addClip) }));
$('#clearTimeline').addEventListener('click', () => { if (confirm('Clear the timeline?')) { project.clips = []; saveProject(); renderTimeline(); } });
$('#renderBtn').addEventListener('click', (e) => {
  if (!project.clips.length) return alert('Add some clips first.');
  startJob('/api/render', project, 'Rendering video', (r) => { showResults('#editorResults', r.items); view(byId(r.items[0].id)); }, e.target);
});

// ---------- settings ----------
async function loadConfig() {
  config = await api('/api/config');
  document.body.className = `engine-${config.engine}`;
  $('#engineInput').value = config.engine;
  $('#workerUrlInput').value = config.workerUrl || '';
  $('#workerTokenInput').placeholder = config.hasWorkerToken ? '•••••••• (saved)' : '';
  $('#ollamaInput').value = config.ollamaUrl || '';
  showEngineFields();
  checkEngine();
  $('#apiKeyInput').placeholder = config.hasKey ? (config.keyFromEnv ? 'Set from server environment' : '•••••••• (saved)') : 'AIza…';
  $$('select[data-opts]').forEach((s) => {
    const src = config[s.dataset.opts];
    const entries = Array.isArray(src) ? src.map((v) => [v, v]) : Object.entries(src || {});
    const cur = s.value || s.dataset.default;
    s.replaceChildren(...entries.map(([v, l]) => h('option', { value: v, selected: v === (cur || entries[0]?.[0]) }, l)));
    if (s.dataset.default && !s.value) s.value = s.dataset.default;
  });
}
async function checkEngine() {
  const pill = $('#modePill');
  const st = $('#engineStatus');
  pill.textContent = { local: 'Local GPU · checking…', google: 'Google AI', demo: 'Demo mode' }[config.engine];
  pill.className = 'pill';
  const hres = await api('/api/engine/health').catch((e) => ({ ok: false, error: e.message }));
  if (config.engine === 'local') {
    pill.textContent = hres.ok ? `Local GPU · unlimited${hres.gpu ? ` · ${hres.gpu}` : ''}` : 'Local GPU · offline';
    st.textContent = hres.ok ? `Connected: ${hres.gpu || hres.device}. Models: ${Object.values(hres.models || {}).join(', ')}` : `Not connected: ${hres.error}`;
    st.className = `hint ${hres.ok ? 'ok' : 'bad'}`;
    $('#editNote').hidden = hres.capabilities?.editMode !== 'img2img';
  } else if (config.engine === 'google') pill.textContent = config.hasKey ? 'Google AI connected' : 'Google AI · no key';
  pill.classList.add(hres.ok ? 'ok' : 'warn');
}
function showEngineFields() { $$('fieldset.eng').forEach((f) => (f.hidden = f.dataset.eng !== $('#engineInput').value)); }
$('#engineInput').addEventListener('change', showEngineFields);
$('#openSettings').addEventListener('click', () => $('#settingsDlg').showModal());
$('#saveSettings').addEventListener('click', async () => {
  const body = { engine: $('#engineInput').value, workerUrl: $('#workerUrlInput').value, ollamaUrl: $('#ollamaInput').value };
  if ($('#workerTokenInput').value.trim()) body.workerToken = $('#workerTokenInput').value.trim();
  if ($('#apiKeyInput').value.trim()) body.apiKey = $('#apiKeyInput').value.trim();
  await api('/api/settings', { method: 'POST', body });
  $('#apiKeyInput').value = '';
  $('#workerTokenInput').value = '';
  await loadConfig();
});

// ---------- boot ----------
await loadConfig();
$('#imageForm [name=style]').value = 'photoreal';
$('#videoForm [name=camera]').value = 'handheld';
await refreshLibrary();
syncProjectForm();
renderTimeline();
if (config.engine === 'google' && !config.hasKey) $('#settingsDlg').showModal();
setInterval(checkEngine, 30000);
if (location.hash) go(location.hash.slice(1));
