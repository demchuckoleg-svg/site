import { listFiles, readItem, stitch, PasswordNeeded } from './stitch.js';

const $ = (selector, root = document) => root.querySelector(selector);
const list = $('#list'), summary = $('#summary'), result = $('#result'), make = $('#make');
const nameField = $('#name'), picker = $('#picker'), options = $('#options'), skippedNote = $('#skipped');

const count = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
const rows = () => [...list.children];
const isUsed = (row) => row.item && !row.leftOut;
const isPdf = (row) => (row.item ? row.item.kind === 'pdf' : row.problem === 'pdf-locked' || /\.pdf$/i.test(row.name));

let busy = null;        // null, 'reading' or 'stitching'
let batch = 0;          // goes up on "Start over", so a read in progress knows to stop
let skipped = [];
let resultUrl = null;

if (/^en-(US|CA)$/.test(navigator.language)) $('[value=letter]').checked = true;

/* ---------- Adding files ---------- */

async function addFiles(files) {
  if (busy || !files.length) return;
  const mine = ++batch;
  busy = 'reading';
  document.body.dataset.state = 'loaded';
  if (!nameField.value) nameField.value = files[0].name.replace(/\.[^.]*$/, '') || 'stitched';
  clearResult();
  summary.textContent = 'Opening…';

  const { found, damaged } = await listFiles(files);
  for (const [index, file] of found.entries()) {
    if (mine !== batch) return;
    summary.textContent = `Reading ${index + 1} of ${found.length}…`;
    await addRow(file, mine);
  }
  if (mine !== batch) return;
  skipped.push(...damaged.map((path) => ({ path, damaged: true })));
  busy = null;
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
  $('.up', row).ariaLabel = `Move ${row.name} up`;
  $('.down', row).ariaLabel = `Move ${row.name} down`;
  if (problem?.endsWith('locked')) {
    $('.unlock', row).hidden = false;
    $('.unlock input', row).ariaLabel = `Password for ${row.name}`;
  }
  row.lockedBytes = problem === 'pdf-locked' ? bytes : null;
  // PDFs go first, then images. Files arrive in filename order, so each group stays sorted.
  const lastPdf = rows().findLast(isPdf);
  if (!isPdf(row)) list.append(row);
  else if (lastPdf) lastPdf.after(row);
  else list.prepend(row);
  drawRow(row);
}

function drawRow(row) {
  const { item, problem, folder } = row;
  let about;
  if (problem === 'pdf-locked') about = 'Needs a password. Left out until it’s unlocked.';
  else if (problem === 'zip-locked') about = 'The zip has a password. Left out until it’s unlocked.';
  else if (problem === 'wrong-password') about = 'That password didn’t work. Try again.';
  else if (problem) about = 'Couldn’t be read, so it’s left out. The file may be damaged.';
  else if (item.kind === 'pdf') about = `PDF, ${count(item.pages, 'page')}`;
  else about = `Image, ${item.images[0].width} × ${item.images[0].height}${item.pages > 1 ? `, ${count(item.pages, 'page')}` : ''}`;
  $('.meta', row).textContent = folder && !problem ? `${about} · ${folder}` : about;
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

function refresh() {
  clearResult();
  const all = rows();
  let page = 0;
  all.forEach((row, index) => {
    const used = isUsed(row);
    const pages = used ? row.item.pages : 0;
    const first = page + 1;
    page += pages;
    $('.range', row).textContent = !used ? '' : pages === 1 ? `p. ${first}` : `p. ${first}–${page}`;
    $('.up', row).disabled = index === 0;
    $('.down', row).disabled = index === all.length - 1;
    const toggle = $('.toggle', row);
    toggle.classList.toggle('unavailable', !row.item);
    toggle.textContent = row.leftOut ? 'Put back' : 'Leave out';
    toggle.ariaLabel = `${toggle.textContent}: ${row.name}`;
    row.classList.toggle('out', row.leftOut);
  });

  const used = all.filter(isUsed).length;
  if (busy !== 'reading') summary.textContent = page ? `${count(used, 'file')}, ${count(page, 'page')}` : 'Nothing to stitch yet';
  make.disabled = !!busy || !page;
  make.textContent = page ? `Make PDF (${count(page, 'page')})` : 'Make PDF';

  const damaged = skipped.filter((s) => s.damaged), other = skipped.filter((s) => !s.damaged).map((s) => s.path);
  const shown = other.slice(0, 8).join(', ') + (other.length > 8 ? ` and ${other.length - 8} more` : '');
  skippedNote.textContent = [
    ...damaged.map((s) => `${s.path} couldn’t be opened. The zip may be damaged or incomplete.`),
    other.length ? `Skipped, not a PDF or image: ${shown}` : '',
  ].filter(Boolean).join(' ');
}

function clearResult() {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = null;
  result.replaceChildren();
  rows().forEach((row) => row.classList.remove('sewn'));
  make.disabled = !!busy;
}

/* ---------- Making the PDF ---------- */

options.addEventListener('submit', async (event) => {
  event.preventDefault();
  const used = rows().filter(isUsed);
  if (busy || !used.length) return;
  clearResult();
  busy = 'stitching';
  make.disabled = list.inert = options.inert = $('.stack-head').inert = true;

  const title = nameField.value.trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-') || 'stitched';
  const pages = used.reduce((sum, row) => sum + row.item.pages, 0);
  const label = make.textContent;
  make.textContent = `Stitching 1 of ${used.length}…`;
  try {
    const blob = await stitch(used.map((row) => row.item), {
      title,
      pageSize: options.elements.size.value,
      onStep(index) {
        used[index].classList.add('sewn');
        make.textContent = index + 1 < used.length ? `Stitching ${index + 2} of ${used.length}…` : 'Finishing…';
      },
    });
    resultUrl = URL.createObjectURL(blob);
    const size = blob.size < 1e6 ? `${Math.max(1, Math.round(blob.size / 1e3))} KB` : `${(blob.size / 1e6).toFixed(1)} MB`;
    const done = document.createElement('span');
    done.textContent = `${title}.pdf is ready: ${count(pages, 'page')}, ${size}.`;
    const again = Object.assign(document.createElement('a'), { href: resultUrl, download: `${title}.pdf`, textContent: 'Download' });
    const open = Object.assign(document.createElement('a'), { href: resultUrl, target: '_blank', rel: 'noopener', textContent: 'Open in a tab' });
    result.replaceChildren(done, again, open);
    again.click();
  } catch (error) {
    console.error(error);
    const culprit = used.find((row) => row.item === error.item);
    rows().forEach((row) => row.classList.remove('sewn'));
    result.textContent = culprit
      ? `“${culprit.name}” couldn’t be added. Leave it out and make the PDF again.`
      : 'The PDF couldn’t be finished. If the files are very large, try fewer at once.';
  }
  busy = null;
  make.disabled = list.inert = options.inert = $('.stack-head').inert = false;
  make.textContent = label;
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
  busy = null;
  rows().forEach((row) => row.previewUrl && URL.revokeObjectURL(row.previewUrl));
  list.replaceChildren();
  skipped = [];
  nameField.value = '';
  refresh();
  document.body.dataset.state = 'empty';
  $('.drop [data-pick]').focus();
});
