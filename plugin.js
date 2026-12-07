// Compilations — a library page for various-artists albums in Cider.
// Adds a "Compilations" entry to the sidebar's Library section. The page lists every library album whose
// tracks are by many different artists (Apple Music files these under the first track's artist), using
// Cider's own album grid so it looks and behaves like the Albums page.
// Plain DOM, no build step. Edit and reload Cider (Ctrl+R) to apply changes.

const ID = 'yesnocancel.compilations';
const ELEMENT = 'compilations-page';
const PAGE_PATH = `/ugc/plugins/ce/${ELEMENT}`;
const ALBUMS_PATH = '/am/library/albums';
const CACHE_KEY = 'compilations:scan:v2'; // result of the last library scan
const CACHE_MAX_AGE = 12 * 60 * 60 * 1000; // rescan in the background after 12 hours
const DEFAULTS = { sort: 'title', sortDir: 'asc', include: [], exclude: [] };

// An album counts as a compilation when it has at least this many different track artists
// and no single artist has more than this share of its tracks.
const MIN_ARTISTS = 3;
const MAX_TOP_SHARE = 0.5;

const CSS = `
compilations-page{display:block}
.cp-toolbar{display:flex;align-items:center;gap:8px;padding:6px 20px 14px}
.cp-title{font-size:22px;font-weight:700;margin:0;line-height:1.3;flex:1;min-width:0}
.cp-sub{opacity:.6;font-size:12px;white-space:nowrap}
.cp-toolbar input{width:180px;background:color-mix(in srgb,currentColor 9%,transparent);color:inherit;border:0;outline:0;
  border-radius:6px;padding:5px 9px;font:inherit;font-size:13px}
.cp-toolbar input:focus{box-shadow:0 0 0 2px color-mix(in srgb,var(--keyColor,#fa2d48) 60%,transparent)}
.cp-btn{background:color-mix(in srgb,currentColor 9%,transparent);color:inherit;border:0;border-radius:6px;padding:5px 10px;
  font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.cp-btn:hover{background:color-mix(in srgb,currentColor 17%,transparent)}
.cp-btn:disabled{opacity:.5;cursor:default}
.cp-msg{padding:40px 20px;opacity:.6;text-align:center;font-size:13px;line-height:1.6}
`;

// ---------- helpers ----------
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const app = () => window.CiderApp;
const PS = () => window.__PLUGINSYS__;
const cacheGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const cacheSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const sortKey = (name) => (name || '').toLocaleLowerCase().replace(/^(the|a|an)\s+/, '');
const notify = (subtitle, type = 'info') => { try { PS().Notifications.notify({ title: 'Compilations', subtitle, type }); } catch {} };

// Settings live in Cider's own config under plugins.<identifier>.
function settings() {
  try {
    const cfg = app().config.getRef();
    if (!cfg.plugins) cfg.plugins = {};
    if (!cfg.plugins[ID]) cfg.plugins[ID] = {};
    return cfg.plugins[ID];
  } catch { return (settings.fallback ??= {}); }
}
const getSetting = (k) => settings()[k] ?? DEFAULTS[k];
let saveTimer = null;
const setSetting = (k, v) => {
  settings()[k] = v;
  clearTimeout(saveTimer); // Cider only writes its config file when asked to
  saveTimer = setTimeout(() => { try { app().config.saveConfig(); } catch {} }, 500);
};

// Covers of uploaded music are served from signed links whose query string changes on every request.
const artKey = (art) => art?.url?.split('?')[0];

async function api(path, params) {
  const res = await app().v3(path, params);
  return res?.data ?? {};
}

// ---------- library scan ----------
const state = {
  scan: cacheGet(CACHE_KEY, null), // { ts, albums: { [albumId]: { artists, tracks, topShare } } }
  items: new Map(), // albumId -> library-albums resource
  scanning: null, // promise while a scan runs
  progress: '',
  filter: '',
  pages: new Set(), // mounted page elements
};

// Walk every library song once and count, per album, how many different track artists it has.
async function scanLibrary() {
  const LIMIT = 100;
  const byAlbum = new Map();
  let done = 0, total = 0;
  const take = (songs) => {
    for (const s of songs) {
      const album = s.relationships?.albums?.data?.[0];
      const id = album?.id;
      if (!id) continue;
      let a = byAlbum.get(id);
      if (!a) byAlbum.set(id, (a = { counts: new Map(), tracks: 0, arts: new Map(), albumArt: artKey(album.attributes?.artwork) }));
      const art = s.attributes?.artwork;
      if (art?.url) { const k = artKey(art), e = a.arts.get(k) ?? { n: 0, art }; e.n++; a.arts.set(k, e); }
      const artist = (s.attributes?.artistName || '').trim().toLocaleLowerCase();
      a.counts.set(artist, (a.counts.get(artist) || 0) + 1);
      a.tracks++;
    }
    done += songs.length;
    state.progress = total ? `Scanning library… ${Math.min(done, total)} of ${total} songs` : 'Scanning library…';
    refreshPages();
  };
  const page = (offset) => api('/v1/me/library/songs', { limit: LIMIT, offset, include: 'albums' });
  const first = await page(0);
  total = first?.meta?.total ?? 0;
  take(first?.data ?? []);
  if (total > LIMIT) { // total known: fetch the remaining pages a few at a time
    const offsets = [];
    for (let o = LIMIT; o < total; o += LIMIT) offsets.push(o);
    let next = 0;
    const worker = async () => { while (next < offsets.length) take((await page(offsets[next++]))?.data ?? []); };
    await Promise.all(Array.from({ length: 6 }, worker));
  } else if (!total) { // total unknown: follow the pages one by one
    for (let o = LIMIT, d = first; d?.next && (d.data ?? []).length; o += LIMIT) take((d = await page(o))?.data ?? []);
  }
  if (!byAlbum.size) throw new Error('no songs returned');
  const albums = {};
  for (const [id, a] of byAlbum) {
    if (a.counts.size < 2) continue; // single-artist albums can never qualify; keep the cache small
    const entry = { artists: a.counts.size, tracks: a.tracks, topShare: Math.max(...a.counts.values()) / a.tracks };
    // Apple sometimes gives these albums a cover that belongs to something else. The tracks know better:
    // if the album's cover isn't on any of its tracks, use the tracks' most common cover, or none at all.
    if (a.albumArt && !a.arts.has(a.albumArt)) {
      const top = [...a.arts.values()].sort((x, y) => y.n - x.n)[0];
      entry.art = top ? { url: top.art.url, width: top.art.width, height: top.art.height } : null;
    }
    albums[id] = entry;
  }
  return { ts: Date.now(), albums };
}

function startScan() {
  if (state.scanning) return state.scanning;
  state.progress = 'Scanning library…';
  state.scanning = scanLibrary()
    .then((scan) => { state.scan = scan; cacheSet(CACHE_KEY, scan); })
    .catch((err) => { console.error('[compilations] scan failed', err); notify('Library scan failed: ' + (err?.message ?? err), 'warning'); })
    .finally(() => { state.scanning = null; state.progress = ''; return loadItems(); })
    .then(refreshPages);
  refreshPages();
  return state.scanning;
}

const isAuto = (a) => a.artists >= MIN_ARTISTS && a.topShare <= MAX_TOP_SHARE;
function compilationIds() {
  const include = new Set(getSetting('include')), exclude = new Set(getSetting('exclude'));
  const ids = new Set(include);
  for (const [id, a] of Object.entries(state.scan?.albums ?? {})) if (isAuto(a)) ids.add(id);
  for (const id of exclude) ids.delete(id);
  return [...ids];
}

async function loadItems() {
  const missing = compilationIds().filter((id) => !state.items.has(id));
  for (let i = 0; i < missing.length; i += 25) {
    try {
      const d = await api('/v1/me/library/albums', { ids: missing.slice(i, i + 25).join(',') });
      for (const a of d?.data ?? []) state.items.set(a.id, a);
    } catch (err) { console.warn('[compilations] loading albums failed', err); }
  }
}

function visibleItems() {
  const f = state.filter.trim().toLocaleLowerCase();
  const sort = getSetting('sort'), dir = getSetting('sortDir') === 'desc' ? -1 : 1;
  const byTitle = (a, b) => sortKey(a.attributes?.name).localeCompare(sortKey(b.attributes?.name), undefined, { numeric: true }); // Volume 2 before Volume 10
  const field = sort === 'year' ? 'releaseDate' : 'dateAdded';
  return compilationIds()
    .map((id) => state.items.get(id)).filter(Boolean)
    .filter((a) => !f || (a.attributes?.name || '').toLocaleLowerCase().includes(f))
    .sort((a, b) => {
      if (sort === 'title') return dir * byTitle(a, b);
      const va = a.attributes?.[field] || '', vb = b.attributes?.[field] || '';
      if (!va !== !vb) return va ? -1 : 1; // albums without that date always go last
      return dir * va.localeCompare(vb) || byTitle(a, b);
    })
    // Apple files a compilation under its first track's artist; show what it really is.
    .map((a) => {
      const attributes = { ...a.attributes, artistName: 'Various Artists' };
      const art = state.scan?.albums?.[a.id]?.art;
      if (art) attributes.artwork = art; else if (art === null) delete attributes.artwork;
      return { ...a, attributes };
    });
}

// ---------- page ----------
const SORTS = { title: 'Title', year: 'Year', added: 'Date added' };

class CompilationsPage extends HTMLElement {
  connectedCallback() {
    if (this.built) { state.pages.add(this); this.refresh(); return; }
    this.built = true;
    const wrap = el('div', 'page-margin-padding');
    const bar = el('div', 'cp-toolbar');
    // Cider takes the tab title from the first h3 inside a .library-toolbar
    const titleBox = el('div', 'library-toolbar'); titleBox.style.cssText = 'flex:1;min-width:0;background:none;padding:0';
    titleBox.appendChild(el('h3', 'cp-title', 'Compilations'));
    this.sub = el('div', 'cp-sub');
    this.filter = el('input'); this.filter.type = 'search'; this.filter.placeholder = 'Filter'; this.filter.value = state.filter;
    this.filter.addEventListener('input', () => { state.filter = this.filter.value; refreshPages(this); this.renderGrid(); });
    this.filter.addEventListener('keydown', (e) => e.stopPropagation());
    this.sortBtn = el('button', 'cp-btn');
    this.sortBtn.addEventListener('click', () => {
      const keys = Object.keys(SORTS);
      setSetting('sort', keys[(keys.indexOf(getSetting('sort')) + 1) % keys.length]); refreshPages();
    });
    this.dirBtn = el('button', 'cp-btn');
    this.dirBtn.addEventListener('click', () => { setSetting('sortDir', getSetting('sortDir') === 'asc' ? 'desc' : 'asc'); refreshPages(); });
    this.scanBtn = el('button', 'cp-btn', 'Rescan');
    this.scanBtn.title = 'Scan the library again for compilations';
    this.scanBtn.addEventListener('click', () => startScan());
    bar.append(titleBox, this.sub, this.filter, this.sortBtn, this.dirBtn, this.scanBtn);
    this.msg = el('div', 'cp-msg');
    const rich = el('div', 'rich-container');
    this.host = el('div');
    rich.appendChild(this.host);
    wrap.append(bar, this.msg, rich);
    this.appendChild(wrap);
    state.pages.add(this);
    this.refresh();
    if (!state.scan || Date.now() - state.scan.ts > CACHE_MAX_AGE) startScan();
    else loadItems().then(() => this.refresh());
  }

  disconnectedCallback() {
    state.pages.delete(this);
  }

  refresh() {
    const sort = getSetting('sort'), desc = getSetting('sortDir') === 'desc';
    this.sortBtn.textContent = 'Sort: ' + SORTS[sort];
    this.dirBtn.textContent = desc ? '↓' : '↑';
    this.dirBtn.title = sort === 'title' ? (desc ? 'Z to A' : 'A to Z') : (desc ? 'Newest first' : 'Oldest first');
    this.scanBtn.disabled = !!state.scanning;
    if (this.filter.value !== state.filter) this.filter.value = state.filter;
    this.renderGrid();
  }

  renderGrid() {
    const items = visibleItems();
    const total = compilationIds().length;
    this.sub.textContent = state.scanning ? state.progress : `${total} compilation${total === 1 ? '' : 's'}`;
    let msg = '';
    if (!items.length) {
      if (state.scanning) msg = state.progress + '\nThe first scan reads every song in your library and can take a minute.';
      else if (!state.scan) msg = 'The library could not be scanned. Try Rescan.';
      else if (state.filter.trim() && total) msg = 'No compilation matches the filter.';
      else if (total && !state.items.size) msg = 'Loading…';
      else msg = 'No compilations found.\nAn album counts as a compilation when its tracks are by at least three different artists.\nYou can add one by hand: right-click an album → Plugins → Compilations.';
    }
    this.msg.textContent = msg; this.msg.style.whiteSpace = 'pre-line'; this.msg.style.display = msg ? '' : 'none';
    const key = items.map((a) => a.id + (a.attributes.artwork?.url ?? '')).join(',');
    if (key === this.gridKey) return; // nothing changed: leave Cider's grid alone
    this.gridKey = key;
    this.mount?.unmount?.();
    this.mount = null;
    if (items.length) this.mount = PS().App.RenderComponent({ component: 'RichAlbumGrid', props: { items }, element: this.host });
  }
}

function refreshPages(except) {
  for (const p of state.pages) if (p !== except) { try { p.refresh(); } catch (err) { console.error('[compilations] refresh failed', err); } }
}

// ---------- sidebar entry ----------
function currentPath() {
  try { return (app().PodRouter().currentPath || '').split('?')[0]; } catch { return ''; }
}

function syncSidebar() {
  const ref = document.querySelector(`.sidebar_nav-btn[data-nav-path="${ALBUMS_PATH}"]`);
  if (!ref) return;
  const parent = ref.parentElement;
  let btn = parent.querySelector('[data-compilations-btn]');
  // Rebuild our entry from Cider's Albums entry whenever that one changes shape (compact sidebar, updates).
  const shape = ref.className + '|' + ref.querySelectorAll('*').length;
  if (!btn || btn.dataset.shape !== shape) {
    btn?.remove();
    btn = ref.cloneNode(true);
    btn.dataset.compilationsBtn = '';
    btn.dataset.shape = shape;
    btn.dataset.navPath = PAGE_PATH;
    const text = btn.querySelector('.nav-text');
    if (text) text.textContent = 'Compilations';
    btn.title = 'Compilations';
    btn.querySelector('use')?.setAttribute('href', '#ni-media-library');
    btn.querySelector('[data-icon-name]')?.setAttribute('data-icon-name', 'media-library');
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      app().pluginRouter.push(PAGE_PATH, e.ctrlKey || e.metaKey || e.shiftKey ? { openInNewTab: true } : undefined);
    });
    ref.after(btn);
  } else if (btn.previousElementSibling !== ref) ref.after(btn);
  btn.querySelector('.nav-button-content')?.classList.toggle('active', currentPath() === PAGE_PATH);
}

// Cider names a tab after the page's heading, but gives up and shows the raw path when the page is restored
// at startup before this plugin has loaded. Name our tabs ourselves in that case.
function syncTabTitles() {
  for (const tab of app().PodRouter().activeTabs ?? []) {
    if ((tab.path || '').split('?')[0] === PAGE_PATH && tab.title !== 'Compilations') tab.title = 'Compilations';
  }
}

// ---------- manual overrides ----------
async function toggleAlbum(item) {
  let id = item?.id;
  const type = item?.type || '';
  if (type === 'albums') { // catalog album: find its library copy
    try { id = (await api(`/v1/catalog/$STOREFRONT/albums/${item.id}/library`))?.data?.[0]?.id; } catch { id = null; }
  } else if (type !== 'library-albums') id = null;
  if (!id) { notify('Right-click an album in your library to add or remove it.', 'warning'); return; }
  const include = new Set(getSetting('include')), exclude = new Set(getSetting('exclude'));
  const shown = compilationIds().includes(id);
  include.delete(id); exclude.delete(id);
  const auto = state.scan?.albums?.[id] && isAuto(state.scan.albums[id]);
  if (shown) { if (auto) exclude.add(id); } else if (!auto) include.add(id);
  setSetting('include', [...include]); setSetting('exclude', [...exclude]);
  const name = item.attributes?.name ?? 'Album';
  notify(shown ? `"${name}" removed from Compilations` : `"${name}" added to Compilations`);
  await loadItems();
  refreshPages();
}

function setup() {
  try { localStorage.removeItem('compilations:scan'); } catch {} // cache format of an earlier version
  const style = el('style'); style.textContent = CSS; document.head.appendChild(style);
  if (!customElements.get(ELEMENT)) customElements.define(ELEMENT, CompilationsPage);
  PS()?.Components?.MediaItemContextMenu?.addMenuItem?.({ label: 'Compilations: add or remove this album', onClick: toggleAlbum });
  PS()?.Components?.MainMenu?.addMenuItem?.({ label: 'Compilations', onClick: () => app().pluginRouter.push(PAGE_PATH) });
  setInterval(() => {
    try { syncSidebar(); syncTabTitles(); } catch (err) { console.error('[compilations] sync failed', err); }
  }, 400);
  window.__compilations = { state, startScan, compilationIds, visibleItems };
  console.log('[compilations] ready');
}

export default {
  ce_prefix: 'compilations',
  identifier: ID,
  name: 'Compilations',
  description: 'Adds a Compilations page to the library sidebar: every album made up of tracks by many different artists, shown like the Albums page.',
  version: '1.0.0',
  author: 'Fabian Hartmann',
  repo: 'https://github.com/yesnocancel/cider-compilations',
  pluginKitVersion: '4',
  entry: { 'plugin.js': { type: 'main' } },
  setup() {
    try { setup(); } catch (err) { console.error('[compilations] setup failed', err); }
  },
};
