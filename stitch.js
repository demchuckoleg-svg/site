// Turns dropped files into an ordered list of items, then stitches the items into one PDF.
// Everything here runs in the browser. Nothing is uploaded.

import { ZipReader, BlobReader, Uint8ArrayWriter } from './vendor/zip.js';
import {
  PDFDocument, PDFObjectCopier, PDFPage, PDFName, PDFDict, PDFArray, PDFString, PDFHexString, PDFTextField,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject,
} from './vendor/pdf-lib.js';

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
const PT_PER_PX = 0.75;           // 96 dpi: small images are never blown up past this
const MAX_CANVAS_PIXELS = 16e6;   // iOS Safari returns a blank canvas above ~16.7 MP
const NAMES_TO_IGNORE = /(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

export class PasswordNeeded extends Error {}

/* ---------- Finding the files ---------- */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Folder by folder, with numbers in numeric order: "page 2" comes before "page 10".
// Extensions only break ties, so "scan.jpg" comes before "scan (2).jpg".
function comparePaths(a, b) {
  const split = (path) => {
    const [, stem, extension] = path.match(/^(.*?)(\.[^./]*)?$/s);
    return [...stem.split('/'), extension ?? ''];
  };
  const x = split(a), y = split(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = collator.compare(x[i], y[i]);
    if (order) return order;
  }
  return x.length - y.length;
}

// Older Windows zips store Cyrillic names as cp866 without saying so. zip.js already
// recognises UTF-8, so this only covers names that are neither ASCII nor UTF-8.
function decodeName(bytes, encoding) {
  const languages = [document.documentElement.lang, ...navigator.languages];
  if (encoding === 'utf-8' || !languages.some((l) => /^(ru|uk|be|bg)\b/.test(l))) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('ibm866').decode(bytes);
  }
}

async function listZip(blob, prefix = '') {
  const reader = new ZipReader(new BlobReader(blob), { decodeText: decodeName, checkSignature: true });
  const entries = (await reader.getEntries()).filter((e) => !e.directory && !NAMES_TO_IGNORE.test(e.filename));
  const found = [];
  for (const entry of entries) {
    const path = prefix + entry.filename.replaceAll('\\', '/');
    const read = (password) => entry.getData(new Uint8ArrayWriter(), { password });
    if (/\.zip$/i.test(path) && !entry.encrypted) {
      try {
        found.push(...await listZip(new Blob([await read()]), `${path}/`));
        continue;
      } catch { /* not really a zip: fall through and let it be reported like any other file */ }
    }
    found.push({ path, read, encrypted: entry.encrypted });
  }
  return found.sort((a, b) => comparePaths(a.path, b.path));
}

// Lists everything inside the dropped files, in stitching order, without unpacking it yet.
export async function listFiles(files) {
  const found = [], damaged = [];
  for (const file of [...files].sort((a, b) => comparePaths(a.name, b.name))) {
    if (/\.zip$/i.test(file.name) || /zip/.test(file.type)) {
      try {
        found.push(...await listZip(file));
      } catch (error) {
        console.warn(file.name, error);
        damaged.push(file.name);
      }
    } else if (!NAMES_TO_IGNORE.test(file.name)) {
      found.push({ path: file.name, read: async () => new Uint8Array(await file.arrayBuffer()) });
    }
  }
  return { found, damaged };
}

/* ---------- Reading one file ---------- */

// Goes by content, because extensions lie (a ".jpg" from a phone is often HEIC or WebP).
function sniff(bytes, path) {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (head.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (head.startsWith('\x89PNG\r\n')) return 'png';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('BM') && /\.(bmp|dib)$/i.test(path)) return 'bmp';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.startsWith('II*\0') || head.startsWith('MM\0*')) return 'tiff';
  if (head.slice(4, 8) === 'ftyp') {
    const brands = head.slice(8, 40);
    if (/avi[fs]/.test(brands)) return 'avif';
    if (/hei[cxms]|hev[cx]|mif1|msf1/.test(brands)) return 'heic';
  }
  if (head.includes('%PDF-')) return 'pdf';
  if (/<svg[\s>]/i.test(head) || /\.svg$/i.test(path)) return 'svg';
  return null;
}

// Resolves to { kind, pages, ... }, or null when the file is neither a PDF nor an image.
export async function readItem(bytes, path, password) {
  const type = sniff(bytes, path);
  if (!type) {
    if (/\.(pdf|jpe?g|png|gif|bmp|webp|tiff?|avif|hei[cf])$/i.test(path)) throw new Error('unreadable');
    return null;
  }
  if (type === 'pdf') {
    const doc = await openPdf(bytes, password);
    return { kind: 'pdf', doc, pages: doc.getPageCount() };
  }
  const images = await readImage(bytes, type);
  const preview = ['tiff', 'heic'].includes(type)
    ? new Blob([images[0].bytes], { type: `image/${images[0].type}` })
    : new Blob([bytes], { type: type === 'svg' ? 'image/svg+xml' : `image/${type}` });
  return { kind: 'image', images, pages: images.length, preview };
}

/* ---------- PDFs ---------- */

async function openPdf(bytes, password = '') {
  // An empty password opens files that are only locked against editing or printing.
  const load = async () => {
    try {
      return await PDFDocument.load(bytes, { password, updateMetadata: false });
    } catch (error) {
      if (/password/i.test(error?.message)) throw new PasswordNeeded();
      throw error;
    }
  };
  let doc = await load();
  if (!doc.getPageCount()) throw new Error('empty');

  // Form fields live outside the pages, so copying pages would drop what was typed into them.
  // Flattening draws the answers onto the page first.
  if (doc.catalog.getAcroForm()) {
    try {
      await flattenForm(doc, true);
    } catch (error) {
      console.warn('Keeping the form fields as they were drawn in the file', error);
      doc = await load();
      try {
        await flattenForm(doc, false);
      } catch {
        doc = await load();
      }
    }
  }
  resolveNamedLinks(doc);
  return doc;
}

async function flattenForm(doc, fillInMissing) {
  const form = doc.getForm();
  const drawings = [];
  if (fillInMissing) {
    // Some programs save only the typed text and leave the drawing to the viewer.
    for (const field of form.getFields()) {
      if (field instanceof PDFTextField && field.needsAppearancesUpdate()) drawings.push(...await drawNonLatin(form, field));
    }
    form.updateFieldAppearances();
  }
  // Flattening ignores the "hidden" and "no view" flags, so take those fields' looks away.
  const blank = doc.context.register(doc.context.formXObject([]));
  for (const field of form.getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      if (widget.getFlags() & 0b100010) widget.setNormalAppearance(blank);
    }
  }
  form.flatten({ updateFieldAppearances: false });
  for (const { page, image, box } of drawings) page.drawImage(image, box);
  await doc.flush();
}

// The built-in PDF fonts only know Western European letters, and anything else would come out
// as "?". Draw such answers with the browser's fonts and place them as a picture.
const NON_LATIN = /[^\x00-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;

async function drawNonLatin(form, field) {
  const text = field.getText();
  if (!text || !NON_LATIN.test(text)) return [];
  const drawings = [];
  const wantedSize = Number(/([\d.]+)\s+Tf/.exec(field.acroField.getDefaultAppearance() ?? '')?.[1]) || 0;
  const multiline = field.isMultiline();
  const zoom = 4, pad = 2;
  for (const widget of field.acroField.getWidgets()) {
    const box = widget.getRectangle();
    if (widget.getFlags() & 0b100010 || box.width < 1 || box.height < 1) continue;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(box.width * zoom);
    canvas.height = Math.ceil(box.height * zoom);
    const ctx = canvas.getContext('2d');
    ctx.scale(zoom, zoom);

    const room = box.width - 2 * pad;
    const layOut = (size) => {
      ctx.font = `${size}px Helvetica, Arial, sans-serif`;
      if (!multiline) return [text];
      return text.split(/\r\n?|\n/).flatMap((paragraph) => {
        const lines = [''];
        for (const word of paragraph.split(' ')) {
          const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
          if (lines.at(-1) && ctx.measureText(longer).width > room) lines.push(word);
          else lines[lines.length - 1] = longer;
        }
        return lines;
      });
    };
    let size = wantedSize || (multiline ? 12 : Math.min(12, box.height * 0.7));
    let lines = layOut(size);
    const fits = () => lines.length * size * 1.2 <= box.height + 1 && lines.every((line) => ctx.measureText(line).width <= room);
    while (size > 4 && !fits()) lines = layOut(size -= 0.5);

    const align = field.getAlignment();   // 0 left, 1 centre, 2 right
    ctx.textAlign = ['left', 'center', 'right'][align];
    ctx.textBaseline = 'middle';
    const x = [pad, box.width / 2, box.width - pad][align];
    const top = multiline ? pad + size * 0.6 : box.height / 2;
    lines.forEach((line, i) => ctx.fillText(line, x, top + i * size * 1.2));

    const blob = await new Promise((done) => canvas.toBlob(done));
    const image = await form.doc.embedPng(await blob.arrayBuffer());
    drawings.push({ page: form.findWidgetPage(widget), image, box });
  }
  field.setText('');
  return drawings;
}

// Links such as a table of contents often point at a name that is looked up in the document
// catalog. The catalog isn't carried over, so swap each name for the page it stands for.
function resolveNamedLinks(doc) {
  const { context, catalog } = doc;
  const names = new Map();
  const text = (o) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText()
    : o instanceof PDFName ? o.asString() : null);
  const get = (dict, key) => context.lookup(dict.get(PDFName.of(key)));

  const add = (key, value) => {
    const target = context.lookup(value);
    const dest = target instanceof PDFDict ? get(target, 'D') : target;
    if (dest instanceof PDFArray) names.set(key, dest);
  };
  const seen = new Set();
  const walk = (node) => {
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const pairs = get(node, 'Names');
    if (pairs instanceof PDFArray) {
      for (let i = 0; i + 1 < pairs.size(); i += 2) add(text(context.lookup(pairs.get(i))), pairs.get(i + 1));
    }
    const kids = get(node, 'Kids');
    if (kids instanceof PDFArray) kids.asArray().forEach((kid) => walk(context.lookup(kid)));
  };

  try {
    const old = get(catalog, 'Dests');
    if (old instanceof PDFDict) old.entries().forEach(([key, value]) => add(key.asString(), value));
    const tree = get(catalog, 'Names');
    if (tree instanceof PDFDict) walk(get(tree, 'Dests'));
    if (!names.size) return;

    for (const page of doc.getPages()) {
      const annots = page.node.Annots();
      for (const ref of annots ? annots.asArray() : []) {
        const annot = context.lookup(ref);
        if (!(annot instanceof PDFDict)) continue;
        const action = get(annot, 'A');
        for (const [holder, key] of [[annot, 'Dest'], [action, 'D']]) {
          if (!(holder instanceof PDFDict)) continue;
          const dest = names.get(text(get(holder, key)));
          if (dest) holder.set(PDFName.of(key), dest);
        }
      }
    }
  } catch (error) {
    console.warn('Some links inside this PDF may not work after stitching', error);
  }
}

function addPdf(out, src) {
  // Copying by reference, with one copier per file, keeps links between the file's own pages
  // pointing at the stitched pages. PDFDocument.copyPages points them at hidden duplicates.
  const copier = PDFObjectCopier.for(src.context, out.context);
  for (const page of src.getPages()) {
    const ref = copier.copy(page.ref);
    out.addPage(PDFPage.of(out.context.lookup(ref), ref, out));
  }
}

/* ---------- Images ---------- */

// Every image becomes one or more { type: 'jpeg' | 'png', bytes, width, height, orientation }.
// JPEGs and PNGs keep their original bytes, so there is no quality loss.
async function readImage(bytes, type) {
  if (type === 'jpeg') {
    const info = readJpegHeader(bytes);
    if (info) return [{ type, bytes, ...info }];
  }
  if (type === 'png') {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    return [{ type, bytes, width: view.getUint32(16), height: view.getUint32(20), orientation: 1 }];
  }
  if (type === 'tiff') return readTiff(bytes);

  const mime = type === 'svg' ? 'image/svg+xml' : `image/${type}`;
  const blob = new Blob([bytes], { type: mime });
  let source;
  try {
    source = await loadImage(blob);
  } catch (error) {
    if (type !== 'heic') throw error;
    // Only Safari opens HEIC by itself. The decoder is 3 MB, so it loads when it's needed.
    const { heicTo } = await import('./vendor/heic-to.js');
    source = await heicTo({ blob, type: 'bitmap' });
  }
  const lossless = ['gif', 'bmp', 'svg'].includes(type);
  return [await redraw(source, lossless, type === 'svg' ? 2400 : 0)];
}

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) throw new Error('no size');
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function redraw(source, lossless, minLongSide = 0) {
  const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
  const wanted = Math.max(1, minLongSide / Math.max(w, h));
  const scale = Math.min(wanted, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const type = lossless ? 'png' : 'jpeg';
  const blob = await new Promise((done) => canvas.toBlob(done, `image/${type}`, 0.92));
  if (!blob) throw new Error('canvas');
  return {
    type, bytes: new Uint8Array(await blob.arrayBuffer()),
    width: canvas.width, height: canvas.height, orientation: 1,
  };
}

async function readTiff(bytes) {
  await import('./vendor/pako-inflate.js');
  await import('./vendor/utif.js');
  const buffer = bytes.slice().buffer;
  const frames = [];
  for (const ifd of self.UTIF.decode(buffer)) {
    if (!ifd.t256) continue;                       // no width: not a picture
    if (ifd.t254 && ifd.t254[0] & 1) continue;     // reduced-size thumbnail
    self.UTIF.decodeImage(buffer, ifd);
    if (!ifd.width || !ifd.data?.length) continue;
    const pixels = new ImageData(new Uint8ClampedArray(self.UTIF.toRGBA8(ifd)), ifd.width, ifd.height);
    const frame = await redraw(await createImageBitmap(pixels), true);
    const orientation = ifd.t274?.[0] ?? 1;
    if (orientation > 4) [frame.width, frame.height] = [frame.height, frame.width];
    frames.push({ ...frame, orientation });
  }
  if (!frames.length) throw new Error('no frames');
  return frames;
}

// Size as displayed, plus the EXIF orientation that phones use instead of turning the pixels.
function readJpegHeader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      // PDF viewers only promise baseline and progressive Huffman JPEGs at 8 bits.
      if (marker > 0xc2 || bytes[i + 4] !== 8) return null;
      let height = view.getUint16(i + 5), width = view.getUint16(i + 7);
      if (!width || !height) return null;
      if (orientation > 4) [width, height] = [height, width];
      return { width, height, orientation };
    }
    if (marker === 0xe1) orientation = readOrientation(view, i + 4) ?? orientation;
    i += 2 + view.getUint16(i + 2);
  }
  return null;
}

function readOrientation(view, start) {
  try {
    if (view.getUint32(start) !== 0x45786966) return null;   // "Exif"
    const tiff = start + 6;
    const little = view.getUint16(tiff) === 0x4949;
    const ifd = tiff + view.getUint32(tiff + 4, little);
    for (let n = view.getUint16(ifd, little), entry = ifd + 2; n > 0; n--, entry += 12) {
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : null;
    }
  } catch { /* cut-off EXIF block: treat as upright */ }
  return null;
}

// Maps the stored picture onto the box x, y, w, h so that it appears upright.
function placement(orientation, x, y, w, h) {
  switch (orientation) {
    case 2: return [-w, 0, 0, h, x + w, y];
    case 3: return [-w, 0, 0, -h, x + w, y + h];
    case 4: return [w, 0, 0, -h, x, y + h];
    case 5: return [0, -h, -w, 0, x + w, y + h];
    case 6: return [0, -h, w, 0, x, y + h];
    case 7: return [0, h, w, 0, x, y];
    case 8: return [0, h, -w, 0, x + w, y];
    default: return [w, 0, 0, h, x, y];
  }
}

async function addImage(out, image, pageSize) {
  const embedded = await (image.type === 'jpeg' ? out.embedJpg(image.bytes) : out.embedPng(image.bytes));
  await embedded.embed();

  const { width, height } = image;
  let page;
  if (pageSize === 'fit') {
    const scale = Math.min(PT_PER_PX, PAGE_SIZES.a4[1] / Math.max(width, height));
    page = [width * scale, height * scale];
  } else {
    const [short, long] = PAGE_SIZES[pageSize];
    page = width > height ? [long, short] : [short, long];
  }
  const scale = Math.min(PT_PER_PX, page[0] / width, page[1] / height);
  const w = width * scale, h = height * scale;

  const sheet = out.addPage(page);
  const name = sheet.node.newXObject('Image', embedded.ref);
  sheet.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(...placement(image.orientation, (page[0] - w) / 2, (page[1] - h) / 2, w, h)),
    drawObject(name),
    popGraphicsState(),
  );
}

/* ---------- Stitching ---------- */

// Calls onStep(index) after each item. An error carries the item that caused it as error.item.
export async function stitch(items, { pageSize, title, onStep }) {
  const out = await PDFDocument.create();
  out.setTitle(title);
  for (const [index, item] of items.entries()) {
    try {
      if (item.kind === 'pdf') addPdf(out, item.doc);
      else for (const image of item.images) await addImage(out, image, pageSize);
    } catch (error) {
      error.item = item;
      throw error;
    }
    onStep(index);
    await new Promise((next) => setTimeout(next));   // let the page repaint
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}
