# Zip in, one PDF out

A static page that turns a zip of PDFs and images into one PDF. All the work happens in the browser, and the page's content security policy blocks it from sending files anywhere.

- PDFs go first, then images, each in filename order (`page 2` before `page 10`). Rows can be dragged into another order or left out.
- Images: JPEG, PNG, HEIC, WebP, AVIF, GIF, BMP, SVG and TIFF, including multi-page TIFF. JPEGs and PNGs are not recompressed with any loss.
- English and Russian. The browser's language decides, and there is a switch in the corner.
- Password-protected zips and PDFs can be unlocked on the page.
- Filled-in form fields become plain page content. Bookmarks from the original PDFs are not kept.

## Running it

There is no build step. Serve the folder with any static server, for example `python3 -m http.server`, and open it.

For GitHub Pages: Settings → Pages → Deploy from a branch → pick the branch and `/ (root)`.

## Files

- `stitch.js` reads the files and makes the PDF
- `app.js`, `index.html`, `style.css` are the page
- `i18n.js` has all the wording, in English and Russian. To add a language, add a block there and a button in `index.html`
- `vendor/` holds copies of the libraries (only their source map comments are removed), with their licenses in `vendor/licenses/`:
  @cantoo/pdf-lib 2.11.1, @zip.js/zip.js 2.28.2, heic-to 1.6.7, utif2 4.1.0, pako 1.0.11 and the Onest font 5.3.2
