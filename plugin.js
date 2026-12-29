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
const DEFAULTS = { view: 'grid', sort: 'title', sortDir: 'asc', include: [], exclude: [] };

// An album counts as a compilation when it has at least this many different track artists
// and no single artist has more than this share of its tracks.
const MIN_ARTISTS = 3;
const MAX_TOP_SHARE = 0.5;

const CSS = `
compilations-page{display:block}
.cp-toolbar{display:flex;align-items:center;padding:6.4px 9.6px;
  background:linear-gradient(to top,color-mix(in srgb,var(--keyColor,#fa2d48) 10%,transparent),color-mix(in srgb,var(--keyColor,#fa2d48) 3%,transparent));
  border-bottom:.8px solid color-mix(in srgb,var(--keyColor,#fa2d48) 37%,transparent)}
.cp-titlebox{flex:1;min-width:0;display:flex;align-items:baseline;gap:10px;background:none!important;border:0!important;padding:0!important}
.cp-title{font-size:17px;font-weight:700;line-height:22px;margin:0;padding-left:8px;white-space:nowrap}
.cp-sub{opacity:.55;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-actions{display:flex;align-items:center;margin-right:8px}
.cp-actions .chrome-button{width:38px;height:30px;font-size:20px}
.cp-actions .cp-search{margin-right:8px;width:220px}
.cp-actions .nav-glyph ._svg-icon{width:20px;height:20px}
.cp-spin{animation:cp-spin 1s linear infinite}
@keyframes cp-spin{to{transform:rotate(360deg)}}
.cp-msg{padding:40px 20px;opacity:.6;text-align:center;font-size:13px;line-height:1.6;white-space:pre-line}
.cp-list{padding:8px 20px}
.cp-row{display:grid;grid-template-columns:80px minmax(0,1fr) minmax(0,1fr) auto auto;gap:8px 16px;align-items:center;padding:8px 0;
  border-radius:4px;border-bottom:1px solid color-mix(in srgb,currentColor 8%,transparent)}
.cp-row:hover{background:color-mix(in srgb,currentColor 5%,transparent)}
.cp-row img,.cp-row .cp-noart{width:64px;height:64px;margin-left:8px;border-radius:6px;object-fit:cover;display:block;cursor:pointer;
  background:color-mix(in srgb,currentColor 12%,transparent)}
.cp-row .cp-name{font-size:14px;font-weight:500;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-row .cp-name:hover{text-decoration:underline}
.cp-row .cp-cap{font-size:12px;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-row .cp-num{font-size:12px;opacity:.7;min-width:70px;text-align:right;padding-right:12px;font-variant-numeric:tabular-nums}
.cp-track-artist{opacity:.7;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.artist-text ~ .cp-track-artist{display:none}
.rich-album-grid-details .cp-track-artist{font-size:11px;line-height:14px}
.rich-album-grid-details .ri-list-item:has(.cp-track-artist) .title-with-badges{line-height:17px}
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
const artUrl = (a, size) => a?.url ? a.url.replace('{w}', size).replace('{h}', size).replace('{f}', 'jpg').replace('{c}', 'bb') : null;
// Render a Vue vnode built from Cider's own components into one of our elements.
const h = (...a) => PS().App.vue.h(...a);
const comp = (name) => PS().App.Components[name];
function renderInto(elm, vnode) {
  if (vnode) vnode.appContext = app().app._context;
  PS().App.vue.render(vnode, elm);
}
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

// The cover most of the given tracks have, or null when none has one.
function commonCover(tracks) {
  const arts = new Map();
  for (const t of tracks ?? []) {
    const art = t.attributes?.artwork;
    if (art?.url) { const k = artKey(art), e = arts.get(k) ?? { n: 0, art }; e.n++; arts.set(k, e); }
  }
  return [...arts.values()].sort((x, y) => y.n - x.n)[0]?.art ?? null;
}

async function api(path, params) {
  const res = await app().v3(path, params);
  return res?.data ?? {};
}

// ---------- library scan ----------
const state = {
  scan: cacheGet(CACHE_KEY, null), // { ts, albums: { [albumId]: { artists, tracks, topShare } } }
  items: new Map(), // albumId -> library-albums resource
  covers: new Map(), // albumId -> cover from the album's own tracks, where the scan saw none (kept for this session only: such links expire)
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
  // The song list the scan reads can lack the covers of uploaded tracks; the album's own track list has them.
  for (const id of compilationIds()) {
    if (state.scan?.albums?.[id]?.art !== null || state.covers.has(id)) continue;
    try { state.covers.set(id, commonCover(await loadTracks(id))); } catch (err) { console.warn('[compilations] loading track covers failed', id, err); }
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
      let art = state.scan?.albums?.[a.id]?.art;
      if (art === null) art = state.covers.get(a.id) ?? null;
      if (art) attributes.artwork = art; else if (art === null) delete attributes.artwork;
      return { ...a, attributes };
    });
}

// ---------- album page cover ----------
// Cider's album page loads the album itself, wrong cover included, and takes its header, background colours and
// tab icon from that answer. Correct the cover in the answer, so all of them agree with our page.
const ALBUM_REQUEST = /^https:\/\/[^/]+\.apple\.com\/v1\/me\/library\/albums\/([^/?#]+)(?:[?#]|$)/;

async function withRightCover(id, res) {
  if (!res.ok) return res;
  try {
    let art = state.scan?.albums?.[id]?.art; // undefined: the album's own cover is fine
    if (art === undefined || !compilationIds().includes(id)) return res;
    const body = await res.clone().json();
    const album = body?.data?.find((a) => a.id === id);
    if (!album?.attributes) return res;
    art ??= commonCover(album.relationships?.tracks?.data); // the scan saw no track covers, but this answer may have them
    if (art) album.attributes.artwork = { ...art }; else delete album.attributes.artwork;
    const headers = new Headers(res.headers);
    headers.delete('content-encoding'); headers.delete('content-length'); // they describe the original body
    return new Response(JSON.stringify(body), { status: res.status, statusText: res.statusText, headers });
  } catch (err) {
    console.warn('[compilations] correcting the album cover failed', id, err);
    return res;
  }
}

function patchFetch() {
  const original = window.fetch;
  window.fetch = function (input, init) {
    const result = original.apply(this, arguments);
    const method = init?.method ?? input?.method ?? 'GET';
    const id = method.toUpperCase() === 'GET' && String(input?.url ?? input).match(ALBUM_REQUEST)?.[1];
    return id ? result.then((res) => withRightCover(id, res)) : result;
  };
}

// ---------- page ----------
const SORTS = [['title', 'Name', 'textAa'], ['added', 'Date Added', 'history'], ['year', 'Release Date', 'clockStack']];

class CompilationsPage extends HTMLElement {
  connectedCallback() {
    state.pages.add(this);
    if (this.built) { this.refresh(); return; }
    this.built = true;
    this.searchOpen = !!state.filter;
    // same skeleton as Cider's Albums page: toolbar, then the grid in a .rich-container
    const wrap = el('div', 'albums-page');
    const bar = el('div', 'cp-toolbar');
    // Cider takes the tab title from the first h3 inside a .library-toolbar
    const titleBox = el('div', 'library-toolbar cp-titlebox');
    titleBox.appendChild(el('h3', 'cp-title', 'Compilations'));
    this.sub = el('div', 'cp-sub');
    titleBox.appendChild(this.sub);
    this.actions = el('div');
    bar.append(titleBox, this.actions);
    this.msg = el('div', 'cp-msg');
    const rich = el('div', 'rich-container');
    this.gridHost = el('div');
    rich.appendChild(this.gridHost);
    this.list = el('div', 'cp-list');
    this.list.addEventListener('click', (e) => this.onListClick(e));
    this.list.addEventListener('contextmenu', (e) => this.onListMenu(e));
    wrap.append(bar, this.msg, rich, this.list);
    this.appendChild(wrap);
    this.refresh();
    if (!state.scan || Date.now() - state.scan.ts > CACHE_MAX_AGE) startScan();
    else loadItems().then(() => this.refresh());
  }

  disconnectedCallback() {
    state.pages.delete(this);
  }

  // The toolbar buttons are Cider's own ChromeButton, icons and search field, as on the Albums page.
  buildToolbar() {
    const Btn = comp('ChromeButton'), QIcon = comp('QIcon'), NIcon = comp('NIcon'), SVGIcon = comp('SVGIcon'), CInput = comp('CInput');
    const view = getSetting('view');
    const kids = [];
    if (this.searchOpen) {
      kids.push(h('div', { class: 'cp-search', onKeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') this.toggleSearch(); } },
        h(CInput, {
          type: 'search', placeholder: 'Search', autofocus: true, modelValue: state.filter,
          'onUpdate:modelValue': (v) => { state.filter = v ?? ''; refreshPages(); },
        })));
    }
    kids.push(
      h(Btn, { title: 'View', class: 'sort-by-btn', onClick: (e) => this.viewMenu(e) },
        { default: () => h(QIcon, { name: view === 'list' ? 'ion-ios-list' : 'ion-md-grid' }) }),
      h(Btn, { title: 'Sort', class: 'sort-by-btn', onClick: (e) => this.sortMenu(e) },
        { default: () => h('div', { class: 'nav-glyph' }, h(SVGIcon, { icon: '/cider-assets/cider-icons/sort-order.svg', size: 20 })) }),
      h(Btn, { title: state.scanning ? state.progress : 'Rescan library', onClick: () => startScan() },
        { default: () => h(NIcon, { name: 'refresh', class: state.scanning ? 'cp-spin' : '' }) }),
      h(Btn, { title: 'Search', active: this.searchOpen, onClick: () => this.toggleSearch() },
        { default: () => h(QIcon, { name: 'ion-ios-search' }) }),
    );
    return h('div', { class: 'cp-actions' }, kids);
  }

  toggleSearch() {
    this.searchOpen = !this.searchOpen;
    if (!this.searchOpen && state.filter) { state.filter = ''; refreshPages(); } else this.refresh();
    if (this.searchOpen) setTimeout(() => this.querySelector('.cp-search input')?.focus(), 50);
  }

  viewMenu(e) {
    const CM = PS().ContextMenu, view = getSetting('view');
    const set = (v) => { setSetting('view', v); refreshPages(); };
    new CM.Menu([
      CM.toggleItem('Grid', view === 'grid', () => set('grid'), { icon: 'gridView' }),
      CM.toggleItem('List', view === 'list', () => set('list'), { icon: 'listView' }),
    ]).show(e);
  }

  sortMenu(e) {
    const CM = PS().ContextMenu, sort = getSetting('sort'), dir = getSetting('sortDir');
    const set = (k, v) => { setSetting(k, v); refreshPages(); };
    new CM.Menu([
      ...SORTS.map(([key, label, icon]) => CM.toggleItem(label, sort === key, () => set('sort', key), { icon })),
      CM.menuSeperator(),
      CM.toggleItem('Ascending', dir === 'asc', () => set('sortDir', 'asc'), { icon: 'arrowUp' }),
      CM.toggleItem('Descending', dir === 'desc', () => set('sortDir', 'desc'), { icon: 'arrowDown' }),
    ]).show(e);
  }

  refresh() {
    // One small wrapper component, so Cider's components inside it get the app's context; `tick` forces a re-render.
    this.Toolbar ??= { props: ['tick'], render: () => this.buildToolbar() };
    renderInto(this.actions, h(this.Toolbar, { tick: (this.tick = (this.tick ?? 0) + 1) }));
    this.renderItems();
  }

  renderItems() {
    const items = visibleItems();
    const total = compilationIds().length;
    const view = getSetting('view');
    this.sub.textContent = state.scanning ? state.progress : `${total} album${total === 1 ? '' : 's'}`;
    let msg = '';
    if (!items.length) {
      if (state.scanning) msg = state.progress + '\nThe first scan reads every song in your library and can take a minute.';
      else if (!state.scan) msg = 'The library could not be scanned. Use the refresh button to try again.';
      else if (state.filter.trim() && total) msg = 'No compilation matches the search.';
      else if (total && !state.items.size) msg = 'Loading…';
      else msg = 'No compilations found.\nAn album counts as a compilation when its tracks are by at least three different artists.\nYou can add one by hand: right-click an album → Plugins → Compilations.';
    }
    this.msg.textContent = msg; this.msg.style.display = msg ? '' : 'none';
    const key = view + '|' + items.map((a) => a.id + (a.attributes.artwork?.url ?? '')).join(',');
    if (key === this.itemsKey) return; // nothing changed: leave the rendered albums alone
    this.itemsKey = key;
    this.shown = items;
    this.mount?.unmount?.();
    this.mount = null;
    this.list.textContent = '';
    this.list.style.display = view === 'list' && items.length ? '' : 'none';
    if (!items.length) return;
    if (view === 'list') this.renderList(items);
    else this.mount = PS().App.RenderComponent({ component: 'RichAlbumGrid', props: { items }, element: this.gridHost });
  }

  renderList(items) {
    const frag = document.createDocumentFragment();
    for (const a of items) {
      const at = a.attributes ?? {};
      const row = el('div', 'cp-row'); row.dataset.id = a.id;
      const src = artUrl(at.artwork, 128);
      let img;
      if (src) { img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = src; } else img = el('div', 'cp-noart');
      img.dataset.open = '';
      const name = el('div', 'cp-name', at.name ?? ''); name.dataset.open = ''; name.title = at.name ?? '';
      const year = (at.releaseDate || '').slice(0, 4);
      const added = at.dateAdded ? new Date(at.dateAdded).toLocaleDateString() : '';
      row.append(img, name, el('div', 'cp-cap', at.artistName + (year ? ' · ' + year : '')),
        el('div', 'cp-cap', added), el('div', 'cp-num', at.trackCount ? `${at.trackCount} songs` : ''));
      frag.appendChild(row);
    }
    this.list.appendChild(frag);
  }

  onListClick(e) {
    const id = e.target.closest('[data-open]')?.closest('.cp-row')?.dataset.id;
    if (id) app().pluginRouter.push(`/am/container/library-album/${id}`, e.ctrlKey || e.metaKey ? { openInNewTab: true } : undefined);
  }

  // Cider's media-item menu isn't exposed to plugins, but its list row opens it on right-click:
  // mount one hidden row for the album and forward the event to it.
  async onListMenu(e) {
    const id = e.target.closest('.cp-row')?.dataset.id;
    const item = this.shown?.find((a) => a.id === id);
    if (!item) return;
    e.preventDefault(); e.stopPropagation();
    try {
      menuMount?.unmount?.(); menuHost?.remove();
      menuHost = el('div');
      menuHost.style.cssText = 'position:fixed;left:-10000px;top:0;width:600px;visibility:hidden;pointer-events:none';
      document.body.appendChild(menuHost);
      const provider = new (PS().MK.ListItemProviderLogic)();
      provider.fetchAttributes = false; provider.items = [item];
      menuMount = PS().App.RenderComponent({ component: 'ListItem', props: { item, provider, index: '0', exclude: [] }, element: menuHost });
      await new Promise((r) => setTimeout(r, 0));
      menuHost.firstElementChild?.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, view: window, button: 2, buttons: 2,
        clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      }));
    } catch (err) { console.error('[compilations] context menu failed', err); }
  }
}
let menuHost = null, menuMount = null;

function refreshPages(except) {
  for (const p of state.pages) if (p !== except) { try { p.refresh(); } catch (err) { console.error('[compilations] refresh failed', err); } }
}

// ---------- track artists ----------
// Cider's album page only names a track's artist when Apple flags the album as a compilation or links several
// artists to the track, and the panel that opens inside the album grid never does. Add the line ourselves.
const albumTracks = new Map(); // albumId -> its tracks once loaded, null while loading
const trackArtists = new Map(); // song id (library and catalog) -> artist, for the albums above
const observed = new WeakSet();

function tracksOf(id) {
  if (!albumTracks.has(id)) {
    albumTracks.set(id, null);
    loadTracks(id)
      .then((list) => {
        for (const t of list) for (const k of [t.id, t.attributes?.playParams?.catalogId]) if (k) trackArtists.set(k, t.attributes?.artistName);
        albumTracks.set(id, list);
        syncTrackArtists();
      })
      .catch((err) => {
        console.warn('[compilations] loading tracks failed', id, err);
        setTimeout(() => albumTracks.delete(id), 30000); // try again later
      });
  }
  return albumTracks.get(id);
}

async function loadTracks(id) {
  const list = [];
  for (;;) {
    const d = await api(`/v1/me/library/albums/${encodeURIComponent(id)}/tracks`, { limit: 100, offset: list.length });
    list.push(...(d?.data ?? []));
    if (!d?.next || !d.data?.length) return list;
  }
}

function setTrackArtist(section, artist) {
  if (!section) return;
  let line = section.querySelector(':scope > .cp-track-artist');
  if (!artist) { line?.remove(); return; }
  if (!line) section.appendChild((line = el('div', 'cp-track-artist')));
  if (line.textContent !== artist) { line.textContent = artist; line.title = artist; }
}

// Long albums reuse their rows while scrolling, so follow changes as they happen.
function observe(root, sync) {
  if (observed.has(root)) return;
  observed.add(root);
  new MutationObserver(sync).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-item-id'] });
}

function syncAlbumView(view) {
  for (const row of view.querySelectorAll('[sfc-name="AlbumTrack"]')) {
    setTrackArtist(row.querySelector('.title-section'), trackArtists.get(row.dataset.itemId));
  }
}

// Rows in the grid's panel carry no ids: find the album by its title, then make sure the track titles agree.
function syncGridPanel(panel, ids = new Set(compilationIds())) {
  const rows = [...panel.querySelectorAll('.rag-tracks .ri-list-item')];
  if (!rows.length) return;
  const title = panel.querySelector('.item-title .title-text')?.getAttribute('title');
  const names = rows.map((row) => row.querySelector('.title-text')?.textContent.trim());
  const match = [...ids]
    .filter((id) => state.items.get(id)?.attributes?.name === title)
    .map(tracksOf)
    .find((t) => t && names.every((n, i) => n === (t[i]?.attributes?.name ?? '').trim()));
  rows.forEach((row, i) => setTrackArtist(row.querySelector('.title-with-badges')?.parentElement, match?.[i]?.attributes?.artistName));
}

function syncTrackArtists() {
  const views = document.querySelectorAll('.album-view'), panels = document.querySelectorAll('.rich-album-grid-details');
  if (!views.length && !panels.length) return;
  const ids = new Set(compilationIds());
  // The page's own header can carry the catalog album's id, so take the library album from the route.
  const open = views.length && currentPath().match(/^\/am\/container\/library-album\/([^/]+)$/)?.[1];
  if (open && ids.has(open)) tracksOf(open);
  for (const v of views) { observe(v, () => syncAlbumView(v)); syncAlbumView(v); }
  for (const p of panels) { observe(p, () => syncGridPanel(p)); syncGridPanel(p, ids); }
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
  patchFetch();
  const style = el('style'); style.textContent = CSS; document.head.appendChild(style);
  if (!customElements.get(ELEMENT)) customElements.define(ELEMENT, CompilationsPage);
  PS()?.Components?.MediaItemContextMenu?.addMenuItem?.({ label: 'Compilations: add or remove this album', onClick: toggleAlbum });
  PS()?.Components?.MainMenu?.addMenuItem?.({ label: 'Compilations', onClick: () => app().pluginRouter.push(PAGE_PATH) });
  setInterval(() => {
    try { syncSidebar(); syncTabTitles(); syncTrackArtists(); } catch (err) { console.error('[compilations] sync failed', err); }
  }, 400);
  window.__compilations = { state, startScan, compilationIds, visibleItems };
  console.log('[compilations] ready');
}

export default {
  ce_prefix: 'compilations',
  identifier: ID,
  name: 'Compilations',
  description: 'Adds a Compilations page to the library sidebar: every album made up of tracks by many different artists, shown like the Albums page.',
  version: '1.1.4',
  author: 'Fabian Hartmann',
  repo: 'https://github.com/yesnocancel/cider-compilations',
  pluginKitVersion: '4',
  entry: { 'plugin.js': { type: 'main' } },
  setup() {
    try { setup(); } catch (err) { console.error('[compilations] setup failed', err); }
  },
};
