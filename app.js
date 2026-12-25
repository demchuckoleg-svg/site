import { lang, t, count } from './i18n.js';
import { listFiles, readItem, stitch, PasswordNeeded } from './stitch.js';

const $ = (selector, root = document) => root.querySelector(selector);
const list = $('#list'), summary = $('#summary'), result = $('#result'), make = $('#make');
const nameField = $('#name'), picker = $('#picker'), options = $('#options'), skippedNote = $('#skipped');

const rows = () => [...list.children];
const isUsed = (row) => row.item && !row.leftOut;
const isPdf = (row) => (row.item ? row.item.kind === 'pdf' : row.problem === 'pdf-locked' || /\.pdf$/i.test(row.name));

let busy = null;        // null, 'reading' or 'stitching'
let batch = 0;          // goes up on "Start over", so a read in progress knows to stop
let progress = null;    // what the busy work is up to, as [text key, values]
let skipped = [];
let outcome = null;     // the finished PDF, or what went wrong

if (lang === 'en' && /^en-(US|CA)$/.test(navigator.language)) $('[value=letter]').checked = true;

/* ---------- Adding files ---------- */

async function addFiles(files) {
  if (busy || !files.length) return;
  const mine = ++batch;
  busy = 'reading';
  document.body.dataset.state = 'loaded';
  if (!nameField.value) nameField.value = files[0].name.replace(/\.[^.]*$/, '') || t('fallbackName');
  progress = ['opening'];
  refresh();

  const { found, damaged } = await listFiles(files);
  for (const [index, file] of found.entries()) {
    if (mine !== batch) return;
    progress = ['reading', { n: index + 1, total: found.length }];
    summary.textContent = t(...progress);
    await addRow(file, mine);
  }
  if (mine !== batch) return;
  skipped.push(...damaged.map((path) => ({ path, damaged: true })));
  busy = progress = null;
  refresh();
}

async function addRow(file, mine) {
  let item = null, problem = null, bytes = null;
  try {
    if (file.encrypted) problem = 'zip-locked';
    else {
      bytes = await file.read();
      item = await readItem(bytes, file.path);
      if (!item) {
        if (mine === batch) skipped.push({ path: file.path });
        return;
      }
    }
  } catch (error) {
    if (!(error instanceof PasswordNeeded)) console.warn(file.path, error);
    problem = error instanceof PasswordNeeded ? 'pdf-locked' : 'broken';
  }
  if (mine !== batch) return;

  const row = $('#row').content.firstElementChild.cloneNode(true);
  const slash = file.path.lastIndexOf('/');
  Object.assign(row, { item, problem, file, name: file.path.slice(slash + 1), folder: file.path.slice(0, Math.max(slash, 0)), leftOut: false });
  $('.file', row).textContent = row.name;
  $('.unlock', row).hidden = !problem?.endsWith('locked');
  row.lockedBytes = problem === 'pdf-locked' ? bytes : null;
  // PDFs go first, then images. Files arrive in filename order, so each group stays sorted.
  const lastPdf = rows().findLast(isPdf);
  if (!isPdf(row)) list.append(row);
  else if (lastPdf) lastPdf.after(row);
  else list.prepend(row);
  drawRow(row);
}

function describe(row) {
  const { item, problem, folder, name } = row;
  let about;
  if (problem) about = t(problem);
  else if (item.kind === 'pdf') about = t('pdf', { pages: count(item.pages, 'page') });
  else {
    const { width, height } = item.images[0];
    about = t('image', { size: `${width} × ${height}` }) + (item.pages > 1 ? `, ${count(item.pages, 'page')}` : '');
  }
  $('.meta', row).textContent = folder && !problem ? `${about} · ${folder}` : about;
  $('.up', row).ariaLabel = t('up', { name });
  $('.down', row).ariaLabel = t('down', { name });
  $('.unlock input', row).placeholder = t('password');
  $('.unlock input', row).ariaLabel = t('passwordFor', { name });
  $('.unlock button', row).textContent = t('unlock');
}

function drawRow(row) {
  const { item, problem } = row;
  describe(row);
  row.classList.toggle('problem', !!problem);

  const thumb = $('.thumb', row);
  if (item?.preview) {
    const img = new Image();
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.src = row.previewUrl = URL.createObjectURL(item.preview);
    thumb.replaceChildren(img);
  } else thumb.textContent = isPdf(row) ? 'PDF' : '?';
}

async function unlock(row, password) {
  if (row.lockedBytes) await unlockPdf(row, password);
  else {
    // One password opens the whole zip, so try it on every row that is waiting for one.
    await unlockFromZip(row, password);
    if (row.problem !== 'wrong-password') {
      for (const other of rows()) if (other.problem === 'zip-locked') await unlockFromZip(other, password);
    }
  }
  refresh();
}

async function unlockFromZip(row, password) {
  let bytes;
  try {
    bytes = await row.file.read(password);
  } catch {
    return setItem(row, null, 'wrong-password');
  }
  try {
    const item = await readItem(bytes, row.file.path);
    if (item) return setItem(row, item, null);
    skipped.push({ path: row.file.path });
    row.remove();
  } catch (error) {
    // The PDF inside has a password of its own.
    if (error instanceof PasswordNeeded) row.lockedBytes = bytes;
    setItem(row, null, row.lockedBytes ? 'pdf-locked' : 'broken');
  }
}

async function unlockPdf(row, password) {
  try {
    const item = await readItem(row.lockedBytes, row.file.path, password);
    row.lockedBytes = null;
    setItem(row, item, null);
  } catch {
    setItem(row, null, 'wrong-password');
  }
}

function setItem(row, item, problem) {
  Object.assign(row, { item, problem });
  const form = $('.unlock', row);
  form.hidden = !/locked|password/.test(problem);
  if (problem === 'wrong-password') $('input', form).select();
  else $('input', form).value = '';
  drawRow(row);
}

/* ---------- Keeping the page in step ---------- */

// The list changed, so a PDF made earlier no longer matches it.
function refresh() {
  clearResult();
  render();
}

function render() {
  const all = rows();
  let page = 0;
  all.forEach((row, index) => {
    const used = isUsed(row);
    const pages = used ? row.item.pages : 0;
    const first = page + 1;
    page += pages;
    $('.range', row).textContent = used ? t('range', { pages: pages === 1 ? first : `${first}–${page}` }) : '';
    $('.up', row).disabled = index === 0;
    $('.down', row).disabled = index === all.length - 1;
    const toggle = $('.toggle', row);
    toggle.classList.toggle('unavailable', !row.item);
    toggle.textContent = t(row.leftOut ? 'putBack' : 'leaveOut');
    toggle.ariaLabel = `${toggle.textContent}: ${row.name}`;
    row.classList.toggle('out', row.leftOut);
  });

  const totals = page ? `${count(all.filter(isUsed).length, 'file')}, ${count(page, 'page')}` : t('nothing');
  summary.textContent = busy === 'reading' ? t(...progress) : totals;
  make.disabled = !!busy || !page;
  if (busy === 'stitching') make.textContent = t(...progress);
  else make.textContent = page ? t('makePages', { pages: count(page, 'page') }) : t('make');

  const damaged = skipped.filter((s) => s.damaged), other = skipped.filter((s) => !s.damaged).map((s) => s.path);
  let names = other.slice(0, 8).join(', ');
  if (other.length > 8) names = t('more', { names, n: other.length - 8 });
  skippedNote.textContent = [
    ...damaged.map((s) => t('damagedZip', { name: s.path })),
    other.length ? t('skipped', { names }) : '',
  ].filter(Boolean).join(' ');

  renderOutcome();
}

function renderOutcome() {
  if (!outcome) return result.replaceChildren();
  if (!outcome.url) {
    result.textContent = outcome.culprit ? t('culprit', { name: outcome.culprit }) : t('failed');
    return;
  }
  const { url, name, pages, bytes } = outcome;
  const size = bytes < 1e6
    ? t('kb', { n: Math.max(1, Math.round(bytes / 1e3)) })
    : t('mb', { n: (bytes / 1e6).toLocaleString(lang, { maximumFractionDigits: 1 }) });
  const done = document.createElement('span');
  done.textContent = t('ready', { name, pages: count(pages, 'page'), size });
  const save = Object.assign(document.createElement('a'), { href: url, download: `${name}.pdf`, textContent: t('download') });
  const open = Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener', textContent: t('open') });
  result.replaceChildren(done, save, open);
}

function clearResult() {
  if (outcome?.url) URL.revokeObjectURL(outcome.url);
  outcome = null;
  result.replaceChildren();
  rows().forEach((row) => row.classList.remove('sewn'));
}

addEventListener('languagechosen', () => {
  rows().forEach(describe);
  render();
});

/* ---------- Making the PDF ---------- */

function setStitching(on) {
  busy = on ? 'stitching' : null;
  list.inert = options.inert = $('.stack-head').inert = on;
  if (!on) progress = null;
}

options.addEventListener('submit', async (event) => {
  event.preventDefault();
  const used = rows().filter(isUsed);
  if (busy || !used.length) return;
  clearResult();
  const total = used.length;
  progress = ['stitching', { n: 1, total }];
  setStitching(true);
  render();

  const name = nameField.value.trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-') || t('fallbackName');
  try {
    const blob = await stitch(used.map((row) => row.item), {
      title: name,
      pageSize: options.elements.size.value,
      onStep(index) {
        used[index].classList.add('sewn');
        progress = index + 1 < total ? ['stitching', { n: index + 2, total }] : ['finishing'];
        make.textContent = t(...progress);
      },
    });
    const pages = used.reduce((sum, row) => sum + row.item.pages, 0);
    outcome = { url: URL.createObjectURL(blob), name, pages, bytes: blob.size };
  } catch (error) {
    console.error(error);
    rows().forEach((row) => row.classList.remove('sewn'));
    outcome = { culprit: used.find((row) => row.item === error.item)?.name };
  }
  setStitching(false);
  render();
  if (outcome.url) $('[download]', result).click();
});
options.addEventListener('input', () => { if (!busy) clearResult(); });

/* ---------- The list: order, leave out, unlock ---------- */

// The neighbour moves, not the row itself, so the row keeps its focus and its pointer.
const moveUp = (row) => row.previousElementSibling && row.after(row.previousElementSibling);
const moveDown = (row) => row.nextElementSibling && row.before(row.nextElementSibling);

list.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  const row = button?.closest('li');
  if (!row) return;
  if (button.matches('.up')) moveUp(row);
  else if (button.matches('.down')) moveDown(row);
  else if (button.matches('.toggle')) row.leftOut = !row.leftOut;
  else return;
  refresh();
  if (button.disabled) $(button.matches('.up') ? '.down' : '.up', row).focus();
});

list.addEventListener('submit', (event) => {
  event.preventDefault();
  unlock(event.target.closest('li'), $('input', event.target).value);
});

list.addEventListener('pointerdown', (event) => {
  const grip = event.target.closest('.grip');
  if (!grip || event.button) return;
  event.preventDefault();
  const row = grip.closest('li');
  const middle = (el) => { const box = el.getBoundingClientRect(); return box.top + box.height / 2; };
  let y = event.clientY, frame;
  grip.setPointerCapture(event.pointerId);
  row.classList.add('dragging');

  const settle = () => {
    while (row.previousElementSibling && y < middle(row.previousElementSibling)) moveUp(row);
    while (row.nextElementSibling && y > middle(row.nextElementSibling)) moveDown(row);
  };
  const scroll = () => {
    const edge = 90;
    const speed = y < edge ? y - edge : y > innerHeight - edge ? y - innerHeight + edge : 0;
    if (speed) { scrollBy(0, speed / 5); settle(); }
    frame = requestAnimationFrame(scroll);
  };
  const move = (e) => { y = e.clientY; settle(); };
  const stop = () => {
    cancelAnimationFrame(frame);
    grip.removeEventListener('pointermove', move);
    row.classList.remove('dragging');
    refresh();
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('lostpointercapture', stop, { once: true });
  frame = requestAnimationFrame(scroll);
});

/* ---------- Getting files in ---------- */

document.querySelectorAll('[data-pick]').forEach((button) => button.addEventListener('click', () => picker.click()));
picker.addEventListener('change', async () => {
  const files = [...picker.files];
  await addFiles(files);
  picker.value = '';
});

let dragDepth = 0;
const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
const setOver = (depth) => { dragDepth = depth; document.body.classList.toggle('over', depth > 0 && !busy); };
addEventListener('dragenter', (e) => { if (hasFiles(e)) setOver(dragDepth + 1); });
addEventListener('dragleave', (e) => { if (hasFiles(e)) setOver(Math.max(0, dragDepth - 1)); });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  setOver(0);
  addFiles([...e.dataTransfer.files]);
});

$('#clear').addEventListener('click', () => {
  batch++;
  busy = progress = null;
  rows().forEach((row) => row.previewUrl && URL.revokeObjectURL(row.previewUrl));
  list.replaceChildren();
  skipped = [];
  nameField.value = '';
  refresh();
  document.body.dataset.state = 'empty';
  $('.drop [data-pick]').focus();
});
