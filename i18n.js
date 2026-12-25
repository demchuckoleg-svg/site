// All the words on the page. Loaded before app.js, so the page doesn't flash in the wrong language.

const TEXT = {
  en: {
    title: 'Zip to one PDF',
    heading: 'Zip in, one PDF out',
    intro: 'PDFs go first, then images, each in filename order. It all happens in your browser, so nothing gets uploaded.',
    size: 'Page size for images',
    fit: 'Fit to image',
    name: 'File name',
    drop: 'Drop a zip here',
    choose: 'Choose a file',
    loose: 'Loose PDFs and images work too.',
    files: 'Files',
    add: 'Add files',
    clear: 'Start over',

    page: { one: 'page', other: 'pages' },
    file: { one: 'file', other: 'files' },
    range: 'p. {pages}',
    pdf: 'PDF, {pages}',
    image: 'Image, {size}',
    leaveOut: 'Leave out',
    putBack: 'Put back',
    up: 'Move {name} up',
    down: 'Move {name} down',
    password: 'Password',
    passwordFor: 'Password for {name}',
    unlock: 'Unlock',

    'pdf-locked': 'Needs a password. Left out until it’s unlocked.',
    'zip-locked': 'The zip has a password. Left out until it’s unlocked.',
    'wrong-password': 'That password didn’t work. Try again.',
    broken: 'Couldn’t be read, so it’s left out. The file may be damaged.',
    damagedZip: '{name} couldn’t be opened. The zip may be damaged or incomplete.',
    skipped: 'Skipped, not a PDF or image: {names}',
    more: '{names} and {n} more',

    nothing: 'Nothing to stitch yet',
    opening: 'Opening…',
    reading: 'Reading {n} of {total}…',
    stitching: 'Stitching {n} of {total}…',
    finishing: 'Finishing…',
    make: 'Make PDF',
    makePages: 'Make PDF ({pages})',
    ready: '{name}.pdf is ready: {pages}, {size}.',
    kb: '{n} KB',
    mb: '{n} MB',
    download: 'Download',
    open: 'Open in a tab',
    culprit: '“{name}” couldn’t be added. Leave it out and make the PDF again.',
    failed: 'The PDF couldn’t be finished. If the files are very large, try fewer at once.',
    fallbackName: 'stitched',
  },
  ru: {
    title: 'Zip в один PDF',
    heading: 'Был zip, стал PDF',
    intro: 'Сначала идут PDF, за ними картинки, по порядку имён. Сборка происходит прямо в браузере, файлы никуда не отправляются.',
    size: 'Размер страниц с картинками',
    fit: 'По картинке',
    name: 'Имя файла',
    drop: 'Перетащите сюда zip',
    choose: 'Выбрать файл',
    loose: 'Можно и без архива: просто PDF и картинки.',
    files: 'Файлы',
    add: 'Добавить',
    clear: 'Очистить',

    page: { one: 'страница', few: 'страницы', many: 'страниц', other: 'страницы' },
    file: { one: 'файл', few: 'файла', many: 'файлов', other: 'файла' },
    range: 'с. {pages}',
    pdf: 'PDF, {pages}',
    image: 'Картинка, {size}',
    leaveOut: 'Убрать',
    putBack: 'Вернуть',
    up: 'Поднять выше: {name}',
    down: 'Опустить ниже: {name}',
    password: 'Пароль',
    passwordFor: 'Пароль для {name}',
    unlock: 'Открыть',

    'pdf-locked': 'Нужен пароль. Без него файл не попадёт в PDF.',
    'zip-locked': 'Архив под паролем. Пока пароль не введён, файл не попадёт в PDF.',
    'wrong-password': 'Пароль не подошёл. Попробуйте ещё раз.',
    broken: 'Не удалось прочитать, в PDF не попадёт. Возможно, файл повреждён.',
    damagedZip: 'Не удалось открыть {name}. Возможно, архив повреждён или скачан не полностью.',
    skipped: 'Пропущено, это не PDF и не картинки: {names}',
    more: '{names} и ещё {n}',

    nothing: 'Пока нечего сшивать',
    opening: 'Открываю…',
    reading: 'Читаю {n} из {total}…',
    stitching: 'Сшиваю {n} из {total}…',
    finishing: 'Почти готово…',
    make: 'Собрать PDF',
    makePages: 'Собрать PDF ({pages})',
    ready: 'Файл {name}.pdf готов: {pages}, {size}.',
    kb: '{n} КБ',
    mb: '{n} МБ',
    download: 'Скачать',
    open: 'Открыть во вкладке',
    culprit: 'Не получилось добавить «{name}». Уберите этот файл и соберите PDF ещё раз.',
    failed: 'Не получилось собрать PDF. Если файлы очень большие, попробуйте взять меньше за раз.',
    fallbackName: 'документ',
  },
};

const STORE = 'language';
const known = (code) => (Object.hasOwn(TEXT, code) ? code : null);

function firstChoice() {
  let saved = null;
  try { saved = localStorage.getItem(STORE); } catch { /* storage is blocked: fall back to the browser's list */ }
  return known(saved) ?? navigator.languages.map((l) => known(l.slice(0, 2))).find(Boolean) ?? 'en';
}

export let lang = firstChoice();

export function t(key, values = {}) {
  return TEXT[lang][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
}

// "1 page", "5 страниц"
export function count(n, word) {
  return `${n.toLocaleString(lang)} ${TEXT[lang][word][new Intl.PluralRules(lang).select(n)]}`;
}

function translatePage() {
  document.documentElement.lang = lang;
  document.title = t('title');
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.dataset.tLabel));
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.setAttribute('aria-pressed', button.dataset.lang === lang);
  }
}

for (const button of document.querySelectorAll('[data-lang]')) {
  button.addEventListener('click', () => {
    lang = button.dataset.lang;
    try { localStorage.setItem(STORE, lang); } catch { /* the choice lasts for this visit only */ }
    translatePage();
    dispatchEvent(new Event('languagechosen'));
  });
}
translatePage();
