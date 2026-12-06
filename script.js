/**
 * BOOKMARK HUB — script.js
 * Local-first with background Google Sheets sync.
 *  - On load: bookmarks render instantly from the browser cache (localStorage).
 *  - Then a silent background sync pulls the latest data from Google Sheets
 *    and updates the page only if something changed.
 *  - On edit: the change is saved to the browser immediately, then pushed to
 *    Google Sheets in the background. Unsynced changes are retried next visit.
 */

'use strict';

/* ════════════════════════════════════════════════════════════
   STATE
════════════════════════════════════════════════════════════ */
const state = {
  bookmarks: [],
  categories: ['Work', 'Personal', 'Tools', 'Learning', 'Shopping'],
  view: 'all',
  search: '',
  sort: 'newest',
  layout: 'grid',
  pendingDeleteId: null,
  rev: 0, // bumped on every local change so background sync never overwrites newer edits
  theme: localStorage.getItem('bh-theme') || 'light',
};

/* ════════════════════════════════════════════════════════════
   GOOGLE SHEETS CONFIGURATION
════════════════════════════════════════════════════════════ */
const DEFAULT_SHEET_URL = 'https://script.google.com/macros/s/AKfycbxgdiqGmEE3lBY7Scl9pf3HLkIAY0SDZ1GfxB6GcMwIn8yjARs-N-aRcBfnDnM54FOzqg/exec';
const DEFAULT_SHEET_KEY = '0a0a58da-05fa-4c20-95a5-f5e27c72e82e';

const cfg = {
  get sheetUrl() { return localStorage.getItem('bh-sheet-url') || DEFAULT_SHEET_URL; },
  get sheetKey() { return localStorage.getItem('bh-sheet-key') || DEFAULT_SHEET_KEY; },

  save({ sheetUrl, sheetKey }) {
    localStorage.setItem('bh-sheet-url', sheetUrl);
    if (sheetKey && !sheetKey.includes('•')) {
      localStorage.setItem('bh-sheet-key', sheetKey);
    }
  },

  isConfigured() {
    return !!(this.sheetUrl && this.sheetKey);
  },
};

/* ════════════════════════════════════════════════════════════
   GOOGLE SHEETS API (via Apps Script Web App)
════════════════════════════════════════════════════════════ */
const sheetsApi = {
  /* READ bookmarks + categories from the Sheet */
  async load() {
    if (!cfg.isConfigured()) {
      console.warn('Google Sheets not configured');
      return null;
    }

    const url = `${cfg.sheetUrl}?key=${encodeURIComponent(cfg.sheetKey)}&t=${Date.now()}`;
    console.log('Loading from Google Sheets…');

    const res = await fetch(url, { method: 'GET', cache: 'no-store' });

    if (!res.ok) {
      throw new Error(`Google Sheets error ${res.status}`);
    }

    const data = await res.json();
    if (data.error) {
      throw new Error(data.error);
    }

    return data;
  },

  /* WRITE bookmarks + categories to the Sheet (full overwrite) */
  async save() {
    if (!cfg.isConfigured()) {
      throw new Error('Google Sheets not configured');
    }

    const payload = {
      key: cfg.sheetKey,
      categories: state.categories,
      bookmarks: state.bookmarks,
    };

    // Content-Type text/plain avoids a CORS preflight (Apps Script has no
    // doOptions handler); the body itself is still valid JSON, parsed
    // server-side.
    const res = await fetch(cfg.sheetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`Google Sheets write error ${res.status}`);
    }

    const data = await res.json();
    if (data.error) {
      throw new Error(data.error);
    }

    console.log('Save successful:', data);
    return true;
  },

  async testConnection() {
    const data = await sheetsApi.load();
    if (!data) throw new Error('No response from the Web App URL.');
    return `Connected — ${data.bookmarks.length} bookmark(s), ${data.categories.length} categorie(s) found.`;
  },
};

/* ════════════════════════════════════════════════════════════
   LOCAL STORAGE (fallback only)
════════════════════════════════════════════════════════════ */
const local = {
  save() {
    try {
      localStorage.setItem('bh-data', JSON.stringify({
        bookmarks: state.bookmarks,
        categories: state.categories,
      }));
    } catch (e) { console.warn('Could not write local cache:', e); }
  },
  load() {
    try {
      const raw = localStorage.getItem('bh-data');
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  // true when local changes have not yet been uploaded to Google Sheets
  get dirty() { return localStorage.getItem('bh-dirty') === '1'; },
  set dirty(v) {
    try { v ? localStorage.setItem('bh-dirty', '1') : localStorage.removeItem('bh-dirty'); } catch {}
  },
};

/* Small status indicator in the top bar (never blocks the UI) */
function setSyncStatus(status, text) {
  const el = document.getElementById('sync-badge');
  if (!el) return;
  el.dataset.status = status; // syncing | synced | error | ''
  el.title = text || '';
}

/* ════════════════════════════════════════════════════════════
   HELPERS
════════════════════════════════════════════════════════════ */
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const today = () => new Date().toISOString().slice(0, 10);
const faviconUrl = (url) => {
  try {
    const domain = new URL(url).hostname;
    return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
  } catch { return ''; }
};
const pillClass = (cat) => {
  const map = {
    Work:'pill-Work', Personal:'pill-Personal', Tools:'pill-Tools',
    Learning:'pill-Learning', Shopping:'pill-Shopping', Design:'pill-Design',
    Development:'pill-Development', Reading:'pill-Reading', Travel:'pill-Travel',
  };
  return map[cat] || 'pill-default';
};

const getFiltered = () => {
  let list = [...state.bookmarks];
  if (state.view === 'favorites')     list = list.filter(b => b.starred);
  else if (state.view === 'recent')   list = list.filter(b => new Date(b.created) >= new Date(Date.now() - 7*86400000));
  else if (state.view === 'uncategorized') list = list.filter(b => !b.category);
  else if (state.view !== 'all')      list = list.filter(b => b.category === state.view);

  if (state.search) {
    const q = state.search.toLowerCase();
    list = list.filter(b =>
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      (b.notes||'').toLowerCase().includes(q)
    );
  }
  list.sort((a,b) => {
    if (state.sort === 'newest')   return new Date(b.created) - new Date(a.created);
    if (state.sort === 'oldest')   return new Date(a.created) - new Date(b.created);
    if (state.sort === 'title-az') return a.title.localeCompare(b.title);
    if (state.sort === 'title-za') return b.title.localeCompare(a.title);
    return 0;
  });
  return list;
};

function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/* ════════════════════════════════════════════════════════════
   PERSIST — always tries Google Sheets first
════════════════════════════════════════════════════════════ */
function persistData(successMsg = 'Saved.') {
  state.rev++;
  local.save();      // instant: browser storage
  local.dirty = true; // remember there is something to upload
  if (!cfg.isConfigured()) {
    toast(successMsg + ' (saved in this browser only)', 'info');
    return;
  }
  toast('✓ ' + successMsg, 'success');
  pushToSheets(); // background, not awaited
}

/* Push local data to Google Sheets in the background.
   Only one upload runs at a time; if more edits arrive meanwhile,
   one extra upload runs afterwards with the latest data. */
let pushing = false, pushAgain = false;
async function pushToSheets() {
  if (!cfg.isConfigured()) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  setSyncStatus('syncing', 'Syncing…');
  try {
    do {
      pushAgain = false;
      const revAtSend = state.rev;
      await sheetsApi.save();
      if (state.rev === revAtSend) local.dirty = false;
    } while (pushAgain);
    setSyncStatus('synced', 'Synced with Google Sheets');
  } catch (err) {
    console.error('Google Sheets sync failed:', err);
    setSyncStatus('error', 'Sync failed — will retry');
    toast('Saved in this browser. Google Sheets sync failed: ' + err.message, 'error');
  } finally {
    pushing = false;
  }
}

/* ════════════════════════════════════════════════════════════
   RENDERING
════════════════════════════════════════════════════════════ */
function renderSidebarCategories() {
  const nav = document.getElementById('categories-nav');
  nav.innerHTML = '';
  state.categories.forEach(cat => {
    const count = state.bookmarks.filter(b => b.category === cat).length;
    const row = document.createElement('li');
    row.className = 'cat-nav-row';
    row.innerHTML = `
      <button class="nav-item${state.view===cat?' active':''}" data-view="${escHtml(cat)}">
        <i data-lucide="folder"></i><span>${escHtml(cat)}</span>
        <span class="nav-badge">${count}</span>
      </button>
      <button class="cat-more-btn" data-cat="${escHtml(cat)}" aria-label="Options">
        <i data-lucide="more-horizontal"></i>
      </button>`;
    nav.appendChild(row);
  });

  document.getElementById('badge-all').textContent = state.bookmarks.length;
  document.getElementById('badge-fav').textContent = state.bookmarks.filter(b=>b.starred).length;
  lucide.createIcons();

  nav.querySelectorAll('.nav-item').forEach(btn =>
    btn.addEventListener('click', () => setView(btn.dataset.view))
  );
  nav.querySelectorAll('.cat-more-btn').forEach(btn =>
    btn.addEventListener('click', e => { e.stopPropagation(); openCategoryModal(btn.dataset.cat); })
  );
}

function renderBookmarks() {
  const container = document.getElementById('bookmarks-container');
  const empty     = document.getElementById('empty-state');
  const loading   = document.getElementById('loading-state');
  loading.classList.add('hidden');

  const list = getFiltered();
  document.getElementById('view-subtitle').textContent = `${list.length} bookmark${list.length!==1?'s':''}`;

  if (list.length === 0) {
    container.innerHTML = '';
    empty.classList.remove('hidden');
    document.getElementById('empty-msg').textContent = state.search
      ? `No results for "${state.search}"`
      : 'Add your first bookmark to get started.';
    return;
  }
  empty.classList.add('hidden');

  container.innerHTML = list.map(bm => `
    <article class="bookmark-card" data-id="${bm.id}">
      <div class="card-top">
        <div class="card-favicon">
          <img src="${faviconUrl(bm.url)}" alt="" width="20" height="20"
            onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"/>
          <span class="favicon-fallback" style="display:none">${(bm.title[0]||'?').toUpperCase()}</span>
        </div>
        <div class="card-meta">
          <div class="card-title" onclick="window.open('${escHtml(bm.url)}','_blank','noopener')"
            title="${escHtml(bm.title)}">${escHtml(bm.title)}</div>
          <div class="card-url">${escHtml(bm.url)}</div>
        </div>
        <button class="card-star${bm.starred?' starred':''}" data-id="${bm.id}" aria-label="Favorite">
          <i data-lucide="star"></i>
        </button>
        <button type="button" class="card-action-btn card-qr" data-url="${escHtml(bm.url)}" data-title="${escHtml(bm.title)}" title="Show QR code" aria-label="Show QR code" style="flex-shrink:0;padding:0;margin-left:-4px">
          <i data-lucide="qr-code"></i>
        </button>
      </div>
      ${bm.notes?`<p class="card-notes">${escHtml(bm.notes)}</p>`:''}
      <div class="card-footer">
        <span class="card-pill ${pillClass(bm.category)}">${escHtml(bm.category||'Uncategorized')}</span>
        <div class="card-actions">
          <button class="card-action-btn copy-btn" data-url="${escHtml(bm.url)}" title="Copy URL">
            <i data-lucide="copy"></i>
          </button>
          <button class="card-action-btn edit-btn" data-id="${bm.id}" title="Edit">
            <i data-lucide="pencil"></i>
          </button>
          <button class="card-action-btn delete-btn" data-id="${bm.id}" title="Delete">
            <i data-lucide="trash-2"></i>
          </button>
        </div>
      </div>
    </article>`).join('');

  lucide.createIcons();

  container.querySelectorAll('.card-qr').forEach(b => b.addEventListener('click', () => showBookmarkQR(b)));
  container.querySelectorAll('.card-star').forEach(b => b.addEventListener('click', ()=>toggleStar(b.dataset.id)));
  container.querySelectorAll('.edit-btn').forEach(b => b.addEventListener('click', ()=>openEditModal(b.dataset.id)));
  container.querySelectorAll('.delete-btn').forEach(b => b.addEventListener('click', ()=>openDeleteModal(b.dataset.id)));
  container.querySelectorAll('.copy-btn').forEach(b => b.addEventListener('click', ()=>{
    navigator.clipboard.writeText(b.dataset.url);
    toast('URL copied!','success');
  }));
}

function render() {
  renderSidebarCategories();
  renderBookmarks();
  updateCategoryActions();
}

function updateCategoryActions() {
  const isCategory = !['all','favorites','recent','uncategorized'].includes(state.view);
  document.getElementById('cat-actions').classList.toggle('hidden', !isCategory);
}

function setView(view) {
  state.view = view;
  const titles = { all:'All Bookmarks', favorites:'Favorites', recent:'Recently Added', uncategorized:'Uncategorized' };
  document.getElementById('view-title').textContent = titles[view] || view;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view===view));
  render();
}

/* ════════════════════════════════════════════════════════════
   CRUD
════════════════════════════════════════════════════════════ */
// Normalize web URLs without treating ordinary bookmark titles as domains.
function normalizeBookmarkURL(value) {
  const raw = value.trim();
  if (!raw || /\s/.test(raw)) return null;
  let candidate = raw;
  if (!/^https?:\/\//i.test(raw)) {
    const host = raw.split(/[/?#]/)[0];
    const looksLikeHost = /^(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)|(?:\d{1,3}\.){3}\d{1,3}|localhost|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host);
    if (!looksLikeHost) return null;
    candidate = 'https://' + raw;
  }
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch { return null; }
}

function suggestBookmarkTitle(url) {
  return new URL(url).hostname.replace(/^www\./i, '');
}

async function saveBookmark() {
  const id    = document.getElementById('edit-id').value;
  const titleInput = document.getElementById('bm-title');
  const urlInput = document.getElementById('bm-url');
  let title = titleInput.value.trim();
  let url = normalizeBookmarkURL(urlInput.value);
  const cat   = document.getElementById('bm-category').value;
  const notes = document.getElementById('bm-notes').value.trim();

  // Recover a link pasted into Title and a label typed into URL.
  const titleURL = normalizeBookmarkURL(title);
  const rawURL = urlInput.value.trim();
  if (!url && titleURL && !/^(?:[a-z][a-z0-9+.-]*:\/\/|https?:)/i.test(rawURL)) {
    title = rawURL;
    url = titleURL;
  }
  if (!url) {
    toast(rawURL ? 'Enter a valid website URL, e.g. example.com.' : 'Website URL is required.','error');
    urlInput.focus();
    return;
  }
  if (!title) title = suggestBookmarkTitle(url);
  titleInput.value = title;
  urlInput.value = url;

  if (id) {
    const idx = state.bookmarks.findIndex(b=>b.id===id);
    if (idx>-1) state.bookmarks[idx] = {...state.bookmarks[idx], title, url, category:cat, notes};
  } else {
    state.bookmarks.unshift({ id:uid(), title, url, category:cat, notes, created:today(), starred:false });
  }

  closeAllModals();
  render();
  persistData(id ? 'Bookmark updated.' : 'Bookmark added.');
}

async function toggleStar(id) {
  const bm = state.bookmarks.find(b=>b.id===id);
  if (!bm) return;
  bm.starred = !bm.starred;
  render();
  persistData(bm.starred?'Added to favorites.':'Removed from favorites.');
}

async function deleteBookmark() {
  state.bookmarks = state.bookmarks.filter(b=>b.id!==state.pendingDeleteId);
  closeAllModals();
  render();
  persistData('Bookmark deleted.');
}

async function saveCategory() {
  const name    = document.getElementById('cat-name').value.trim();
  const oldName = document.getElementById('cat-old-name').value;
  if (!name) { toast('Category name is required.','error'); return; }
  if (oldName) {
    const idx = state.categories.indexOf(oldName);
    if (idx>-1) state.categories[idx] = name;
    state.bookmarks.forEach(b=>{ if(b.category===oldName) b.category=name; });
    if (state.view===oldName) state.view=name;
  } else {
    if (state.categories.includes(name)) { toast('Category already exists.','error'); return; }
    state.categories.push(name);
  }
  closeAllModals();
  render();
  persistData(oldName?'Category renamed.':'Category created.');
}

async function deleteCategory(name) {
  if (!confirm(`Delete category "${name}"? Bookmarks will become Uncategorized.`)) return;
  state.categories = state.categories.filter(c=>c!==name);
  state.bookmarks.forEach(b=>{ if(b.category===name) b.category=''; });
  if (state.view===name) setView('all');
  render();
  persistData('Category deleted.');
}

/* ════════════════════════════════════════════════════════════
   MODALS
════════════════════════════════════════════════════════════ */
function openModal(id) {
  document.getElementById('modal-overlay').classList.remove('hidden');
  document.getElementById(id).classList.remove('hidden');
}
function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
  const anyOpen = document.querySelectorAll('.modal:not(.hidden)').length>0;
  if (!anyOpen) document.getElementById('modal-overlay').classList.add('hidden');
}
function closeAllModals() {
  document.querySelectorAll('.modal').forEach(m=>m.classList.add('hidden'));
  document.getElementById('modal-overlay').classList.add('hidden');
}

function openAddModal() {
  document.getElementById('edit-id').value='';
  document.getElementById('bm-title').value='';
  document.getElementById('bm-title').placeholder='e.g. GitHub (optional)';
  document.getElementById('bm-url').value='';
  document.getElementById('bm-notes').value='';
  document.getElementById('modal-title').textContent='Add Bookmark';
  populateCategorySelect();
  openModal('bookmark-modal');
  setTimeout(()=>document.getElementById('bm-url').focus(),50);
}
function openEditModal(id) {
  const bm = state.bookmarks.find(b=>b.id===id);
  if (!bm) return;
  document.getElementById('edit-id').value=bm.id;
  document.getElementById('bm-title').value=bm.title;
  document.getElementById('bm-title').placeholder='e.g. GitHub (optional)';
  document.getElementById('bm-url').value=bm.url;
  document.getElementById('bm-notes').value=bm.notes||'';
  document.getElementById('modal-title').textContent='Edit Bookmark';
  populateCategorySelect(bm.category);
  openModal('bookmark-modal');
}
function openDeleteModal(id) {
  const bm = state.bookmarks.find(b=>b.id===id);
  if (!bm) return;
  state.pendingDeleteId=id;
  document.getElementById('delete-bm-title').textContent=bm.title;
  openModal('delete-modal');
}
function openCategoryModal(oldName='') {
  document.getElementById('cat-name').value=oldName;
  document.getElementById('cat-old-name').value=oldName;
  document.getElementById('cat-modal-title').textContent=oldName?'Rename Category':'New Category';
  openModal('category-modal');
  setTimeout(()=>document.getElementById('cat-name').focus(),50);
}
function populateCategorySelect(selected='') {
  const sel = document.getElementById('bm-category');
  sel.innerHTML = '<option value="">— No category —</option>' +
    state.categories.map(c=>`<option value="${escHtml(c)}"${c===selected?' selected':''}>${escHtml(c)}</option>`).join('');
}

/* ════════════════════════════════════════════════════════════
   SETTINGS
════════════════════════════════════════════════════════════ */
function openSettingsModal() {
  document.getElementById('sheet-url').value = cfg.sheetUrl;
  document.getElementById('sheet-key').value = cfg.sheetKey ? '••••••••••••••••' : '';
  document.getElementById('connection-status').textContent='';
  document.getElementById('connection-status').className='connection-status';
  openModal('settings-modal');
}

function saveSettings() {
  const sheetUrl = document.getElementById('sheet-url').value.trim();
  const rawKey   = document.getElementById('sheet-key').value.trim();
  const sheetKey = rawKey.includes('•') ? cfg.sheetKey : rawKey;

  if (!sheetUrl || !sheetKey) {
    toast('Please fill in both the Web App URL and the secret key.','error');
    return;
  }

  cfg.save({ sheetUrl, sheetKey });
  closeAllModals();
  toast('Settings saved. Syncing in the background…','success');
  backgroundSync();
}

async function testConnection() {
  const statusEl = document.getElementById('connection-status');
  const sheetUrl = document.getElementById('sheet-url').value.trim();
  const rawKey   = document.getElementById('sheet-key').value.trim();
  const sheetKey = rawKey.includes('•') ? cfg.sheetKey : rawKey;
  if (!sheetUrl || !sheetKey) { statusEl.textContent='Enter the Web App URL and key first.'; statusEl.className='connection-status err'; return; }

  const prevUrl = cfg.sheetUrl;
  const prevKey = cfg.sheetKey;
  localStorage.setItem('bh-sheet-url', sheetUrl);
  localStorage.setItem('bh-sheet-key', sheetKey);
  statusEl.textContent='Testing…'; statusEl.className='connection-status';

  try {
    const msg = await sheetsApi.testConnection();
    statusEl.textContent=`✓ ${msg}`;
    statusEl.className='connection-status ok';
  } catch(err) {
    statusEl.textContent='✗ '+err.message;
    statusEl.className='connection-status err';
    localStorage.setItem('bh-sheet-url', prevUrl);
    localStorage.setItem('bh-sheet-key', prevKey);
  }
}

/* ════════════════════════════════════════════════════════════
   IMPORT / EXPORT
════════════════════════════════════════════════════════════ */
function exportJSON() {
  const blob = new Blob([JSON.stringify({categories:state.categories,bookmarks:state.bookmarks},null,2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bookmarks-${today()}.json`;
  a.click();
  toast('Exported!','success');
}
function importJSON(file) {
  const reader = new FileReader();
  reader.onload = async(e) => {
    try {
      const data = JSON.parse(e.target.result);
      if (!data.bookmarks||!Array.isArray(data.bookmarks)) throw new Error('Invalid format');
      const existingIds = new Set(state.bookmarks.map(b=>b.id));
      const newBms = data.bookmarks.filter(b=>!existingIds.has(b.id));
      state.bookmarks.push(...newBms);
      if (Array.isArray(data.categories)) data.categories.forEach(c=>{ if(!state.categories.includes(c)) state.categories.push(c); });
      closeAllModals();
      render();
      persistData(`Imported ${newBms.length} bookmark(s).`);
    } catch { toast('Failed to import: invalid JSON.','error'); }
  };
  reader.readAsText(file);
}

/* ════════════════════════════════════════════════════════════
   THEME
════════════════════════════════════════════════════════════ */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme',theme);
  const icon = document.querySelector('#theme-toggle i');
  if (icon) { icon.setAttribute('data-lucide', theme==='dark'?'sun':'moon'); lucide.createIcons(); }
  localStorage.setItem('bh-theme',theme);
}
function toggleTheme() { state.theme = state.theme==='dark'?'light':'dark'; applyTheme(state.theme); }

/* ════════════════════════════════════════════════════════════
   TOAST
════════════════════════════════════════════════════════════ */
function toast(msg, type='info') {
  const icons = {success:'check-circle',error:'x-circle',info:'info'};
  const el = document.createElement('div');
  el.className=`toast ${type}`;
  el.style.setProperty('--toast-delay','4s');
  el.innerHTML=`<i data-lucide="${icons[type]}"></i><span>${escHtml(msg)}</span>`;
  document.getElementById('toast-container').appendChild(el);
  lucide.createIcons();
  setTimeout(()=>el.remove(), 4500);
}

/* ════════════════════════════════════════════════════════════
   BACKGROUND SYNC (runs after the page is already showing cached data)
════════════════════════════════════════════════════════════ */
async function backgroundSync({ firstLoad = false } = {}) {
  if (!cfg.isConfigured()) { setSyncStatus('', ''); return; }

  // Local changes not yet uploaded are newer than the Sheet: upload first.
  if (local.dirty) { await pushToSheets(); return; }

  setSyncStatus('syncing', 'Syncing…');
  const revAtStart = state.rev;

  try {
    const data = await sheetsApi.load();
    const remoteBms  = (data && data.bookmarks)  || [];
    const remoteCats = (data && data.categories) || [];

    // User edited while we were fetching — their edit is already being
    // uploaded, so don't overwrite it with older remote data.
    if (state.rev !== revAtStart) { setSyncStatus('syncing', 'Syncing…'); return; }

    if (remoteBms.length === 0 && remoteCats.length === 0) {
      // Sheet is empty — upload whatever we have locally
      if (state.bookmarks.length > 0) await sheetsApi.save();
      setSyncStatus('synced', 'Synced with Google Sheets');
      return;
    }

    const changed =
      JSON.stringify(remoteBms)  !== JSON.stringify(state.bookmarks) ||
      JSON.stringify(remoteCats) !== JSON.stringify(state.categories);

    if (changed) {
      state.bookmarks  = remoteBms;
      state.categories = remoteCats.length ? remoteCats : state.categories;
      local.save();
      // If the open folder no longer exists, fall back to "all"
      if (!['all','favorites','recent','uncategorized'].includes(state.view) &&
          !state.categories.includes(state.view)) state.view = 'all';
      render();
    }
    setSyncStatus('synced', 'Synced with Google Sheets');
  } catch (err) {
    console.error('Background sync failed:', err);
    setSyncStatus('error', navigator.onLine ? 'Sync failed' : 'Offline');
    // Only bother the user if there was nothing cached to show
    if (firstLoad && state.bookmarks.length === 0) {
      toast('Could not load from Google Sheets: ' + err.message, 'error');
    }
  } finally {
    document.getElementById('loading-state').classList.add('hidden');
  }
}

/* ════════════════════════════════════════════════════════════
   INIT — show cached data instantly, then sync quietly
════════════════════════════════════════════════════════════ */
function init() {
  applyTheme(state.theme);

  // 1) Instant: load from browser storage
  const cached = local.load();
  const hasCache = !!(cached && ((cached.bookmarks && cached.bookmarks.length) || (cached.categories && cached.categories.length)));
  if (cached) {
    state.bookmarks  = cached.bookmarks  || [];
    state.categories = cached.categories || state.categories;
  }

  if (hasCache || !cfg.isConfigured()) {
    render();
  } else {
    // very first visit on this browser: nothing to show yet, so show the spinner
    document.getElementById('loading-state').classList.remove('hidden');
  }

  if (!cfg.isConfigured()) {
    toast('Configure Google Sheets Settings (⚙) to sync across devices.', 'info');
    return;
  }

  // 2) Background: sync with Google Sheets without blocking the page
  backgroundSync({ firstLoad: true });
}

// Re-sync quietly when the tab becomes visible again or the connection returns
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cfg.isConfigured()) backgroundSync();
});
window.addEventListener('online', () => { if (cfg.isConfigured()) backgroundSync(); });

/* ════════════════════════════════════════════════════════════
   EVENT WIRING
════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  // Sidebar fixed nav
  document.querySelectorAll('.nav-item[data-view]').forEach(btn =>
    btn.addEventListener('click', ()=>setView(btn.dataset.view))
  );

  // Mobile sidebar
  const sidebar = document.getElementById('sidebar');
  document.getElementById('sidebar-toggle').addEventListener('click', ()=>sidebar.classList.toggle('open'));
  document.getElementById('modal-overlay').addEventListener('click', ()=>{
    sidebar.classList.remove('open');
    closeAllModals();
  });

  // Add bookmark
  document.getElementById('open-add-modal').addEventListener('click', openAddModal);
  document.getElementById('empty-add-btn').addEventListener('click', openAddModal);

  // Bookmark modal
  document.getElementById('close-modal').addEventListener('click', ()=>closeModal('bookmark-modal'));
  document.getElementById('cancel-modal').addEventListener('click', ()=>closeModal('bookmark-modal'));
  document.getElementById('save-bookmark').addEventListener('click', saveBookmark);

  // Delete modal
  document.getElementById('close-delete-modal').addEventListener('click', ()=>closeModal('delete-modal'));
  document.getElementById('cancel-delete').addEventListener('click', ()=>closeModal('delete-modal'));
  document.getElementById('confirm-delete').addEventListener('click', deleteBookmark);

  // Category modal
  document.getElementById('add-category-btn').addEventListener('click', ()=>openCategoryModal());
  document.getElementById('close-cat-modal').addEventListener('click', ()=>closeModal('category-modal'));
  document.getElementById('cancel-cat').addEventListener('click', ()=>closeModal('category-modal'));
  document.getElementById('save-cat').addEventListener('click', saveCategory);

  // Category header actions
  document.getElementById('rename-cat-btn').addEventListener('click', ()=>openCategoryModal(state.view));
  document.getElementById('delete-cat-btn').addEventListener('click', ()=>deleteCategory(state.view));
  document.getElementById('open-all-in-cat').addEventListener('click', ()=>{
    const bms = state.bookmarks.filter(b=>b.category===state.view);
    if (bms.length===0) { toast('No bookmarks in this category.','info'); return; }
    bms.forEach(b=>window.open(b.url,'_blank','noopener'));
  });

  // Settings modal
  const openSettings = ()=>openSettingsModal();
  document.getElementById('open-settings').addEventListener('click', openSettings);
  document.getElementById('open-settings-sidebar').addEventListener('click', openSettings);
  document.getElementById('close-settings-modal').addEventListener('click', ()=>closeModal('settings-modal'));
  document.getElementById('cancel-settings').addEventListener('click', ()=>closeModal('settings-modal'));
  document.getElementById('save-settings').addEventListener('click', saveSettings);
  document.getElementById('test-connection').addEventListener('click', testConnection);

  // Key visibility
  document.getElementById('toggle-token-vis').addEventListener('click', ()=>{
    const inp = document.getElementById('sheet-key');
    const icon = document.querySelector('#toggle-token-vis i');
    inp.type = inp.type==='password'?'text':'password';
    icon.setAttribute('data-lucide', inp.type==='password'?'eye':'eye-off');
    lucide.createIcons();
  });

  // Import/Export
  document.getElementById('open-ie-modal').addEventListener('click', ()=>openModal('import-export-modal'));
  document.getElementById('close-ie-modal').addEventListener('click', ()=>closeModal('import-export-modal'));
  document.getElementById('cancel-ie').addEventListener('click', ()=>closeModal('import-export-modal'));
  document.getElementById('export-json').addEventListener('click', exportJSON);
  const importInput = document.getElementById('import-file-input');
  importInput.addEventListener('change', e=>{
    const file=e.target.files[0]; if(!file) return;
    document.getElementById('import-filename').textContent=file.name;
    importJSON(file); importInput.value='';
  });

  // Theme
  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);

  // Search
  let searchTimer;
  document.getElementById('global-search').addEventListener('input', e=>{
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{ state.search=e.target.value.trim(); renderBookmarks(); },150);
  });

  // Sort
  document.getElementById('sort-select').addEventListener('change', e=>{ state.sort=e.target.value; renderBookmarks(); });

  // Layout toggle
  document.querySelectorAll('.layout-btn').forEach(btn=>btn.addEventListener('click', ()=>{
    state.layout=btn.dataset.layout;
    document.querySelectorAll('.layout-btn').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('bookmarks-container').classList.toggle('list-layout', state.layout==='list');
  }));

  // Keyboard shortcuts
  document.addEventListener('keydown', e=>{
    if ((e.ctrlKey||e.metaKey)&&e.key==='k') { e.preventDefault(); document.getElementById('global-search').focus(); }
    if (e.key==='Escape') { closeAllModals(); sidebar.classList.remove('open'); }
  });

  // Show the suggested title without overwriting a manually entered title.
  document.getElementById('bm-url').addEventListener('input', e=>{
    const normalized = normalizeBookmarkURL(e.target.value);
    document.getElementById('bm-title').placeholder = normalized ? suggestBookmarkTitle(normalized) : 'e.g. GitHub (optional)';
  });

  // Enter key in modals
  ['bm-title','bm-url','bm-category'].forEach(id=>
    document.getElementById(id).addEventListener('keydown', e=>{ if(e.key==='Enter') saveBookmark(); })
  );
  document.getElementById('cat-name').addEventListener('keydown', e=>{ if(e.key==='Enter') saveCategory(); });

  // Start app
  init();
});


/* Generate QR codes locally in the browser, without sending bookmark URLs to a QR API. */
let bookmarkQRLibrary;
function loadBookmarkQRLibrary() {
  if (window.QRCode) return Promise.resolve();
  if (!bookmarkQRLibrary) {
    bookmarkQRLibrary = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
      script.onload = () => window.QRCode ? resolve() : reject(new Error('QR library unavailable'));
      script.onerror = () => { script.remove(); reject(new Error('QR library unavailable')); };
      document.head.appendChild(script);
    }).catch(error => { bookmarkQRLibrary = null; throw error; });
  }
  return bookmarkQRLibrary;
}

async function showBookmarkQR(button) {
  const url = button.dataset.url;
  if (!url) return;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Bookmark QR code');
  dialog.style.cssText = 'position:fixed;inset:0;margin:auto;width: min(360px, calc(100% - 32px));max-height:90vh;overflow:auto;padding:24px;border:1px solid var(--border);border-radius:16px;background:var(--bg-surface, #fff);color:var(--text-primary, #222);box-shadow:0 0 0 100vmax rgba(0,0,0,.48);text-align:center;box-sizing:border-box';
  const heading = document.createElement('h3');
  heading.textContent = button.dataset.title || 'Bookmark QR code';
  heading.style.cssText = 'margin:0 0 8px;overflow-wrap:anywhere';
  const hint = document.createElement('p');
  hint.textContent = 'Scan with your phone camera';
  hint.style.cssText = 'margin:0 0 16px;font-size:14px;color:var(--text-muted)';
  const code = document.createElement('div');
  code.style.cssText = 'background:#fff;color:#222;padding:16px;border-radius:8px;width:max-content;max-width:100%;margin:0 auto;box-sizing:border-box';
  code.textContent = 'Generating QR code…';
  const label = document.createElement('p');
  label.textContent = url;
  label.style.cssText = 'font-size:12px;overflow-wrap:anywhere;margin:16px 0';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn btn-primary';
  close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { dialog.remove(); if(button.isConnected) button.focus(); });
  dialog.addEventListener('click', e => {
    if(e.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if(e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dialog.close();
  });
  dialog.append(heading, hint, code, label, close);
  document.body.appendChild(dialog);
  dialog.showModal();
  try {
    await loadBookmarkQRLibrary();
    if (!dialog.isConnected) return;
    code.textContent = '';
    const size = Math.max(120, Math.min(240, dialog.clientWidth - 80));
    new window.QRCode(code, {text:url,width:size,height:size,colorDark:'#000000',colorLight:'#ffffff',correctLevel:window.QRCode.CorrectLevel.M});
    const image = code.querySelector('img');
    if(image) image.alt = 'QR code for ' + (button.dataset.title || 'bookmark');
  } catch(error) {
    code.textContent = 'Unable to generate QR code. Check your connection or try a shorter URL.';
    code.style.width = '100%';
  }
}
