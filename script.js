const RATINGS = [
  { url: 'https://i.imgur.com/s72fabd.png', title: 'brak oceny' },
  { url: 'https://i.imgur.com/ETeEAiR.png', title: 'fatalny' },
  { url: 'https://i.imgur.com/mw6v51f.png', title: 'słaby' },
  { url: 'https://i.imgur.com/agYGgMZ.png', title: 'średniak' },
  { url: 'https://i.imgur.com/z8SwGro.png', title: 'dobry' },
  { url: 'https://i.imgur.com/vlkGgwf.png', title: 'cinema' },
];

const BATCH_SIZE = 20;
const STAGGER_MS = 35;
const PREFETCH_MARGIN_PX = 500;
const UNTYPED = '__no_type__';
const UNTAGGED = '__no_tag__';
const UNAGE = '__no_age__';

// Live data source — Google Sheets `/export?format=csv` endpoint. Not gviz:
// gviz **auto-types every column** at read time and silently drops any cell
// whose value doesn't match the inferred type. Column F is the canonical
// trap — most rows have plain years (2008, 2009...) so gviz types F as
// Number, and year ranges like "2012-2013" come through as empty fields
// regardless of output format (json/csv/html). `/export` is a flat CSV
// dump of the displayed values, no typing — every cell arrives verbatim.
//
// CORS verified: the 307 redirect lands on googleusercontent.com with
// `Access-Control-Allow-Origin: *`, so browser fetch resolves cleanly.
// `range=A:T` clips off the footer/summary columns (U+) the sheet auto-
// populates but the parser never reads. Empty-row filtering happens in
// `rowToEntry` (returns null when NAZWA is empty) — no server-side query
// support on this endpoint.
const SHEETS_CSV_URL = 'https://docs.google.com/spreadsheets/d/1CuHfluEd-9hVun6ANAeK41lNx949Aa_j0YVzWbgGIY8/export?format=csv&range=A:T';
const CACHE_KEY    = 'paf_live_db_v17';
const CACHE_TTL_MS = 60 * 60 * 1000;

const SHEET_COL = {
  DYSK: 1, SERIA: 3, NAZWA: 4, ROK: 5, ODC: 6, LANGUAGE: 7,
  DLUGOSC: 9, JAKOSC: 10, FILETYPE: 11, GB: 12,
  OCENA: 14, WIEK: 15, TAGI: 16, RODZAJ: 17, OPIS: 18, OBRAZEK: 19,
};

// Maps the sheet's "Dysk" column to the actual drive letter where that
// category's content lives on the owner's machine. Used to build the
// `search-ms:` URL behind the "Zobacz" button. Add entries here if new disk
// categories appear in the sheet.
const DRIVE_MAP = {
  'bajki i anime':   'P',
  'filmy i seriale': 'Q',
};

// Cover lookup — one rule, no guessing. The sheet's "obrazek" column (T) holds
// the cover's file name without the extension, and the poster is always
// cover/<obrazek>.jpg. Spaces (and anything else URL-unsafe) are percent-
// encoded automatically; the value is otherwise used verbatim, so it has to
// match the file name exactly (GitHub Pages is case-sensitive).
const COVER_EXT         = '.jpg';
const COVER_PLACEHOLDER = 'cover/placeholder.jpg';

// Characters Windows refuses in a file name: < > : " / \ | ? * plus control
// characters (a line break typed into the cell with Alt+Enter, a tab, …). A
// file with such a name cannot exist on the owner's disk, so instead of
// requesting a URL that is guaranteed to 404 the card shows a red alert that
// lists the offending characters.
const COVER_FORBIDDEN_RE = /[<>:"\/\\|?*\u0000-\u001f]/g;

function forbiddenCoverChars(name) {
  const found = String(name == null ? '' : name).match(COVER_FORBIDDEN_RE);
  return found ? Array.from(new Set(found)) : [];
}

function coverUrl(obrazek) {
  return 'cover/' + encodeURIComponent(obrazek) + COVER_EXT;
}

// Human-readable label for a forbidden character — control characters are
// invisible, so they get a name instead of being printed.
function forbiddenCharLabel(ch) {
  if (ch === '\n' || ch === '\r') return 'nowa linia';
  if (ch === '\t') return 'tabulator';
  if (ch.charCodeAt(0) < 32) return 'znak sterujący';
  return ch;
}

// Proposed fix for an "obrazek" value: the same text with the forbidden
// characters dropped and leftover double spaces collapsed. That is how the
// files already sitting in cover/ are named ("Avatar: Istota wody" →
// "Avatar Istota wody"), so for most entries the proposal matches a file
// that already exists.
function suggestCoverName(name) {
  return String(name == null ? '' : name)
    .replace(COVER_FORBIDDEN_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Red alert laid over the thumbnail (cards and modal) when "obrazek" contains
// characters that cannot be part of a file name. Empty string when it's fine.
function coverAlertHtml(c) {
  const bad = forbiddenCoverChars(c.obrazek);
  if (!bad.length) return '';
  const labels = [];
  bad.forEach(function (ch) {
    const l = forbiddenCharLabel(ch);
    if (labels.indexOf(l) === -1) labels.push(l);
  });
  const chars = labels.map(function (l) { return '<kbd>' + esc(l) + '</kbd>'; }).join(' ');
  // Nothing to propose when the value consists of forbidden characters only.
  const fixed = suggestCoverName(c.obrazek);
  const fix = fixed
    ? '<div class="cover-alert-fix">' +
        '<div class="cover-alert-fix-label">Proponowana nazwa pliku</div>' +
        '<div class="cover-alert-fix-name" title="' + esc(fixed) + '">' + esc(fixed) + '</div>' +
        '<button type="button" class="cover-alert-copy" data-copy-cover="' + esc(fixed) + '">Skopiuj nazwę do schowka</button>' +
      '</div>'
    : '';
  return '<div class="cover-alert" role="alert" title="' + esc('Wartość w kolumnie „obrazek”: ' + c.obrazek) + '">' +
      '<div class="cover-alert-title">Niedozwolone znaki w kolumnie „obrazek”</div>' +
      '<div class="cover-alert-chars">' + chars + '</div>' +
      '<div class="cover-alert-hint">Popraw wartość w arkuszu — nazwa pliku nie może ich zawierać.</div>' +
      fix +
    '</div>';
}

/* LEGACY (disabled, kept as an emergency fallback) — the old lookup derived the
   file name from "Nazwa" and rewrote illegal characters. Superseded by the
   "obrazek" column: see coverUrl() above.

// Cover-filename character replacements. Must be byte-equivalent to whatever
// produced the files in cover/ — if you ever rename files there with different
// rules, update this table or the lookup will miss.
const COVER_ILLEGAL = [
  [':', ' -'], ['/', ' '], ['\\', ' '],
  ['<', ''], ['>', ''], ['"', ''], ['|', ''], ['?', ''], ['*', '']
];
function sanitizeCoverName(s) {
  let r = String(s == null ? '' : s).trim();
  for (const [bad, good] of COVER_ILLEGAL) r = r.split(bad).join(good);
  return r.replace(/\s+/g, ' ').trim();
}
*/

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function highlightMatch(text, query) {
  if (!query) return esc(text);
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx === -1) return esc(text);
  return esc(text.slice(0, idx)) +
    '<mark class="hl">' + esc(text.slice(idx, idx + query.length)) + '</mark>' +
    esc(text.slice(idx + query.length));
}

// Splits a trailing "(YYYY)" / "(YYYY-YYYY)" off the title so renderers can
// dim the year visually while keeping it searchable. Tolerant of multi-range
// values ("1997-2001-2003") and unicode dashes (Sheets sometimes autoformats
// "-" to en-/em-dash, and whitespace can creep in around either).
function titleHtml(title, query) {
  const m = String(title || '').match(/^(.*?)(\s*\(\d{4}(?:\s*[-–—]\s*\d{4})*\))$/);
  if (!m) return highlightMatch(title, query);
  return highlightMatch(m[1], query) +
    '<span class="title-year">' + highlightMatch(m[2], query) + '</span>';
}

function renderStars(n) {
  n = Math.max(0, Math.min(5, n | 0));
  let h = '';
  for (let i = 0; i < n; i++)     h += '<span class="star-on">★</span>';
  for (let i = n; i < 5; i++)     h += '<span class="star-off">☆</span>';
  return h;
}

// Heroicons (solid). Read better at 10–12 px than the outline variants.
const ICON_TAG  = '<svg class="w-3 h-3 flex-shrink-0" fill="currentColor" viewBox="0 0 24 24"><path fill-rule="evenodd" clip-rule="evenodd" d="M5.25 2.25a3 3 0 0 0-3 3v4.318a3 3 0 0 0 .879 2.121l9.58 9.581c.92.92 2.39 1.186 3.548.428a18.849 18.849 0 0 0 5.441-5.44c.758-1.16.492-2.629-.428-3.548l-9.58-9.581a3 3 0 0 0-2.122-.879H5.25ZM6.375 7.5a1.125 1.125 0 1 0 0-2.25 1.125 1.125 0 0 0 0 2.25Z"/></svg>';
const ICON_TYPE = '<svg class="w-3 h-3 flex-shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M3 4.875C3 3.839 3.84 3 4.875 3h4.5c1.036 0 1.875.84 1.875 1.875v4.5c0 1.036-.84 1.875-1.875 1.875h-4.5A1.875 1.875 0 0 1 3 9.375v-4.5ZM13.5 4.875c0-1.036.84-1.875 1.875-1.875h4.5C20.91 3 21.75 3.84 21.75 4.875v4.5c0 1.036-.84 1.875-1.875 1.875h-4.5a1.875 1.875 0 0 1-1.875-1.875v-4.5ZM3 15.375c0-1.036.84-1.875 1.875-1.875h4.5c1.036 0 1.875.84 1.875 1.875v4.5c0 1.036-.84 1.875-1.875 1.875h-4.5A1.875 1.875 0 0 1 3 19.875v-4.5ZM13.5 15.375c0-1.036.84-1.875 1.875-1.875h4.5c1.036 0 1.875.84 1.875 1.875v4.5c0 1.036-.84 1.875-1.875 1.875h-4.5a1.875 1.875 0 0 1-1.875-1.875v-4.5Z"/></svg>';

// "Zobacz" target — copied to the clipboard on click. We can't open a folder
// in Explorer directly from an http origin: `file:///` is blocked, `search-ms:`
// is unreliable cross-browser (Firefox ignores it; Edge in Win 11 often
// drops the `crumb=location` argument). A copy-to-clipboard + toast is the
// portable substitute — user pastes the path in Explorer's address bar.
function buildZobaczPath(c) {
  if (c.drive && c.seria) return c.drive + ':\\' + c.seria;
  if (c.drive)            return c.drive + ':\\';
  return c.alt;
}

function renderCard(c, query) {
  const r = RATINGS[c.rating] || RATINGS[0];
  const ratingNum = c.rating || 0;

  // "tag:..." queries highlight inside the tag chips; everything else
  // highlights the title.
  const isTagQuery = !!query && query.toLowerCase().startsWith('tag:');
  const titleQuery = isTagQuery ? '' : (query || '');
  const tagQuery   = isTagQuery ? query.slice(4).trim() : '';

  let yearBlock;
  const hasMeta = (c.tags && c.tags.length) || c.type || c.age != null;
  if (hasMeta) {
    const tagBtns = (c.tags || []).map(function (t) {
      return '<span class="btn-tag">' + ICON_TAG + '<span>' + highlightMatch(t, tagQuery) + '</span></span>';
    }).join(' ');
    const typeBtn = c.type
      ? '<span class="btn-tag">' + ICON_TYPE + '<span>' + esc(c.type) + '</span></span>'
      : '';
    const ageBtn = c.age != null
      ? '<span class="btn-' + c.age + '">+' + c.age + '</span>'
      : '';
    const tail = (typeBtn || ageBtn);
    const sep = (tagBtns && tail) ? '<br>' : '';
    yearBlock = tagBtns + sep + ' ' + typeBtn + ' ' + ageBtn;
  } else {
    // Year is already inside the title (e.g. "13 Posterunek 2 (1997-1998)"),
    // so leave the chip row empty here to avoid showing the year twice. The
    // `.card-year:empty` CSS rule collapses the now-empty <h5> so it doesn't
    // leave a phantom line below the title.
    yearBlock = '';
  }

  const tlParts = [];
  if (c.fileType) tlParts.push(esc(c.fileType));
  if (c.fileSize) tlParts.push(esc(c.fileSize) + ' GB');
  const tlBadge = tlParts.length
    ? '<div class="cover-badge absolute top-1.5 left-1.5">' + tlParts.join(' · ') + '</div>'
    : '';
  const trBadge = c.quality
    ? '<div class="cover-badge absolute top-1.5 right-1.5">' + esc(c.quality) + '</div>'
    : '';
  const langLines = c.language
    ? c.language.split('/').map(function (s) { return s.trim(); }).filter(Boolean)
    : [];
  const brBadge = langLines.length
    ? '<div class="cover-badge cover-badge--lang absolute bottom-1.5 right-1.5" title="' + esc(c.language) + '">' +
        langLines.map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('') +
      '</div>'
    : '';

  // Episode count is kept for serials/animes regardless, but suppressed for
  // single-disc films (count <= 1).
  const hoverLines = [];
  if (c.length) hoverLines.push('<div>' + esc(c.length) + '</div>');
  const epCount = c.episodes ? parseInt(c.episodes, 10) : 0;
  const showEp = c.episodes && (c.type === 'Serial' || c.type === 'Anime' || epCount > 1);
  if (showEp) hoverLines.push('<div>' + esc(c.episodes) + ' odc.</div>');
  const hoverOverlay = hoverLines.length
    ? '<div class="cover-hover">' + hoverLines.join('') + '</div>'
    : '';

  return '' +
    '<div class="p-2 flex w-1/2 sm:w-1/3 md:w-1/4 lg:w-1/5 xl:w-1/6">' +
      '<div class="card-modern w-full h-full flex flex-col">' +
        '<div class="relative cover-box">' +
          '<img src="' + c.cover + '" alt="' + esc(c.alt) + '" width="256" height="396" class="block w-full aspect-[256/396] object-fill" />' +
          hoverOverlay + tlBadge + trBadge + brBadge + coverAlertHtml(c) +
        '</div>' +
        '<div class="px-3 py-2 flex flex-col items-center gap-1.5 flex-1">' +
          '<div class="flex flex-col items-center justify-center gap-1 flex-1 min-h-[60px] w-full">' +
            '<h5 class="card-title">' + titleHtml(c.title, titleQuery) + '</h5>' +
            '<h5 class="card-year">' + yearBlock + '</h5>' +
          '</div>' +
          '<img src="' + r.url + '" title="' + esc(r.title) + '" alt="' + ratingNum + '/5" width="100" height="31" class="block">' +
          '<button type="button" data-zobacz="' + esc(buildZobaczPath(c)) + '" title="' + esc('Skopiuj do schowka, wklej w Eksploratorze:\n' + buildZobaczPath(c)) + '" class="btn-primary px-4 py-1 rounded-md text-white text-sm font-medium">Zobacz</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}

// sort: sheet | name-asc | name-desc | rating-desc | rating-asc-rated | date-desc | date-asc | length-desc
const state = {
  query: '',
  sort: 'sheet',
  types: null,
  ratings: null,
  tags: null,
  ages: null,
};

// Polish collator for the alphabetical sort modes. `sensitivity: base` makes
// case + diacritics blind ("Łowca" sorts among the L's, not at the end);
// `numeric: true` keeps "Sezon 2" before "Sezon 10" instead of after.
const PL_COLLATOR = new Intl.Collator('pl', { sensitivity: 'base', numeric: true });

function sortFiltered(items, mode) {
  const arr = items.slice();
  switch (mode) {
    case 'name-desc':
      arr.sort(function (a, b) { return PL_COLLATOR.compare(b.alt || '', a.alt || ''); });
      break;
    case 'rating-desc':
      arr.sort(function (a, b) { return (b.rating || 0) - (a.rating || 0); });
      break;
    case 'rating-asc-rated':
      // Worst-to-best — but `applyFilters` strips unrated (rating 0) entries
      // before calling us, so the result is only rated cards.
      arr.sort(function (a, b) { return (a.rating || 0) - (b.rating || 0); });
      break;
    case 'date-desc':
      arr.sort(function (a, b) { return (b._sortYear || 0) - (a._sortYear || 0); });
      break;
    case 'date-asc':
      // Missing years go to the END for asc too (treat as +Infinity).
      arr.sort(function (a, b) { return (a._sortYear || Infinity) - (b._sortYear || Infinity); });
      break;
    case 'length-desc':
      arr.sort(function (a, b) { return (b._sortLen || 0) - (a._sortLen || 0); });
      break;
    case 'length-asc':
      // Missing lengths sink to the end (treat as +Infinity), same convention
      // as date-asc — so "shortest first" doesn't bury the rated entries.
      arr.sort(function (a, b) { return (a._sortLen || Infinity) - (b._sortLen || Infinity); });
      break;
    case 'sheet':
      // No-op — Array.filter preserves order, and allData already arrives in
      // gviz row order, so a plain slice is exactly the sheet's layout.
      break;
    case 'name-asc':
    default:
      arr.sort(function (a, b) { return PL_COLLATOR.compare(a.alt || '', b.alt || ''); });
  }
  return arr;
}

// Populated by buildFilterSidebar. Maps each panel id to its full item list
// and corresponding state-Set key, so handleSidebarClick stays generic.
const filterDefs = {
  typ:   { items: [], key: 'types'   },
  ocena: { items: [], key: 'ratings' },
  tag:   { items: [], key: 'tags'    },
  wiek:  { items: [], key: 'ages'    },
};

let allData = null;
let currentController = null;
const container = document.getElementById('container');

function matchesFilters(c) {
  // For every panel, an *empty* Set means "this panel isn't restricting" —
  // otherwise "Odznacz wszystkie" on one panel + a single pick on another
  // panel would block everything, because `Set().has(x)` is always false.
  if (state.types && state.types.size && !state.types.has(c.type || UNTYPED)) return false;
  if (state.ratings && state.ratings.size && !state.ratings.has(String(c.rating || 0))) return false;
  if (state.ages && state.ages.size) {
    const k = c.age != null ? String(c.age) : UNAGE;
    if (!state.ages.has(k)) return false;
  }
  if (state.tags && state.tags.size) {
    if (c.tags && c.tags.length) {
      if (!c.tags.some(function (t) { return state.tags.has(t); })) return false;
    } else {
      if (!state.tags.has(UNTAGGED)) return false;
    }
  }

  if (state.query) {
    const q = state.query;
    if (q.toLowerCase().startsWith('tag:')) {
      const tq = q.slice(4).trim().toLowerCase();
      if (tq) {
        if (!c.tags || !c.tags.some(function (t) { return t.toLowerCase().includes(tq); })) return false;
      }
    } else {
      if (!c.title.toLowerCase().includes(q.toLowerCase())) return false;
    }
  }
  return true;
}

function applyFilters() {
  if (!allData) return;
  if (currentController) currentController.stop();
  container.innerHTML = '';
  if (window.scrollY > 0) window.scrollTo(0, 0);

  let filtered = allData.filter(matchesFilters);
  // "Gówna totalne" — sort by worst rating first, but exclude unrated entries
  // (otherwise everything-with-no-rating would dominate the top of the list).
  if (state.sort === 'rating-asc-rated') {
    filtered = filtered.filter(function (c) { return (c.rating || 0) > 0; });
  }
  if (filtered.length === 0) {
    container.innerHTML =
      '<div class="brak">' +
        'Nie znaleziono żadnych pozycji.' +
        '<img src="gfx/archiwa.png" alt="" onerror="this.style.display=\'none\'" class="block mx-auto mt-6 max-w-md rounded-lg shadow-xl">' +
      '</div>';
    currentController = null;
    return;
  }
  const sorted = sortFiltered(filtered, state.sort);
  currentController = startProgressiveRender(sorted, container, state.query);
}

function startProgressiveRender(data, container, query) {
  let cursor = 0;
  let stopped = false;

  const sentinel = document.createElement('div');
  sentinel.style.cssText = 'flex-basis:100%;height:1px;';
  container.appendChild(sentinel);

  function renderBatch() {
    if (stopped || cursor >= data.length) return false;
    const slice = data.slice(cursor, cursor + BATCH_SIZE);
    cursor += slice.length;

    const tmp = document.createElement('template');
    tmp.innerHTML = slice.map(function (c) { return renderCard(c, query); }).join('');
    const cards = Array.from(tmp.content.children);
    cards.forEach(function (card, i) {
      card.classList.add('card-fade');
      // Pin the source entry on the DOM so the modal-open click handler can
      // look it up without re-deriving it from a serialised data-* attribute.
      card._pafEntry = slice[i];
      container.insertBefore(card, sentinel);
    });
    void container.offsetHeight;

    // Fade each card in once its stagger elapses — no waiting for the cover.
    // Every card boots up showing cover/placeholder.jpg; backgroundProbeCover
    // requests cover/<obrazek>.jpg in the background and swaps the real poster
    // in if (and only when) it loads.
    cards.forEach(function (c, i) {
      const cover = c.querySelector('img');
      const delay = i * STAGGER_MS;
      setTimeout(function () {
        if (!stopped) c.classList.add('card-shown');
      }, delay);
      if (cover) backgroundProbeCover(cover, slice[i]);
    });
    return true;
  }

  function fillUntilOutOfView() {
    if (stopped) return;
    while (cursor < data.length) {
      const rect = sentinel.getBoundingClientRect();
      if (rect.top > window.innerHeight + PREFETCH_MARGIN_PX) break;
      renderBatch();
    }
    if (cursor >= data.length) {
      observer.disconnect();
      if (sentinel.parentNode) sentinel.remove();
    }
  }

  const observer = new IntersectionObserver(function (entries) {
    if (entries[0].isIntersecting) fillUntilOutOfView();
  }, { rootMargin: PREFETCH_MARGIN_PX + 'px 0px' });

  fillUntilOutOfView();
  if (cursor < data.length) observer.observe(sentinel);

  return {
    stop: function () {
      stopped = true;
      observer.disconnect();
      if (sentinel.parentNode) sentinel.remove();
    }
  };
}

function refreshToggleLabel(section) {
  const def = filterDefs[section];
  if (!def) return;
  const set = state[def.key];
  const sidebar = document.getElementById('filtry');
  const btn = sidebar.querySelector('.filter-btn-all[data-section="' + section + '"]');
  if (btn) btn.textContent = set.size === def.items.length ? 'Odznacz wszystkie' : 'Zaznacz wszystkie';
}

function handleSidebarClick(e) {
  const btn = e.target.closest('button');
  if (!btn) return;

  if (btn.id === 'myRefresh') {
    onRefreshClick(btn);
    return;
  }

  const section = btn.dataset.section;
  if (!section || !filterDefs[section]) return;
  const def = filterDefs[section];
  const set = state[def.key];
  const sidebar = document.getElementById('filtry');

  if (btn.classList.contains('filter-btn-all')) {
    const allActive = set.size === def.items.length;
    const targets = sidebar.querySelectorAll('.filter-btn[data-section="' + section + '"]');
    if (allActive) {
      set.clear();
      targets.forEach(function (b) { b.classList.remove('active'); });
    } else {
      def.items.forEach(function (v) { set.add(String(v)); });
      targets.forEach(function (b) { b.classList.add('active'); });
    }
    refreshToggleLabel(section);
    applyFilters();
    return;
  }

  if (btn.classList.contains('filter-btn')) {
    const v = btn.dataset.value;
    if (set.has(v)) {
      set.delete(v);
      btn.classList.remove('active');
    } else {
      set.add(v);
      btn.classList.add('active');
    }
    refreshToggleLabel(section);
    applyFilters();
  }
}

function buildFilterSidebar(data) {
  const types = new Set(), tags = new Set(), ages = new Set();
  let hasUntyped = false, hasUntagged = false, hasUnaged = false;
  data.forEach(function (c) {
    if (c.type) types.add(c.type); else hasUntyped = true;
    if (c.tags && c.tags.length) c.tags.forEach(function (t) { tags.add(t); });
    else hasUntagged = true;
    if (c.age != null) ages.add(c.age); else hasUnaged = true;
  });

  const typesList = [...types].sort();
  if (hasUntyped) typesList.push(UNTYPED);

  const ratingsList = ['5', '4', '3', '2', '1', '0'];

  const tagsList = [...tags].sort();
  if (hasUntagged) tagsList.push(UNTAGGED);

  const agesList = [...ages].sort(function (a, b) { return a - b; }).map(String);
  if (hasUnaged) agesList.push(UNAGE);

  // Nothing-selected by default; combined with the empty-Set guard in
  // matchesFilters, every card is visible on first load and the user narrows
  // by clicking filters in.
  state.types   = new Set();
  state.ratings = new Set();
  state.tags    = new Set();
  state.ages    = new Set();

  filterDefs.typ.items   = typesList;
  filterDefs.ocena.items = ratingsList;
  filterDefs.tag.items   = tagsList;
  filterDefs.wiek.items  = agesList;

  // labelFn returns raw HTML — labelRating emits styled <span> stars — so each
  // label function is responsible for escaping any data-derived strings.
  function labelType(t)   { return t === UNTYPED  ? 'Bez typu'  : esc(t); }
  function labelTag(t)    { return t === UNTAGGED ? 'Bez tagów' : esc(t); }
  function labelAge(a)    { return a === UNAGE    ? 'Bez wieku' : '+' + esc(a); }
  function labelRating(r) { return renderStars(parseInt(r, 10)); }

  function panelHtml(section, title, items, labelFn) {
    const buttons = items.map(function (v) {
      return '<button type="button" class="filter-btn" data-section="' + section +
             '" data-value="' + esc(String(v)) + '">' + labelFn(v) + '</button>';
    }).join('');
    // Wraps each filter category in a section so the mobile layout can
    // collapse it accordion-style; on desktop the wrapper is purely structural
    // and the content is always visible.
    return '<div class="filtry-section">' +
             '<button type="button" class="filtry-naglowek">' + esc(title) + '</button>' +
             '<div class="filtry-section-content">' + buttons +
               '<button type="button" class="filter-btn-all" data-section="' + section + '">Zaznacz wszystkie</button>' +
             '</div>' +
           '</div>';
  }

  const sidebar = document.getElementById('filtry');
  sidebar.innerHTML =
    '<button id="myRefresh" type="button" title="Odśwież dane katalogu bazując na magicznym arkuszu Natpyriosa" class="btn-primary px-3 py-1.5 rounded-lg text-white text-xs font-semibold w-full">Pobierz dane</button>' +
    panelHtml('typ',   'Typ',   typesList,   labelType)   +
    panelHtml('ocena', 'Ocena', ratingsList, labelRating) +
    panelHtml('tag',   'Tag',   tagsList,    labelTag)    +
    panelHtml('wiek',  'Wiek',  agesList,    labelAge);

  // buildFilterSidebar runs again on every "Pobierz dane" refresh, so attach
  // the delegated click handler only once — innerHTML rewrites don't drop it.
  if (!sidebar.dataset.wired) {
    sidebar.dataset.wired = '1';
    sidebar.addEventListener('click', handleSidebarClick);
  }
}

function smoothScrollTop() {
  const startY = window.scrollY;
  if (startY === 0) return;
  const duration = Math.min(700, Math.max(280, startY * 0.25));
  const startTime = performance.now();
  let aborted = false;
  function abort() { aborted = true; }
  window.addEventListener('wheel',      abort, { once: true, passive: true });
  window.addEventListener('touchstart', abort, { once: true, passive: true });
  function step(now) {
    if (aborted) return;
    const t = Math.min((now - startTime) / duration, 1);
    const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic — fast start, slow finish
    window.scrollTo(0, startY * (1 - eased));
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function wireSearchInput() {
  const input = document.getElementById('myInput');
  const clear = document.getElementById('myClear');

  function sync() {
    const raw = input.value;
    state.query = raw.trim();
    if (clear) clear.classList.toggle('hidden', raw.length === 0);
    applyFilters();
  }

  input.addEventListener('input', sync);

  if (clear) {
    clear.addEventListener('click', function () {
      input.value = '';
      state.query = '';
      clear.classList.add('hidden');
      applyFilters();
      input.focus();
    });
  }
}

function wireSortControl() {
  const sel = document.getElementById('sort');
  if (!sel) return;
  sel.value = state.sort;
  sel.addEventListener('change', function () {
    state.sort = this.value;
    applyFilters();
  });
}

function rowToEntry(row) {
  // CSV row — already an array of plain strings (each cell = displayed text).
  // No type coercion to undo, no Date(…) serialisation to parse.
  function cell(i) {
    const v = row && row[i];
    return v == null ? '' : String(v).trim();
  }

  const nazwa = cell(SHEET_COL.NAZWA);
  if (!nazwa) return null;

  const dysk     = cell(SHEET_COL.DYSK);
  const seriaRaw = cell(SHEET_COL.SERIA);
  // Folder names on disk can't contain ":" — strip it so the search-ms URL
  // points at the actual folder ("Avatar: Legenda…" → "Avatar Legenda…").
  const seria    = seriaRaw.replace(/:/g, '');
  let   rok      = cell(SHEET_COL.ROK);
  // ROK fallback. Column F has absolute priority — if it has anything in it,
  // we use that. Only when F comes back empty AND this row is the series
  // root (NAZWA equals SERIA without its "(YYYY)" suffix) do we pull the
  // year range out of SERIA. For sub-entries like "Breaking Bad Sezon 5" in
  // series "Breaking Bad (2008-2013)" the full-series range would falsely
  // suggest the season spans the entire 5-year run, so we leave the year
  // blank and let the user fill F if they want season-specific dates.
  if (!rok && nazwa) {
    const m = seriaRaw.match(/^(.*?)\s*\((\d{4}(?:\s*[-–—]\s*\d{4})?)\)\s*$/);
    if (m && m[1].trim() === nazwa.trim()) rok = m[2];
  }
  const odc      = cell(SHEET_COL.ODC);
  const jezyk    = cell(SHEET_COL.LANGUAGE);
  const dlugosc  = cell(SHEET_COL.DLUGOSC);
  const jakosc   = cell(SHEET_COL.JAKOSC);
  const filetype = cell(SHEET_COL.FILETYPE);
  const gb       = cell(SHEET_COL.GB);
  const ocena    = cell(SHEET_COL.OCENA);
  const wiek     = cell(SHEET_COL.WIEK);
  const tagi     = cell(SHEET_COL.TAGI);
  const rodzaj   = cell(SHEET_COL.RODZAJ);
  const opis     = cell(SHEET_COL.OPIS);
  // Cover file name without extension — see coverUrl(). cell() trims it, so a
  // stray space before/after the value doesn't break the lookup.
  const obrazek  = cell(SHEET_COL.OBRAZEK);

  // Extract a single 4-digit year — used for the date sort key.
  const yearMatch = rok ? rok.match(/(\d{4})/) : null;
  const yearNum   = yearMatch ? parseInt(yearMatch[1], 10) : null;

  const title  = rok ? (nazwa + ' (' + rok + ')') : nazwa;
  // Every card boots up showing the placeholder; backgroundProbeCover swaps
  // in cover/<obrazek>.jpg once (and only if) that file actually loads.
  const cover  = COVER_PLACEHOLDER;
  // LEGACY: const cover = 'cover/' + encodeURIComponent(sanitizeCoverName(nazwa)) + '.jpeg';
  const tags   = tagi ? tagi.split(',').map(function (t) { return t.trim(); }).filter(Boolean) : [];
  const rating = parseInt(ocena, 10) || 0;
  const ageM   = wiek.match(/(\d+)/);
  const age    = ageM ? parseInt(ageM[1], 10) : null;
  // yearNum from above feeds entry._sortYear at the end.

  const entry = { title: title, cover: cover, alt: nazwa, rating: rating };
  const hasMeta = rodzaj || tags.length || age != null;
  if (hasMeta) {
    if (tags.length) entry.tags = tags;
    if (rodzaj)      entry.type = rodzaj;
    if (age != null) entry.age  = age;
  }

  if (dlugosc)  entry.length   = dlugosc;
  if (odc)      entry.episodes = odc;
  if (jezyk)    entry.language = jezyk;
  if (jakosc)   entry.quality  = jakosc;
  if (filetype) entry.fileType = filetype;
  if (gb)       entry.fileSize = gb;
  if (opis)     entry.opis     = opis;
  if (obrazek)  entry.obrazek  = obrazek;

  // "Zobacz" target — drive comes from the Dysk column via DRIVE_MAP, folder
  // name from the Seria column. Both kept on the entry so renderCard can
  // build the search-ms URL without re-mapping.
  const drive = DRIVE_MAP[dysk.toLowerCase()];
  if (drive) entry.drive = drive;
  if (seria) entry.seria = seria;

  // Pre-computed sort keys — parsed once here so sortFiltered() can do plain
  // numeric compares instead of regex/split per swap. _sortYear is just the
  // first 4-digit chunk for date sorts.
  // LEGACY (year-suffixed cover lookups): if (rok) entry._yearStr = rok;
  if (yearNum) entry._sortYear = yearNum;
  if (dlugosc) {
    const parts = dlugosc.split(':').map(function (s) { return parseInt(s, 10) || 0; });
    let secs = 0;
    if (parts.length === 3) secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
    else if (parts.length === 2) secs = parts[0] * 60 + parts[1];
    if (secs) entry._sortLen = secs;
  }

  return entry;
}

// RFC-4180-ish CSV parser. Handles quoted fields, escaped quotes (""), CRLF
// and LF newlines, BOM. Good enough for what gviz emits — it always quotes
// fields containing commas/quotes/newlines and uses \n line separators.
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let cur = [];
  let field = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuote) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuote = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      inQuote = true;
    } else if (c === ',') {
      cur.push(field); field = '';
    } else if (c === '\n') {
      cur.push(field); rows.push(cur); cur = []; field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field !== '' || cur.length) { cur.push(field); rows.push(cur); }
  return rows;
}

function parseGvizResponse(text) {
  const rows = parseCSV(text);
  if (rows.length === 0) throw new Error('empty CSV response');
  // First row is the column header — drop it.
  return rows.slice(1).map(rowToEntry).filter(Boolean);
}

/* LEGACY (disabled, kept as an emergency fallback) — cover index and per-year
   collision handling. Both only existed to shorten the old multi-candidate
   fallback chain; with one deterministic URL per entry there is nothing to
   remember and nothing to disambiguate (two rows sharing a Nazwa simply get
   different "obrazek" values, e.g. "Gladiator 2000" / "Gladiator 2024").

// Cover index — remembers `alt → working URL` across sessions, so a card whose
// poster is named e.g. `Avatar.jpg` instead of the canonical `Avatar.jpeg`
// doesn't have to walk the fallback chain on every visit. Populated by
// attachCoverFallback whenever an image actually loads; consulted by
// applyCollisionCovers when picking the initial img.src.
const COVER_INDEX_KEY = 'paf_cover_index_v1';
let _coverIndex = (function () {
  try {
    const raw = localStorage.getItem(COVER_INDEX_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return (obj && typeof obj === 'object') ? obj : {};
  } catch (e) { return {}; }
})();
let _coverIndexFlushTimer = null;

function coverIndexKey(alt, year) {
  // Colliding entries (two rows sharing a Nazwa) are keyed by alt+year so the
  // two posters resolve independently; everyone else keys on alt alone.
  return year ? alt + '|' + year : alt;
}
function getCoverFromIndex(alt, year) {
  return _coverIndex[coverIndexKey(alt, year)] || null;
}
function setCoverInIndex(alt, year, url) {
  const key = coverIndexKey(alt, year);
  if (_coverIndex[key] === url) return;
  _coverIndex[key] = url;
  // Debounced write — first-paint can fire dozens of load events near
  // simultaneously and we'd otherwise serialize the whole map per card.
  if (_coverIndexFlushTimer) clearTimeout(_coverIndexFlushTimer);
  _coverIndexFlushTimer = setTimeout(function () {
    _coverIndexFlushTimer = null;
    try { localStorage.setItem(COVER_INDEX_KEY, JSON.stringify(_coverIndex)); }
    catch (e) { console.warn('cover index write failed:', e); }
  }, 500);
}
// img.src is absolute (http://host/cover/...); we store the relative form
// so the index travels across hosts. Returns null if the URL isn't a
// cover URL (e.g. someone set it to the placeholder).
function relativeCoverUrl(absoluteSrc) {
  const m = String(absoluteSrc || '').match(/cover\/[^?#]+/);
  return m ? m[0] : null;
}

// Every card boots up showing the placeholder; backgroundProbeCover swaps in
// the real poster (if any) once it lands. Only side effect here is flagging
// duplicates so backgroundProbeCover knows to try year-suffixed candidates.
function applyCollisionCovers(entries) {
  const counts = new Map();
  entries.forEach(function (e) {
    counts.set(e.alt, (counts.get(e.alt) || 0) + 1);
  });
  entries.forEach(function (e) {
    const colliding = counts.get(e.alt) > 1 && e._sortYear;
    if (colliding) e._colliding = true; else delete e._colliding;
    e.cover = COVER_PLACEHOLDER;
  });
}
*/

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c || typeof c.ts !== 'number' || !Array.isArray(c.data)) return null;
    return c;
  } catch (e) { return null; }
}

function writeCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ data: data, ts: Date.now() }));
  } catch (e) {
    // Storage full or disabled — non-fatal, page still works for this session
    console.warn('localStorage write failed:', e);
  }
}

async function loadData(forceFresh) {
  if (!forceFresh) {
    const cached = readCache();
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }
  }
  try {
    // On a "Pobierz dane" click, the URL must change or the browser will
    // happily serve the previous CSV out of its HTTP cache and we'd never
    // see fresh edits. A timestamp query param is the most portable bust.
    const url = forceFresh ? SHEETS_CSV_URL + '&_=' + Date.now() : SHEETS_CSV_URL;
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    const entries = parseGvizResponse(text);
    writeCache(entries);
    return entries;
  } catch (err) {
    // Network/CORS failure — fall back to whatever's cached, even if stale.
    const stale = readCache();
    if (stale) {
      console.warn('Live fetch failed, using stale cache:', err);
      return stale.data;
    }
    throw err;
  }
}

// Probe cover/<obrazek>.jpg with a hidden Image() request and swap the
// displayed img (and entry.cover) once it loads. Runs in the background — the
// card has already been faded in showing the placeholder, so a slow download
// doesn't hold up the UI. If the file is missing the placeholder stays.
function backgroundProbeCover(displayedImg, entry) {
  const name = entry.obrazek || '';
  // No value → nothing to look for. Forbidden characters → such a file can't
  // exist; the card shows coverAlertHtml() instead of a pointless request.
  if (!name || forbiddenCoverChars(name).length) return;

  const url = coverUrl(name);
  const probe = new Image();
  probe.addEventListener('load', function () {
    // Card might have been removed by a filter/sort change while the probe
    // was in flight — bail silently rather than poking a detached element.
    if (!displayedImg.parentNode) return;
    displayedImg.src = url;
    entry.cover = url; // modal & re-renders read entry.cover, not the img
  }, { once: true });
  probe.src = url;
}

/* LEGACY (disabled, kept as an emergency fallback) — the old lookup guessed the
   file name: every extension × three ":"-replacement strategies × diacritic /
   lower-case variants × optional year suffix, walking the list until something
   loaded. To bring it back, restore this block together with the two LEGACY
   blocks above (sanitizeCoverName, cover index / applyCollisionCovers).

// rowToEntry emits cover/<name>.jpeg where <name> uses ":" → " -". On error,
// the fallback chain walks: every extension, then alternative ":"-replacement
// strategies ("-" and "" — naked space), then placeholder. This covers files
// named "Atlantyda - …" / "Atlantyda- …" / "Atlantyda …" without forcing
// the user to keep them in lockstep with the sanitize rule.
const COVER_EXTS        = ['.jpeg', '.jpg', '.png', '.webp'];

function coverNameVariants(nazwa) {
  function clean(s) {
    return String(s || '')
      .replace(/[\/\\<>"|?*]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  // NFD decomposes most diacritics (ą, ó, ś, …) into base + combining mark,
  // which we then strip — but `ł`/`Ł` are precomposed single codepoints and
  // need explicit substitution.
  function stripDiacritics(s) {
    return s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L');
  }

  // For each of the three ":"-replacement strategies, emit 4 forms:
  // {original, diacritics-stripped} × {as-is, lower-case}. No-space forms
  // were dropped — they doubled the candidate count for every multi-word
  // title with no real-world hit rate, so they were the worst offender in
  // the fallback-chain 404 cascade.
  const bases = [' -', '-', ''].map(function (rep) {
    return clean(nazwa.replace(/:/g, rep));
  });

  const forms = [];
  bases.forEach(function (base) {
    const stripped = stripDiacritics(base);
    forms.push(
      base,               stripped,
      base.toLowerCase(), stripped.toLowerCase()
    );
  });

  const seen = new Set();
  return forms.filter(function (s) {
    if (!s || seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}

function buildCoverCandidates(nazwa, year, preferYear) {
  const urls = [];
  function pushYearSuffix() {
    if (!year) return;
    // Just the canonical "<Nazwa> <year>.<ext>" — no diacritic/case variants.
    // The full year string is preserved (so "1997-2001" maps to a file named
    // "Nazwa 1997-2001.jpg", not just "Nazwa 1997.jpg").
    const yearName = sanitizeCoverName(nazwa) + ' ' + year;
    COVER_EXTS.forEach(function (ext) {
      urls.push('cover/' + encodeURIComponent(yearName) + ext);
    });
  }
  function pushCanonical() {
    coverNameVariants(nazwa).forEach(function (variant) {
      COVER_EXTS.forEach(function (ext) {
        urls.push('cover/' + encodeURIComponent(variant) + ext);
      });
    });
  }
  // Colliding entries (two+ rows share a Nazwa) try the year-suffixed form
  // first so a per-year poster wins over the shared one. Unique entries try
  // the canonical first and only fall back to year-suffixed if the user
  // happened to name their file "Nazwa 2024.jpg".
  if (preferYear) {
    pushYearSuffix();
    pushCanonical();
  } else {
    pushCanonical();
    pushYearSuffix();
  }
  urls.push(COVER_PLACEHOLDER);
  return urls;
}

// Probe candidate URLs with hidden Image() requests, swapping the displayed
// img (and entry.cover, and the cover index) on the first hit. Runs entirely
// in the background — the card has already been faded in showing the
// placeholder, so a slow chain walk doesn't hold up the UI. If every candidate
// 404s the placeholder stays.
function backgroundProbeCover(displayedImg, entry) {
  // Use the raw year string ("2024", "1997-2001", …) so year-suffixed files
  // match the user's actual filename, not just the first 4-digit chunk.
  const year = entry._yearStr || '';
  const cachedUrl = getCoverFromIndex(entry.alt || '', year);
  let candidates = buildCoverCandidates(entry.alt || '', year, !!entry._colliding)
    .filter(function (u) { return u !== COVER_PLACEHOLDER; });
  // Cached hit goes first so a returning visitor's swap is one request
  // (usually an HTTP-cache hit on top of that).
  if (cachedUrl) {
    candidates = [cachedUrl].concat(candidates.filter(function (u) { return u !== cachedUrl; }));
  }

  let idx = 0;
  function tryNext() {
    if (idx >= candidates.length) return; // give up, placeholder stays
    const url = candidates[idx++];
    const probe = new Image();
    probe.addEventListener('load', function () {
      // Card might have been removed by a filter/sort change while the probe
      // was in flight — bail silently rather than poking a detached element.
      if (!displayedImg.parentNode) return;
      displayedImg.src = url;
      entry.cover = url; // modal & re-renders read entry.cover, not the img
      setCoverInIndex(entry.alt || '', year, url);
    }, { once: true });
    probe.addEventListener('error', tryNext, { once: true });
    probe.src = url;
  }
  tryNext();
}
*/

function reloadAll(data) {
  allData = data;
  buildFilterSidebar(data);
  applyFilters();
}

let _toastTimer = null;
function showToast(msg, ms) {
  let t = document.getElementById('paf-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'paf-toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('visible');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function () { t.classList.remove('visible'); }, ms || 2500);
}

function copyZobaczPath(btn) {
  const path = btn.dataset.zobacz;
  if (!path) return;
  if (!navigator.clipboard) {
    showToast('Schowek niedostępny w tej przeglądarce');
    return;
  }
  navigator.clipboard.writeText(path).then(
    function () { showToast('Skopiowano: ' + path); },
    function () { showToast('Nie udało się skopiować'); }
  );
}

// "Skopiuj nazwę do schowka" inside the cover alert — copies the proposed
// (forbidden-characters-free) file name.
function copyCoverName(btn) {
  const name = btn.dataset.copyCover;
  if (!name) return;
  if (!navigator.clipboard) {
    showToast('Schowek niedostępny w tej przeglądarce');
    return;
  }
  navigator.clipboard.writeText(name).then(
    // Longer than the default: two instructions to read.
    function () { showToast('Skopiowano "' + name + '" do schowka - nazwij tak plik i wklej tę nazwę do kolumny T (obrazek) w arkuszu.', 7000); },
    function () { showToast('Nie udało się skopiować'); }
  );
}

function metaItem(label, value) {
  return '<div class="paf-modal-meta-item">' +
    '<span class="paf-modal-meta-label">' + esc(label) + '</span>' +
    '<span class="paf-modal-meta-value">' + esc(value) + '</span>' +
  '</div>';
}

// ---------- settings (gear icon in the top bar) ----------
// Persisted in localStorage as one JSON object; unknown / missing keys fall
// back to SETTINGS_DEFAULTS, so adding a setting later needs no migration.
// Each control in #paf-settings carries data-setting="<key>".
const SETTINGS_KEY = 'paf_settings_v1';
const SETTINGS_DEFAULTS = { cover3d: false, logoLeft: false, theme: 'navy' };
const settings = (function () {
  try {
    return Object.assign({}, SETTINGS_DEFAULTS, JSON.parse(localStorage.getItem(SETTINGS_KEY)));
  } catch (e) {
    return Object.assign({}, SETTINGS_DEFAULTS);
  }
})();

// Checkboxes store true/false; a group of radios sharing one data-setting
// stores the checked one's value.
function wireSettings() {
  document.querySelectorAll('#paf-settings [data-setting]').forEach(function (input) {
    const key = input.dataset.setting, isRadio = input.type === 'radio';
    input.checked = isRadio ? settings[key] === input.value : !!settings[key];
    input.addEventListener('change', function () {
      settings[key] = isRadio ? input.value : input.checked;
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
      applySettings();
    });
  });
  applySettings();
}

// Settings that change how the page looks are all CSS, keyed off attributes
// on <html>: data-theme picks the colours, data-logo-left the one-bar layout
// (both in css/styles.css). This only sets the attributes — index.html does
// the same from the saved values before first paint — and keeps the
// browser-chrome colour on phones in step with the theme.
function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.toggleAttribute('data-logo-left', !!settings.logoLeft);
  // Read off the top bar rather than the root: in the "mixed" theme the frame
  // has its own colours, and the frame is what touches the browser chrome.
  const meta = document.querySelector('meta[name="theme-color"]');
  const frame = document.querySelector('.paf-chrome') || root;
  if (meta) meta.content = 'rgb(' + getComputedStyle(frame).getPropertyValue('--paf-bg').trim().split(/\s+/).join(', ') + ')';
}

function openSettings() {
  document.getElementById('paf-settings').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeSettings() {
  const modal = document.getElementById('paf-settings');
  if (!modal.classList.contains('open')) return;
  modal.classList.remove('open');
  document.body.style.overflow = '';
}

// [label, value] rows of the detail grid — shared by the modal and the back
// of the 3D case.
function entryMeta(c) {
  const meta = [];
  if (c.length)   meta.push(['Długość', c.length]);
  if (c.episodes) meta.push(['Odcinki', c.episodes]);
  if (c.language) meta.push(['Język', c.language]);
  if (c.quality)  meta.push(['Jakość', c.quality]);
  if (c.fileType || c.fileSize) {
    const parts = [];
    if (c.fileType) parts.push(c.fileType);
    if (c.fileSize) parts.push(c.fileSize + ' GB');
    meta.push(['Plik', parts.join(' · ')]);
  }
  if (c.drive && c.seria) meta.push(['Folder', c.drive + ':\\' + c.seria]);
  return meta;
}

// Card click. Default: the detail modal. With "Okładki 3D po kliknięciu" on:
// a rotatable 3D case. box3d.js (and three.js with it) is imported on demand,
// so visitors who leave the setting off never download it; if it can't load
// or WebGL is missing, the modal still opens.
function openEntry(c) {
  if (!settings.cover3d) { openModal(c); return; }
  const chips = (c.tags || []).map(function (t) { return { text: t }; });
  if (c.type)        chips.push({ text: c.type });
  if (c.age != null) chips.push({ text: '+' + c.age, age: c.age });
  const yearM = c.title.match(/\(([^()]*\d{4}[^()]*)\)$/);
  const hasCover = c.obrazek && !forbiddenCoverChars(c.obrazek).length;
  import('./box3d.js?v=20261230c').then(function (m) {
    return m.openBox3d({
      title: c.title, name: c.alt, yearText: yearM ? yearM[1] : '', year: c._sortYear,
      quality: c.quality, fileSize: c.fileSize, episodes: c.episodes, rating: c.rating || 0, age: c.age,
      chips: chips, opis: c.opis || '',
      meta: entryMeta(c),
      cover: hasCover ? coverUrl(c.obrazek) : COVER_PLACEHOLDER, fallbackCover: COVER_PLACEHOLDER,
    });
  }).catch(function (err) {
    console.error(err);
    showToast('Nie udało się wczytać podglądu 3D');
    openModal(c);
  });
}

function openModal(c) {
  const modal = document.getElementById('paf-modal');
  if (!modal) return;
  const card = modal.querySelector('.paf-modal-card');
  if (!card) return;

  const r = RATINGS[c.rating] || RATINGS[0];
  const ratingNum = c.rating || 0;

  const chips = [];
  (c.tags || []).forEach(function (t) {
    chips.push('<span class="btn-tag">' + ICON_TAG + '<span>' + esc(t) + '</span></span>');
  });
  if (c.type)        chips.push('<span class="btn-tag">' + ICON_TYPE + '<span>' + esc(c.type) + '</span></span>');
  if (c.age != null) chips.push('<span class="btn-' + c.age + '">+' + c.age + '</span>');

  const meta = entryMeta(c).map(function (m) { return metaItem(m[0], m[1]); });

  card.innerHTML =
    '<button type="button" class="paf-modal-close" aria-label="Zamknij">×</button>' +
    '<div class="paf-modal-cover"><img src="' + c.cover + '" alt="' + esc(c.alt) + '">' + coverAlertHtml(c) + '</div>' +
    '<div class="paf-modal-info">' +
      '<h2 class="paf-modal-title">' + titleHtml(c.title, '') + '</h2>' +
      '<div class="paf-modal-rating"><img src="' + r.url + '" title="' + esc(r.title) + '" alt="' + ratingNum + '/5" width="100" height="31"></div>' +
      (chips.length ? '<div class="paf-modal-chips">' + chips.join(' ') + '</div>' : '') +
      (c.opis ? '<p class="paf-modal-opis">' + esc(c.opis) + '</p>' : '') +
      (meta.length ? '<div class="paf-modal-meta">' + meta.join('') + '</div>' : '') +
    '</div>';

  // Probe the modal cover the same way the cards do: if entry.cover is still
  // the placeholder (the card's probe hadn't finished before the user clicked),
  // this loads the real poster and swaps it in; if entry.cover is already a
  // real URL, the probe resolves from HTTP cache.
  const modalCover = card.querySelector('.paf-modal-cover img');
  if (modalCover) backgroundProbeCover(modalCover, c);

  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  const modal = document.getElementById('paf-modal');
  if (!modal) return;
  modal.classList.remove('open');
  document.body.style.overflow = '';
}

function handleAppClick(e) {
  // 1. "Zobacz" button copies the folder path. Handled first so we don't
  //    also open the modal underneath it.
  const zobaczBtn = e.target.closest('[data-zobacz]');
  if (zobaczBtn) {
    e.preventDefault();
    copyZobaczPath(zobaczBtn);
    return;
  }

  // 1b. "Skopiuj nazwę do schowka" in the cover alert — same deal: it lives
  //     on a card and inside the modal, and must not trigger either.
  const copyNameBtn = e.target.closest('[data-copy-cover]');
  if (copyNameBtn) {
    e.preventDefault();
    copyCoverName(copyNameBtn);
    return;
  }

  // 2. Modal close (X button) and backdrop clicks.
  const modal = document.getElementById('paf-modal');
  if (modal && modal.classList.contains('open')) {
    if (e.target.closest('.paf-modal-close')) { closeModal(); return; }
    if (!e.target.closest('.paf-modal-card'))  { closeModal(); return; }
    return; // click inside the modal content — no-op
  }

  // 2b. Settings: the gear opens it; X and backdrop clicks close it.
  if (e.target.closest('#settingsBtn')) { openSettings(); return; }
  const settingsModal = document.getElementById('paf-settings');
  if (settingsModal.classList.contains('open')) {
    if (e.target.closest('.paf-modal-close') || !e.target.closest('.paf-modal-card')) closeSettings();
    return;
  }

  // 3. Mobile accordion: toggle a filter section's `.is-expanded` when its
  //    header is clicked. Desktop CSS hides the chevron and forces content
  //    visible, so this toggle becomes inert there.
  const sectionHeader = e.target.closest('.filtry-naglowek');
  if (sectionHeader) {
    const section = sectionHeader.closest('.filtry-section');
    if (section) section.classList.toggle('is-expanded');
    return;
  }

  // 4. Anywhere on a card opens that entry's details (modal or 3D case).
  const cardEl = e.target.closest('.p-2');
  if (cardEl && cardEl._pafEntry) openEntry(cardEl._pafEntry);
}

async function onRefreshClick(btn) {
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Pobieranie...';
  try {
    const data = await loadData(true);
    reloadAll(data);
    btn.textContent = 'Pobrano!';
    setTimeout(function () { btn.textContent = orig; }, 1200);
  } catch (err) {
    console.error(err);
    btn.textContent = 'Błąd';
    setTimeout(function () { btn.textContent = orig; }, 2000);
  } finally {
    btn.disabled = false;
  }
}

(async function () {
  const back = document.getElementById('myBtn');
  if (back) back.addEventListener('click', smoothScrollTop);

  // Wire DOM-static listeners once, before fetch. applyFilters() bails early
  // when allData is null so a stray keystroke before the first load is fine.
  wireSearchInput();
  wireSortControl();
  wireSettings();
  document.addEventListener('click', handleAppClick);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeModal(); closeSettings(); } });

  try {
    const data = await loadData(false);
    reloadAll(data);
  } catch (err) {
    container.innerHTML =
      '<p style="padding:100px;text-align:center;color:#fff;">' +
      'Błąd ładowania danych z Google Sheets: ' + esc(err.message) + '<br>' +
      'Sprawdź połączenie i odśwież stronę, albo użyj "Pobierz dane" w panelu po lewej.' +
      '</p>';
  }
})();
