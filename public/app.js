(() => {
  'use strict';

  // ======================================================================
  // Constants & tiny helpers
  // ======================================================================

  const PAGE_SIZE = 80;
  const FILTER_PAGE_SIZE = 100;
  const GROUP_WINDOW_MS = 10 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  const els = {
    sidebar: $('sidebar'),
    sidebarBackdrop: $('sidebarBackdrop'),
    menuBtn: $('menuBtn'),
    themeToggle: $('themeToggle'),
    newChatBtn: $('newChatBtn'),
    chatList: $('chatList'),
    logoutBtn: $('logoutBtn'),
    emptyState: $('emptyState'),
    emptyTitle: $('emptyTitle'),
    emptyText: $('emptyText'),
    emptyUploadBtn: $('emptyUploadBtn'),
    chatView: $('chatView'),
    chatAvatar: $('chatAvatar'),
    chatTitle: $('chatTitle'),
    chatSub: $('chatSub'),
    renameBtn: $('renameBtn'),
    deleteBtn: $('deleteBtn'),
    searchInput: $('searchInput'),
    searchClear: $('searchClear'),
    senderFilter: $('senderFilter'),
    mediaToggle: $('mediaToggle'),
    dateJump: $('dateJump'),
    clearFilters: $('clearFilters'),
    filterBanner: $('filterBanner'),
    filterSummary: $('filterSummary'),
    chatScroll: $('chatScroll'),
    topLoader: $('topLoader'),
    bottomLoader: $('bottomLoader'),
    messageList: $('messageList'),
    scrollBottomBtn: $('scrollBottomBtn'),
    chatLoading: $('chatLoading'),

    uploadModal: $('uploadModal'),
    uploadClose: $('uploadClose'),
    uploadForm: $('uploadForm'),
    dropzone: $('dropzone'),
    zipInput: $('zipInput'),
    dropTitle: $('dropTitle'),
    dropHint: $('dropHint'),
    maxUploadLabel: $('maxUploadLabel'),
    uploadTitle: $('uploadTitle'),
    uploadProgress: $('uploadProgress'),
    progressBar: $('progressBar'),
    uploadStatus: $('uploadStatus'),
    uploadError: $('uploadError'),
    uploadCancel: $('uploadCancel'),
    uploadSubmit: $('uploadSubmit'),

    renameModal: $('renameModal'),
    renameClose: $('renameClose'),
    renameForm: $('renameForm'),
    renameInput: $('renameInput'),
    renameError: $('renameError'),
    renameCancel: $('renameCancel'),
    renameSubmit: $('renameSubmit'),

    deleteModal: $('deleteModal'),
    deleteClose: $('deleteClose'),
    deleteName: $('deleteName'),
    deleteError: $('deleteError'),
    deleteCancel: $('deleteCancel'),
    deleteConfirm: $('deleteConfirm'),

    lightbox: $('lightbox'),
    lightboxTitle: $('lightboxTitle'),
    lightboxCounter: $('lightboxCounter'),
    lightboxDownload: $('lightboxDownload'),
    lightboxClose: $('lightboxClose'),
    lightboxPrev: $('lightboxPrev'),
    lightboxNext: $('lightboxNext'),
    lightboxImg: $('lightboxImg'),
    lightboxCaption: $('lightboxCaption'),

    toast: $('toast'),
  };

  const state = {
    chats: [],
    selectedId: null,
    chat: null,
    chatLoadToken: 0,
    haystacks: [],
    windowStart: 0,
    windowEnd: 0,
    query: '',
    highlightTerms: [],
    filterTerms: [],
    filterTimer: null,
    senderFilter: '',
    mediaOnly: false,
    isFiltered: false,
    filteredIndices: [],
    filteredShown: 0,
    loadingOlder: false,
    stickToBottom: true,
    suppressAutoLoadUntil: 0,
    gifObserver: null,
    activeModal: null,
    modalOpener: null,
    toastTimer: null,
    lightbox: { items: [], index: 0 },
    upload: {
      file: null,
      xhr: null,
      busy: false,
      maxUploadMb: 2048,
      lastDerived: '',
    },
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeSearch(value) {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  const numberFormatter = new Intl.NumberFormat('ca-ES');
  function formatNumber(n) {
    return numberFormatter.format(Number(n) || 0);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n / 1024;
    let u = 0;
    while (value >= 1024 && u < units.length - 1) {
      value /= 1024;
      u += 1;
    }
    return `${new Intl.NumberFormat('ca-ES', { maximumFractionDigits: value >= 10 ? 1 : 2 }).format(value)} ${units[u]}`;
  }

  // Dates are stored as pseudo-UTC timestamps (wall clock in UTC fields).
  const dayFormatter = new Intl.DateTimeFormat('ca-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const SHORT_MONTHS = ['gen', 'febr', 'març', 'abr', 'maig', 'juny', 'jul', 'ag', 'set', 'oct', 'nov', 'des'];

  function formatDay(ts) {
    const text = dayFormatter.format(new Date(ts));
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function formatShortDate(ts) {
    const d = new Date(ts);
    return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }

  function formatListDate(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(-2)}`;
  }

  function isoDateFromTs(ts) {
    return new Date(ts).toISOString().slice(0, 10);
  }

  // ======================================================================
  // Safe WhatsApp-style text formatting
  // ======================================================================

  function highlightRaw(raw, terms) {
    const text = String(raw ?? '');
    const unique = [...new Set((terms || []).filter(Boolean))].sort((a, b) => b.length - a.length);
    if (unique.length === 0) return escapeHtml(text);
    let re;
    try {
      re = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'gi');
    } catch {
      return escapeHtml(text);
    }
    const parts = text.split(re);
    return parts
      .map((part, index) => (index % 2 === 1 ? `<mark class="hl">${escapeHtml(part)}</mark>` : escapeHtml(part)))
      .join('');
  }

  function trimLinkPunctuation(value) {
    let url = value;
    let trailing = '';
    while (/[.,;:!?]$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
      trailing = ')' + trailing;
      url = url.slice(0, -1);
    }
    return { url, trailing };
  }

  function formatText(raw, terms = []) {
    if (raw === null || raw === undefined) return '';
    let text = String(raw).replace(/\r\n?/g, '\n');
    const tokens = [];
    const hold = (html) => {
      tokens.push(html);
      return `\uE000${tokens.length - 1}\uE001`;
    };

    // Fenced code blocks first, then inline code, then links.
    text = text.replace(/```([\s\S]+?)```/g, (_, code) => {
      const cleaned = code.replace(/^\n+|\n+$/g, '');
      return hold(`<pre class="code-block"><code>${escapeHtml(cleaned)}</code></pre>`);
    });
    text = text.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${highlightRaw(code, terms)}</code>`));
    text = text.replace(/\bhttps?:\/\/[^\s<>\uE000\uE001]+/gi, (match) => {
      const { url, trailing } = trimLinkPunctuation(match);
      if (!/^https?:\/\//i.test(url)) return match;
      return hold(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${highlightRaw(url, terms)}</a>`) + trailing;
    });

    let html = text
      .split(/(\uE000\d+\uE001)/)
      .map((part) => {
        if (/^\uE000\d+\uE001$/.test(part)) return part;
        return highlightRaw(part, terms).replaceAll('\n', '<br>');
      })
      .join('');

    // WhatsApp inline markup: _italic_, ~strike~, *bold*.
    html = html.replace(/(^|[^\p{L}\p{N}])_(?=\S)([\s\S]+?)(?<=\S)_(?![\p{L}\p{N}])/gu, '$1<em>$2</em>');
    html = html.replace(/(^|[^\p{L}\p{N}])~(?=\S)([\s\S]+?)(?<=\S)~(?![\p{L}\p{N}])/gu, '$1<s>$2</s>');
    html = html.replace(/(^|[^\p{L}\p{N}])\*(?=\S)([\s\S]+?)(?<=\S)\*(?![\p{L}\p{N}])/gu, '$1<strong>$2</strong>');

    return html.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? '');
  }

  // ======================================================================
  // Inline SVG icons
  // ======================================================================

  const ICON_PATHS = {
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 15-4.5-4.5L7 20"/>',
    video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3Z"/>',
    audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    sticker: '<circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>',
    omitted: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    block: '<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  };

  function icon(name, size = 16) {
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
  }

  // ======================================================================
  // API helper
  // ======================================================================

  async function api(url, options = {}) {
    const opts = { ...options };
    const headers = new Headers(opts.headers || {});
    if (opts.body !== undefined && opts.body !== null && typeof opts.body !== 'string' && !(opts.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
      opts.body = JSON.stringify(opts.body);
    }
    const method = (opts.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') headers.set('X-Requested-With', 'xatvisor');
    opts.headers = headers;
    opts.credentials = 'same-origin';

    const response = await fetch(url, opts);
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* non-JSON error page */
    }
    if (response.status === 401) {
      window.location.replace('/login');
      const error = new Error('Cal iniciar sessió.');
      error.status = 401;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(data?.error || `Error inesperat (codi ${response.status}).`);
      error.status = response.status;
      error.code = data?.code;
      throw error;
    }
    return data;
  }

  // ======================================================================
  // Small UI helpers: theme, toast, sidebar, modals
  // ======================================================================

  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('xatvisor-theme', theme);
    } catch {
      /* ignore */
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f1613' : '#0f7a55');
  }

  function initTheme() {
    let theme = null;
    try {
      theme = localStorage.getItem('xatvisor-theme');
    } catch {
      /* ignore */
    }
    if (theme !== 'light' && theme !== 'dark') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    setTheme(theme);
  }

  function toggleTheme() {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  }

  function showToast(message, isError = false) {
    els.toast.textContent = message;
    els.toast.classList.toggle('toast-error', Boolean(isError));
    els.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3600);
  }

  function openSidebar() {
    els.sidebar.classList.add('open');
    els.sidebarBackdrop.classList.add('show');
  }

  function closeSidebar() {
    els.sidebar.classList.remove('open');
    els.sidebarBackdrop.classList.remove('show');
  }

  function openModal(el, focusEl = null) {
    state.activeModal = el;
    state.modalOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.classList.remove('hidden');
    if (focusEl) {
      requestAnimationFrame(() => {
        focusEl.focus();
        if (focusEl instanceof HTMLInputElement && focusEl.type === 'text') focusEl.select();
      });
    }
  }

  function closeModal(el) {
    el.classList.add('hidden');
    if (state.activeModal === el) {
      state.activeModal = null;
      const opener = state.modalOpener;
      state.modalOpener = null;
      if (opener && document.contains(opener)) {
        try {
          opener.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  function requestCloseModal(el) {
    if (!el || el.classList.contains('hidden')) return;
    if (el === els.uploadModal && state.upload.busy) return;
    closeModal(el);
  }

  // ======================================================================
  // Chat list & empty state
  // ======================================================================

  function avatarInitial(name) {
    const chars = Array.from(String(name ?? '').trim());
    return (chars[0] || '?').toUpperCase();
  }

  function senderColorIndex(name) {
    let hash = 0;
    for (const ch of Array.from(String(name ?? ''))) {
      hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    }
    return hash % 12;
  }

  function renderChatList() {
    if (state.chats.length === 0) {
      els.chatList.innerHTML = '<div class="chat-list-empty">Encara no hi ha cap xat desat.<br>Puja un ZIP per començar.</div>';
      return;
    }
    els.chatList.innerHTML = state.chats
      .map((chat) => {
        const selected = chat.id === state.selectedId;
        const stats = chat.stats || {};
        const title = chat.title || 'Xat';
        const preview = chat.lastPreview || 'Xat de WhatsApp';
        const date = chat.lastTs ? formatListDate(chat.lastTs) : '';
        const metaParts = [`${formatNumber(stats.messages || 0)} missatges`];
        if (stats.mediaFiles) metaParts.push(`${formatNumber(stats.mediaFiles)} fitxers`);
        return `
          <button type="button" class="chat-item${selected ? ' selected' : ''}" data-chat-id="${escapeHtml(chat.id)}" ${selected ? 'aria-current="true"' : ''}>
            <span class="chat-avatar" aria-hidden="true">${escapeHtml(avatarInitial(title))}</span>
            <span class="chat-item-body">
              <span class="chat-item-top">
                <span class="chat-item-title">${escapeHtml(title)}</span>
                <span class="chat-item-date">${escapeHtml(date)}</span>
              </span>
              <span class="chat-item-preview">${escapeHtml(preview)}</span>
              <span class="chat-item-meta"><span>${escapeHtml(metaParts.join(' · '))}</span></span>
            </span>
          </button>`;
      })
      .join('');
  }

  function updateChatListSelection() {
    for (const item of els.chatList.querySelectorAll('.chat-item')) {
      const selected = item.dataset.chatId === state.selectedId;
      item.classList.toggle('selected', selected);
      if (selected) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    }
  }

  function showEmpty() {
    state.chat = null;
    state.selectedId = null;
    state.chatLoadToken += 1;
    els.chatLoading.classList.add('hidden');
    els.chatView.classList.add('hidden');
    els.emptyState.classList.remove('hidden');
    document.title = 'XatVisor · Arxiu de xats de WhatsApp';
    if (state.chats.length === 0) {
      els.emptyTitle.textContent = 'El teu arxiu de xats';
      els.emptyText.innerHTML = 'Puja un ZIP exportat de WhatsApp amb el fitxer <code>_chat.txt</code> i els mitjans per començar a explorar-lo.';
      els.emptyUploadBtn.lastChild.textContent = ' Puja el primer xat';
    } else {
      els.emptyTitle.textContent = 'Tria un xat';
      els.emptyText.textContent = 'Selecciona un xat de la llista o puja\'n un de nou amb un fitxer ZIP.';
      els.emptyUploadBtn.lastChild.textContent = ' Puja un altre xat';
    }
    updateChatListSelection();
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  async function loadChats() {
    const data = await api('/api/chats');
    state.chats = Array.isArray(data.chats) ? data.chats : [];
    renderChatList();
    return state.chats;
  }

  // ======================================================================
  // Message rendering
  // ======================================================================

  function mediaUrl(chatId, stored, download = false) {
    return `/api/chats/${encodeURIComponent(chatId)}/media/${encodeURIComponent(stored)}${download ? '?download=1' : ''}`;
  }

  function docClass(ext) {
    if (ext === '.pdf') return 'pdf';
    if (['.zip', '.rar', '.7z'].includes(ext)) return 'zip';
    if (['.doc', '.docx', '.odt', '.rtf', '.txt', '.md'].includes(ext)) return 'doc';
    if (['.xls', '.xlsx', '.ods', '.csv'].includes(ext)) return 'sheet';
    if (['.epub', '.azw3', '.mobi'].includes(ext)) return 'epub';
    return 'media';
  }

  function docBadge(name) {
    const idx = String(name).lastIndexOf('.');
    const ext = idx > 0 ? String(name).slice(idx + 1) : '';
    return (ext ? ext.slice(0, 4) : 'DOC').toUpperCase();
  }

  function placeholderHtml(iconName, title, sub) {
    return `<div class="media-placeholder">
      <div class="placeholder-icon">${icon(iconName, 18)}</div>
      <div class="doc-info">
        <div class="placeholder-title">${escapeHtml(title)}</div>
        <div class="placeholder-sub">${escapeHtml(sub)}</div>
      </div>
    </div>`;
  }

  function docCardHtml(meta, stored, info) {
    const url = mediaUrl(meta.id, stored);
    const dl = mediaUrl(meta.id, stored, true);
    const idx = String(info.name).lastIndexOf('.');
    const ext = idx > 0 ? String(info.name).slice(idx).toLowerCase() : '';
    const mime = String(info.mime || '').toLowerCase();
    const isPdf = mime === 'application/pdf';
    const cls = docClass(ext);
    return `<div class="media-doc">
      <div class="doc-icon ${cls}" aria-hidden="true">${escapeHtml(ext === '.pdf' ? 'PDF' : docBadge(info.name))}</div>
      <div class="doc-info">
        <a class="doc-name" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(info.name || stored)}</a>
        <span class="doc-size">${escapeHtml(formatBytes(info.size))}</span>
      </div>
      <div class="doc-actions">
        ${isPdf ? `<a class="media-icon-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Obre el document" aria-label="Obre ${escapeHtml(info.name || 'el document')}">${icon('external', 16)}</a>` : ''}
        <a class="media-icon-link" href="${escapeHtml(dl)}" download title="Descarrega" aria-label="Descarrega ${escapeHtml(info.name || 'el fitxer')}">${icon('download', 16)}</a>
      </div>
    </div>`;
  }

  function renderMediaItem(att, meta) {
    if (att.omitted) {
      return placeholderHtml('omitted', att.label || 'Multimèdia omès', 'Aquest contingut no s\'ha inclòs a l\'exportació.');
    }
    if (att.missing) {
      return placeholderHtml('block', 'Fitxer no inclòs al ZIP', att.name || 'Fitxer desconegut');
    }
    const info = meta.media && meta.media[att.stored];
    if (!info) return placeholderHtml('block', 'Fitxer no disponible', att.stored || '');
    const mime = String(info.mime || '').toLowerCase();
    const kind = info.kind || 'document';
    const url = mediaUrl(meta.id, att.stored);
    const dl = mediaUrl(meta.id, att.stored, true);
    const name = info.name || att.stored;

    if (kind === 'image' && mime.startsWith('image/') && !mime.includes('svg')) {
      return `<button type="button" class="media-image-btn" data-lightbox data-src="${escapeHtml(url)}" data-name="${escapeHtml(name)}" aria-label="Amplia la imatge ${escapeHtml(name)}">
        <img class="media-img" src="${escapeHtml(url)}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">
      </button>`;
    }
    if (kind === 'sticker' && mime.startsWith('image/') && !mime.includes('svg')) {
      return `<button type="button" class="media-image-btn" data-lightbox data-src="${escapeHtml(url)}" data-name="${escapeHtml(name)}" aria-label="Amplia l'adhesiu ${escapeHtml(name)}">
        <img class="media-img sticker-img" src="${escapeHtml(url)}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">
      </button>`;
    }
    if (kind === 'gif' && mime.startsWith('video/')) {
      return `<video class="media-video gif-video" src="${escapeHtml(url)}" muted loop playsinline preload="metadata" aria-label="${escapeHtml(name)}"></video>`;
    }
    if (kind === 'video' && mime.startsWith('video/')) {
      return `<video class="media-video" src="${escapeHtml(url)}" controls playsinline preload="metadata" aria-label="${escapeHtml(name)}"></video>`;
    }
    if (kind === 'audio' && mime.startsWith('audio/')) {
      return `<div class="media-audio-wrap">
        <audio class="media-audio" controls preload="metadata" src="${escapeHtml(url)}" aria-label="${escapeHtml(name)}"></audio>
        <a class="media-icon-link" href="${escapeHtml(dl)}" download title="Descarrega l'àudio" aria-label="Descarrega ${escapeHtml(name)}">${icon('download', 16)}</a>
      </div>`;
    }
    return docCardHtml(meta, att.stored, info);
  }

  function isStickerOnly(message, meta) {
    if (message.kind !== 'media' || (message.text && message.text.trim())) return false;
    if (!message.media || message.media.length !== 1) return false;
    const att = message.media[0];
    if (!att.stored) return false;
    const info = meta.media && meta.media[att.stored];
    return Boolean(info && info.kind === 'sticker' && String(info.mime || '').startsWith('image/'));
  }

  function canGroup(prev, current) {
    if (!prev || !current) return false;
    if (prev.kind === 'system' || current.kind === 'system') return false;
    if (prev.kind === 'deleted' || current.kind === 'deleted') return false;
    if (prev.sender !== current.sender) return false;
    if (prev.date !== current.date) return false;
    return current.ts - prev.ts >= 0 && current.ts - prev.ts <= GROUP_WINDOW_MS;
  }

  function renderDaySeparator(message) {
    return `<div class="day-sep" data-date="${escapeHtml(message.date)}"><span class="day-pill">${escapeHtml(formatDay(message.ts))}</span></div>`;
  }

  function renderMessage(message, index, grouped, terms) {
    const meta = state.chat;
    if (message.kind === 'system') {
      return `<div class="sys-row" data-msg="${index}">
        <div class="sys-pill"><span class="sys-text">${escapeHtml(message.text || '')}</span><span class="sys-time">${escapeHtml(message.time || '')}</span></div>
      </div>`;
    }
    const participant = (meta.participants && meta.participants[message.sender]) || { name: 'Desconegut' };
    const colorIdx = senderColorIndex(participant.name);
    const stickerOnly = isStickerOnly(message, meta);
    const rowClasses = ['msg-row', `sender-c${colorIdx}`, grouped ? 'grouped' : '', stickerOnly ? 'sticker-only' : '']
      .filter(Boolean)
      .join(' ');
    const avatar = grouped
      ? '<span class="avatar-spacer" aria-hidden="true"></span>'
      : `<span class="avatar" aria-hidden="true">${escapeHtml(avatarInitial(participant.name))}</span>`;

    let body;
    if (message.kind === 'deleted') {
      body = `<div class="deleted-text">${icon('block', 15)}<span>${escapeHtml(message.text || 'Aquest missatge s\'ha suprimit.')}</span></div>`;
    } else {
      const mediaHtml = (message.media || []).map((att) => renderMediaItem(att, meta)).join('');
      const textHtml = message.text ? formatText(message.text, terms) : '';
      if (mediaHtml) {
        body = `<div class="msg-media">${mediaHtml}</div>${textHtml ? `<div class="msg-text msg-caption">${textHtml}</div>` : ''}`;
      } else if (textHtml) {
        body = `<div class="msg-text">${textHtml}</div>`;
      } else {
        body = '<div class="deleted-text"><span>Missatge buit</span></div>';
      }
    }

    const nameHtml = grouped ? '' : `<div class="sender-name">${escapeHtml(participant.name)}</div>`;
    const foot = `<div class="bubble-foot">${message.edited ? '<span class="edited-tag">editat</span>' : ''}<span>${escapeHtml(message.time || '')}</span></div>`;
    return `<div class="${rowClasses}" data-msg="${index}">
      ${avatar}
      <div class="bubble${message.kind === 'deleted' ? ' deleted' : ''}">${nameHtml}${body}${foot}</div>
    </div>`;
  }

  function renderMessageRange(start, end, { indices = null } = {}) {
    const messages = state.chat ? state.chat.messages : [];
    const terms = state.isFiltered ? state.highlightTerms : [];
    const parts = [];
    let prevDate = null;
    let prevMsg = null;
    const count = indices ? indices.length : Math.max(0, end - start);

    for (let k = 0; k < count; k += 1) {
      const idx = indices ? indices[k] : start + k;
      const message = messages[idx];
      if (!message) continue;
      if (message.date !== prevDate) {
        parts.push(renderDaySeparator(message));
        prevDate = message.date;
        prevMsg = null;
      }
      const grouped = Boolean(prevMsg && !state.isFiltered && canGroup(prevMsg, message));
      parts.push(renderMessage(message, idx, grouped, terms));
      prevMsg = message;
    }
    return parts.join('');
  }

  function wireMedia() {
    for (const img of els.messageList.querySelectorAll('img.media-img')) {
      img.addEventListener(
        'error',
        () => {
          const btn = img.closest('.media-image-btn');
          const name = img.getAttribute('alt') || 'Imatge';
          const html = placeholderHtml('image', 'No s\'ha pogut carregar la imatge', name);
          if (btn) {
            const tpl = document.createElement('template');
            tpl.innerHTML = html;
            btn.replaceWith(tpl.content.firstElementChild);
          }
        },
        { once: true },
      );
    }
    setupGifObserver();
  }

  function setupGifObserver() {
    if (state.gifObserver) {
      state.gifObserver.disconnect();
      state.gifObserver = null;
    }
    const videos = [...els.messageList.querySelectorAll('video.gif-video')];
    if (videos.length === 0) return;
    if (!('IntersectionObserver' in window)) {
      for (const v of videos) v.play().catch(() => {});
      return;
    }
    state.gifObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const video = entry.target;
          if (entry.isIntersecting) {
            if (video.paused) video.play().catch(() => {});
          } else if (!video.paused) {
            video.pause();
          }
        }
      },
      { root: els.chatScroll, rootMargin: '140px 0px' },
    );
    for (const v of videos) state.gifObserver.observe(v);
  }

  // ======================================================================
  // View rendering: normal window vs filtered results
  // ======================================================================

  function updateFilterBanner() {
    if (!state.isFiltered || !state.chat) {
      els.filterBanner.classList.add('hidden');
      return;
    }
    const total = state.filteredIndices.length;
    const shown = Math.min(state.filteredShown, total);
    const bits = [];
    if (state.highlightTerms.length) bits.push(`Cerca: «${state.highlightTerms.join(' ')}»`);
    if (state.senderFilter !== '') {
      const participant = state.chat.participants && state.chat.participants[Number(state.senderFilter)];
      if (participant) bits.push(`Participant: ${participant.name}`);
    }
    if (state.mediaOnly) bits.push('Només multimèdia');
    const suffix = bits.length ? ` · ${bits.join(' · ')}` : '';
    els.filterSummary.textContent =
      total === 0
        ? `Cap coincidència${suffix}`
        : `S'estan mostrant ${formatNumber(shown)} de ${formatNumber(total)} coincidències${suffix}`;
    els.filterBanner.classList.remove('hidden');
  }

  function updateLoaders() {
    if (!state.chat) {
      els.topLoader.innerHTML = '';
      els.bottomLoader.innerHTML = '';
      return;
    }
    if (state.isFiltered) {
      const total = state.filteredIndices.length;
      const shown = Math.min(state.filteredShown, total);
      els.topLoader.innerHTML =
        total > 0 && shown < total
          ? `<button type="button" class="load-more-btn" data-action="older">Carrega'n més antics (queden ${formatNumber(total - shown)})</button>`
          : '';
      els.bottomLoader.innerHTML = '';
      return;
    }
    const total = state.chat.messages.length;
    els.topLoader.innerHTML =
      state.windowStart > 0
        ? `<button type="button" class="load-more-btn" data-action="older">Carrega ${formatNumber(Math.min(PAGE_SIZE, state.windowStart))} missatges anteriors</button>`
        : '';
    els.bottomLoader.innerHTML =
      state.windowEnd < total
        ? `<button type="button" class="load-more-btn" data-action="newer">Carrega ${formatNumber(Math.min(PAGE_SIZE, total - state.windowEnd))} missatges més nous</button>`
        : '';
  }

  function renderNormalView() {
    if (!state.chat) return;
    els.messageList.innerHTML = renderMessageRange(state.windowStart, state.windowEnd);
    updateLoaders();
    wireMedia();
  }

  function noResultsHtml() {
    return `<div class="no-results">
      <div class="no-results-icon">${icon('search', 22)}</div>
      <h3>Cap missatge coincideix</h3>
      <p>Prova una cerca més curta o neteja els filtres per tornar a veure tota la conversa.</p>
      <button type="button" class="btn btn-primary btn-small" data-action="clear-filters">Neteja els filtres</button>
    </div>`;
  }

  function renderFilteredView() {
    if (!state.chat) return;
    const total = state.filteredIndices.length;
    const shown = Math.min(state.filteredShown, total);
    if (total === 0) {
      els.messageList.innerHTML = noResultsHtml();
    } else {
      const slice = state.filteredIndices.slice(total - shown);
      els.messageList.innerHTML = renderMessageRange(0, 0, { indices: slice });
    }
    updateLoaders();
    updateFilterBanner();
    wireMedia();
  }

  function updateScrollButton() {
    if (!state.chat || state.isFiltered) {
      els.scrollBottomBtn.classList.add('hidden');
      return;
    }
    const sc = els.chatScroll;
    const distance = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    els.scrollBottomBtn.classList.toggle('hidden', distance < 500);
  }

  function scrollToBottom() {
    els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    if (!state.isFiltered) state.stickToBottom = true;
    updateScrollButton();
  }

  function goToLatest() {
    if (!state.chat || state.isFiltered) return;
    const total = state.chat.messages.length;
    if (state.windowEnd < total) {
      // After jumping to a date the window may not reach the end of the chat.
      state.windowStart = Math.max(0, total - PAGE_SIZE);
      state.windowEnd = total;
      state.suppressAutoLoadUntil = 0;
      renderNormalView();
      requestAnimationFrame(() => scrollToBottom());
    } else {
      scrollToBottom();
    }
  }

  function loadOlderNormal() {
    if (!state.chat || state.isFiltered || state.loadingOlder || state.windowStart <= 0) return;
    state.loadingOlder = true;
    const sc = els.chatScroll;
    const prevHeight = sc.scrollHeight;
    const prevTop = sc.scrollTop;
    state.windowStart = Math.max(0, state.windowStart - PAGE_SIZE);
    renderNormalView();
    sc.scrollTop = sc.scrollHeight - prevHeight + prevTop;
    state.loadingOlder = false;
    updateScrollButton();
  }

  function loadOlderFiltered() {
    if (!state.chat || !state.isFiltered || state.loadingOlder) return;
    const total = state.filteredIndices.length;
    if (state.filteredShown >= total) return;
    state.loadingOlder = true;
    const sc = els.chatScroll;
    const prevHeight = sc.scrollHeight;
    const prevTop = sc.scrollTop;
    state.filteredShown = Math.min(total, state.filteredShown + FILTER_PAGE_SIZE);
    renderFilteredView();
    sc.scrollTop = sc.scrollHeight - prevHeight + prevTop;
    state.loadingOlder = false;
    updateScrollButton();
  }

  function loadNewerNormal() {
    if (!state.chat || state.isFiltered) return;
    const total = state.chat.messages.length;
    if (state.windowEnd >= total) return;
    const top = els.chatScroll.scrollTop;
    state.windowEnd = Math.min(total, state.windowEnd + PAGE_SIZE);
    renderNormalView();
    els.chatScroll.scrollTop = top;
    updateScrollButton();
  }

  // ======================================================================
  // Header, chat loading and filters
  // ======================================================================

  function plural(count, singular, pluralForm) {
    return `${formatNumber(count || 0)} ${Number(count) === 1 ? singular : pluralForm}`;
  }

  function buildChatSub(meta) {
    const stats = meta.stats || {};
    const parts = [plural(stats.messages, 'missatge', 'missatges')];
    parts.push(plural(stats.participants, 'participant', 'participants'));
    if (stats.mediaFiles) parts.push(plural(stats.mediaFiles, 'fitxer', 'fitxers'));
    if (stats.firstTs && stats.lastTs) parts.push(`${formatShortDate(stats.firstTs)} – ${formatShortDate(stats.lastTs)}`);
    return parts.join(' · ');
  }

  function renderChatHeader(meta) {
    els.chatTitle.textContent = meta.title || 'Xat';
    els.chatSub.textContent = buildChatSub(meta);
    els.chatAvatar.textContent = avatarInitial(meta.title || 'X');
    els.senderFilter.innerHTML = [
      '<option value="">Tots els participants</option>',
      ...(meta.participants || []).map(
        (p) => `<option value="${Number(p.id)}">${escapeHtml(p.name)} (${formatNumber(p.count)})</option>`,
      ),
    ].join('');
    els.senderFilter.value = '';
    els.searchInput.value = '';
    els.mediaToggle.setAttribute('aria-pressed', 'false');
    els.searchClear.classList.add('hidden');
    els.clearFilters.classList.add('hidden');
    els.filterBanner.classList.add('hidden');
    els.dateJump.value = '';
    if (meta.stats?.firstTs) {
      els.dateJump.min = isoDateFromTs(meta.stats.firstTs);
      els.dateJump.max = isoDateFromTs(meta.stats.lastTs || meta.stats.firstTs);
    } else {
      els.dateJump.removeAttribute('min');
      els.dateJump.removeAttribute('max');
    }
    document.title = `${meta.title || 'Xat'} · XatVisor`;
  }

  function buildHaystacks(messages) {
    return messages.map((message) => {
      const parts = [message.text || ''];
      for (const att of message.media || []) {
        if (att.stored) {
          const info = state.chat.media && state.chat.media[att.stored];
          if (info && info.name) parts.push(info.name);
        } else if (att.name) {
          parts.push(att.name);
        } else if (att.label) {
          parts.push(att.label);
        }
      }
      return normalizeSearch(parts.join(' '));
    });
  }

  function setCurrentChat(chat) {
    state.chat = chat;
    state.selectedId = chat.id;
    state.haystacks = buildHaystacks(chat.messages || []);
    state.query = '';
    state.highlightTerms = [];
    state.filterTerms = [];
    state.senderFilter = '';
    state.mediaOnly = false;
    state.isFiltered = false;
    state.filteredIndices = [];
    state.filteredShown = 0;
    state.loadingOlder = false;
    state.suppressAutoLoadUntil = 0;
    clearTimeout(state.filterTimer);

    renderChatHeader(chat);
    const total = chat.messages.length;
    state.windowStart = Math.max(0, total - PAGE_SIZE);
    state.windowEnd = total;
    state.stickToBottom = true;

    els.emptyState.classList.add('hidden');
    els.chatLoading.classList.add('hidden');
    els.chatView.classList.remove('hidden');
    els.scrollBottomBtn.classList.add('hidden');
    renderNormalView();
    updateChatListSelection();

    requestAnimationFrame(() => {
      els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
      updateScrollButton();
    });
  }

  function resetFilterInputs() {
    els.searchInput.value = '';
    els.senderFilter.value = '';
    els.mediaToggle.setAttribute('aria-pressed', 'false');
    els.searchClear.classList.add('hidden');
    els.clearFilters.classList.add('hidden');
    els.filterBanner.classList.add('hidden');
    els.dateJump.value = '';
  }

  function applyFilters() {
    if (!state.chat) return;
    clearTimeout(state.filterTimer);
    state.query = els.searchInput.value.trim();
    state.highlightTerms = state.query ? [...new Set(state.query.split(/\s+/).filter(Boolean))] : [];
    state.filterTerms = state.highlightTerms.map(normalizeSearch).filter(Boolean);
    state.senderFilter = els.senderFilter.value;
    state.mediaOnly = els.mediaToggle.getAttribute('aria-pressed') === 'true';
    state.isFiltered = Boolean(state.filterTerms.length || state.senderFilter !== '' || state.mediaOnly);

    els.searchClear.classList.toggle('hidden', state.query.length === 0);
    els.clearFilters.classList.toggle('hidden', !state.isFiltered);

    if (!state.isFiltered) {
      state.filteredIndices = [];
      state.filteredShown = 0;
      els.filterBanner.classList.add('hidden');
      const total = state.chat.messages.length;
      state.windowStart = Math.max(0, total - PAGE_SIZE);
      state.windowEnd = total;
      state.stickToBottom = true;
      renderNormalView();
      requestAnimationFrame(() => {
        els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
        updateScrollButton();
      });
      return;
    }

    const messages = state.chat.messages;
    const haystacks = state.haystacks;
    const senderNum = state.senderFilter === '' ? null : Number(state.senderFilter);
    const indices = [];
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (m.kind === 'system') {
        if (senderNum !== null || state.mediaOnly) continue;
      } else if (senderNum !== null && m.sender !== senderNum) {
        continue;
      }
      if (state.mediaOnly && !(m.media && m.media.length > 0)) continue;
      if (state.filterTerms.length > 0 && !state.filterTerms.every((term) => haystacks[i].includes(term))) continue;
      indices.push(i);
    }
    state.filteredIndices = indices;
    state.filteredShown = Math.min(indices.length, FILTER_PAGE_SIZE);
    state.stickToBottom = false;
    renderFilteredView();
    requestAnimationFrame(() => {
      els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
      updateScrollButton();
    });
  }

  function clearAllFilters() {
    resetFilterInputs();
    applyFilters();
  }

  function jumpToDate(dateStr) {
    els.dateJump.value = '';
    if (!state.chat || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    const messages = state.chat.messages;
    const idx = messages.findIndex((m) => m.date >= dateStr);
    if (idx < 0) {
      showToast('No hi ha missatges en aquesta data ni en dates posteriors.', true);
      return;
    }
    clearTimeout(state.filterTimer);
    resetFilterInputs();
    state.query = '';
    state.highlightTerms = [];
    state.filterTerms = [];
    state.senderFilter = '';
    state.mediaOnly = false;
    state.isFiltered = false;
    state.filteredIndices = [];
    state.filteredShown = 0;
    state.windowStart = idx;
    state.windowEnd = Math.min(messages.length, idx + PAGE_SIZE * 2);
    state.stickToBottom = false;
    renderNormalView();
    els.chatScroll.scrollTop = 0;
    state.suppressAutoLoadUntil = performance.now() + 700;
    requestAnimationFrame(() => {
      // The window starts exactly at the first message of the target date, so
      // scrolling to the top reveals its day separator and first message.
      els.chatScroll.scrollTop = 0;
      state.suppressAutoLoadUntil = performance.now() + 700;
      const targetDate = messages[idx].date;
      const sep = els.messageList.querySelector(`.day-sep[data-date="${targetDate}"]`);
      if (sep) {
        sep.classList.add('flash');
        setTimeout(() => sep.classList.remove('flash'), 1800);
      }
      updateScrollButton();
    });
  }

  async function selectChat(id, { skipHash = false } = {}) {
    if (!id) return;
    closeSidebar();
    clearTimeout(state.filterTimer);
    const token = state.chatLoadToken + 1;
    state.chatLoadToken = token;
    state.selectedId = id;
    updateChatListSelection();
    if (!skipHash) history.replaceState(null, '', `#xat=${encodeURIComponent(id)}`);

    els.emptyState.classList.add('hidden');
    els.chatView.classList.remove('hidden');
    els.chatLoading.classList.remove('hidden');
    els.scrollBottomBtn.classList.add('hidden');
    els.filterBanner.classList.add('hidden');
    els.messageList.innerHTML = '';
    els.topLoader.innerHTML = '';
    els.bottomLoader.innerHTML = '';

    try {
      const chat = await api(`/api/chats/${encodeURIComponent(id)}`);
      if (token !== state.chatLoadToken) return;
      setCurrentChat(chat);
    } catch (error) {
      if (token !== state.chatLoadToken) return;
      els.chatLoading.classList.add('hidden');
      if (error.status === 401) return;
      if (error.status === 404) {
        showToast('Aquest xat ja no existeix.', true);
        await loadChats().catch(() => {});
      } else {
        showToast(error.message || 'No s\'ha pogut carregar el xat.', true);
      }
      showEmpty();
    }
  }

  // ======================================================================
  // Lightbox
  // ======================================================================

  function updateLightbox() {
    const { items, index } = state.lightbox;
    const item = items[index];
    if (!item) return;
    els.lightboxImg.src = item.src;
    els.lightboxImg.alt = item.name || 'Imatge';
    els.lightboxTitle.textContent = item.name || 'Imatge';
    els.lightboxCounter.textContent = `${index + 1} / ${items.length}`;
    els.lightboxDownload.href = `${item.src}?download=1`;
    els.lightboxCaption.textContent = item.name || '';
    const single = items.length <= 1;
    els.lightboxPrev.disabled = single;
    els.lightboxNext.disabled = single;
  }

  function openLightbox(items, index) {
    if (!items.length) return;
    state.lightbox = { items, index: Math.max(0, Math.min(items.length - 1, index)) };
    updateLightbox();
    els.lightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    els.lightbox.classList.add('hidden');
    els.lightboxImg.removeAttribute('src');
    state.lightbox = { items: [], index: 0 };
  }

  function stepLightbox(delta) {
    const { items, index } = state.lightbox;
    if (items.length <= 1) return;
    state.lightbox.index = (index + delta + items.length) % items.length;
    updateLightbox();
  }

  // ======================================================================
  // Upload
  // ======================================================================

  function deriveTitleFromFilename(filename) {
    let base = String(filename || '').replace(/\.zip$/i, '');
    base = base.replace(/^whatsapp chat\s*[-–—]\s*/i, '');
    base = base.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    return base.slice(0, 120);
  }

  function updateDropzoneDefault() {
    els.dropTitle.textContent = 'Arrossega el ZIP aquí o fes clic per triar-lo';
    els.dropHint.innerHTML = `Només fitxers .zip · màxim <span id="maxUploadLabel">${escapeHtml(formatNumber(state.upload.maxUploadMb))} MB</span>`;
    els.maxUploadLabel = $('maxUploadLabel');
    els.dropzone.classList.remove('has-file');
  }

  function setUploadBusy(busy) {
    state.upload.busy = busy;
    els.uploadSubmit.disabled = busy || !state.upload.file;
    els.uploadCancel.disabled = busy;
    els.uploadClose.disabled = busy;
    els.zipInput.disabled = busy;
    els.uploadTitle.disabled = busy;
    els.uploadSubmit.querySelector('.btn-label').textContent = busy ? 'Processant…' : 'Puja i processa';
    els.dropzone.setAttribute('aria-disabled', busy ? 'true' : 'false');
    els.dropzone.classList.toggle('is-busy', busy);
  }

  function resetUploadForm() {
    state.upload.file = null;
    state.upload.lastDerived = '';
    state.upload.xhr = null;
    els.zipInput.value = '';
    els.uploadTitle.value = '';
    updateDropzoneDefault();
    els.dropzone.classList.remove('has-file', 'dragover');
    els.uploadError.hidden = true;
    els.uploadError.textContent = '';
    els.uploadProgress.classList.add('hidden');
    els.progressBar.style.width = '0%';
    els.progressBar.classList.remove('indeterminate');
    els.uploadStatus.textContent = '';
    els.uploadSubmit.disabled = true;
    els.uploadCancel.disabled = false;
    els.uploadClose.disabled = false;
    els.zipInput.disabled = false;
    els.uploadTitle.disabled = false;
    state.upload.busy = false;
  }

  function openUploadModal() {
    resetUploadForm();
    openModal(els.uploadModal, els.dropzone);
  }

  function showUploadError(message) {
    els.uploadError.textContent = message;
    els.uploadError.hidden = false;
  }

  function clearUploadError() {
    els.uploadError.hidden = true;
    els.uploadError.textContent = '';
  }

  function clearUploadSelection() {
    state.upload.file = null;
    els.zipInput.value = '';
    updateDropzoneDefault();
    els.dropzone.classList.remove('has-file', 'dragover');
    els.uploadSubmit.disabled = true;
  }

  function setUploadFile(file) {
    if (state.upload.busy) return;
    clearUploadError();
    // Always start from a clean selection so an invalid replacement never
    // leaves a previously selected file queued for upload.
    clearUploadSelection();
    if (!file) return;
    const name = file.name || '';
    if (!/\.zip$/i.test(name)) {
      showUploadError('El fitxer ha de tenir extensió .zip.');
      return;
    }
    if (file.size > state.upload.maxUploadMb * 1024 * 1024) {
      showUploadError(`El fitxer supera la mida màxima permesa (${formatNumber(state.upload.maxUploadMb)} MB).`);
      return;
    }
    if (file.size === 0) {
      showUploadError('El fitxer està buit.');
      return;
    }
    state.upload.file = file;
    els.dropzone.classList.add('has-file');
    els.dropTitle.textContent = name;
    els.dropHint.textContent = `${formatBytes(file.size)} · Fes clic per canviar-lo`;
    els.uploadSubmit.disabled = false;

    const derived = deriveTitleFromFilename(name);
    const currentTitle = els.uploadTitle.value.trim();
    if (!currentTitle || els.uploadTitle.value === state.upload.lastDerived) {
      els.uploadTitle.value = derived;
      state.upload.lastDerived = derived;
    }
  }

  function finishUploadError(message) {
    state.upload.busy = false;
    state.upload.xhr = null;
    setUploadBusy(false);
    els.uploadProgress.classList.add('hidden');
    showUploadError(message);
  }

  function submitUpload(event) {
    event.preventDefault();
    if (state.upload.busy) return;
    clearUploadError();
    const file = state.upload.file;
    if (!file) {
      showUploadError('Selecciona un fitxer ZIP abans de continuar.');
      return;
    }
    const formData = new FormData();
    formData.append('title', els.uploadTitle.value.trim());
    formData.append('file', file, file.name);

    state.upload.busy = true;
    setUploadBusy(true);
    els.uploadProgress.classList.remove('hidden');
    els.progressBar.style.width = '0%';
    els.progressBar.classList.remove('indeterminate');
    els.uploadStatus.textContent = 'Pujant el fitxer…';

    const xhr = new XMLHttpRequest();
    state.upload.xhr = xhr;
    xhr.open('POST', '/api/chats', true);
    xhr.setRequestHeader('X-Requested-With', 'xatvisor');
    xhr.responseType = 'text';

    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
      els.progressBar.style.width = `${pct}%`;
      if (pct >= 100) {
        els.progressBar.classList.add('indeterminate');
        els.uploadStatus.textContent = 'Pujada completa. Extraient i analitzant el xat…';
      } else {
        els.uploadStatus.textContent = `Pujant… ${pct}% (${formatBytes(ev.loaded)} de ${formatBytes(ev.total)})`;
      }
    };
    xhr.upload.onload = () => {
      els.progressBar.classList.add('indeterminate');
      els.uploadStatus.textContent = 'Pujada completa. Extraient i analitzant el xat…';
    };
    xhr.onerror = () => finishUploadError('No s\'ha pogut pujar el fitxer. Comprova la connexió i torna-ho a provar.');
    xhr.onabort = () => finishUploadError('La pujada s\'ha cancel·lat.');
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status === 401) {
        window.location.replace('/login');
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.chat) {
        state.upload.busy = false;
        state.upload.xhr = null;
        closeModal(els.uploadModal);
        showToast('Xat pujat correctament.');
        (async () => {
          try {
            await loadChats();
            await selectChat(data.chat.id);
          } catch (error) {
            showToast(error.message || 'El xat s\'ha pujat, però no s\'ha pogut obrir.', true);
          }
        })();
        return;
      }
      finishUploadError(data?.error || `No s'ha pogut pujar el xat (codi ${xhr.status || 0}).`);
    };

    xhr.send(formData);
  }

  // ======================================================================
  // Rename & delete
  // ======================================================================

  function openRenameModal() {
    if (!state.chat) return;
    els.renameInput.value = state.chat.title || '';
    els.renameError.hidden = true;
    els.renameError.textContent = '';
    els.renameSubmit.disabled = false;
    openModal(els.renameModal, els.renameInput);
  }

  async function submitRename(event) {
    event.preventDefault();
    if (!state.chat) return;
    const title = els.renameInput.value.trim();
    if (!title) {
      els.renameError.textContent = 'El nom no pot estar buit.';
      els.renameError.hidden = false;
      els.renameInput.focus();
      return;
    }
    els.renameError.hidden = true;
    els.renameSubmit.disabled = true;
    try {
      const data = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, {
        method: 'PATCH',
        body: { title },
      });
      const updated = data.chat;
      state.chat.title = updated.title;
      const inList = state.chats.find((c) => c.id === updated.id);
      if (inList) inList.title = updated.title;
      els.chatTitle.textContent = updated.title;
      els.chatAvatar.textContent = avatarInitial(updated.title);
      document.title = `${updated.title} · XatVisor`;
      renderChatList();
      closeModal(els.renameModal);
      showToast('Nom del xat actualitzat.');
    } catch (error) {
      if (error.status !== 401) {
        els.renameError.textContent = error.message || 'No s\'ha pogut canviar el nom.';
        els.renameError.hidden = false;
      }
    } finally {
      els.renameSubmit.disabled = false;
    }
  }

  function openDeleteModal() {
    if (!state.chat) return;
    els.deleteName.textContent = `«${state.chat.title || 'aquest xat'}»`;
    els.deleteError.hidden = true;
    els.deleteError.textContent = '';
    els.deleteConfirm.disabled = false;
    openModal(els.deleteModal, els.deleteCancel);
  }

  async function confirmDelete() {
    if (!state.chat) return;
    const id = state.chat.id;
    els.deleteConfirm.disabled = true;
    try {
      await api(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' });
      closeModal(els.deleteModal);
      showToast('Xat eliminat.');
      state.chat = null;
      state.selectedId = null;
      state.chatLoadToken += 1;
      const chats = await loadChats();
      if (chats.length > 0) {
        await selectChat(chats[0].id);
      } else {
        showEmpty();
      }
    } catch (error) {
      if (error.status !== 401) {
        els.deleteError.textContent = error.message || 'No s\'ha pogut eliminar el xat.';
        els.deleteError.hidden = false;
      }
      els.deleteConfirm.disabled = false;
    }
  }

  // ======================================================================
  // Event wiring
  // ======================================================================

  function wireEvents() {
    // Theme, sidebar, logout
    els.themeToggle.addEventListener('click', toggleTheme);
    els.menuBtn.addEventListener('click', () => {
      if (els.sidebar.classList.contains('open')) closeSidebar();
      else openSidebar();
    });
    els.sidebarBackdrop.addEventListener('click', closeSidebar);
    els.logoutBtn.addEventListener('click', async () => {
      els.logoutBtn.disabled = true;
      try {
        await fetch('/api/logout', {
          method: 'POST',
          headers: { 'X-Requested-With': 'xatvisor' },
          credentials: 'same-origin',
        });
      } catch {
        /* redirect anyway */
      }
      window.location.replace('/login');
    });

    // Sidebar chat list
    els.chatList.addEventListener('click', (event) => {
      const item = event.target.closest('[data-chat-id]');
      if (!item) return;
      const id = item.dataset.chatId;
      if (id === state.selectedId && state.chat) {
        closeSidebar();
        return;
      }
      selectChat(id);
    });

    // Open upload modal
    els.newChatBtn.addEventListener('click', openUploadModal);
    els.emptyUploadBtn.addEventListener('click', openUploadModal);

    // Header actions
    els.renameBtn.addEventListener('click', openRenameModal);
    els.deleteBtn.addEventListener('click', openDeleteModal);

    // Filters
    els.searchInput.addEventListener('input', () => {
      els.searchClear.classList.toggle('hidden', els.searchInput.value.trim().length === 0);
      clearTimeout(state.filterTimer);
      state.filterTimer = setTimeout(applyFilters, 170);
    });
    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(state.filterTimer);
        applyFilters();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (els.searchInput.value) {
          els.searchInput.value = '';
          applyFilters();
        } else {
          els.searchInput.blur();
        }
      }
    });
    els.searchClear.addEventListener('click', () => {
      els.searchInput.value = '';
      els.searchClear.classList.add('hidden');
      applyFilters();
      els.searchInput.focus();
    });
    els.senderFilter.addEventListener('change', applyFilters);
    els.mediaToggle.addEventListener('click', () => {
      const active = els.mediaToggle.getAttribute('aria-pressed') === 'true';
      els.mediaToggle.setAttribute('aria-pressed', active ? 'false' : 'true');
      applyFilters();
    });
    els.clearFilters.addEventListener('click', clearAllFilters);
    els.dateJump.addEventListener('change', () => jumpToDate(els.dateJump.value));

    // Message list delegation
    els.messageList.addEventListener('click', (event) => {
      const clearBtn = event.target.closest('[data-action="clear-filters"]');
      if (clearBtn) {
        clearAllFilters();
        return;
      }
      const trigger = event.target.closest('[data-lightbox]');
      if (trigger) {
        const all = [...els.messageList.querySelectorAll('[data-lightbox]')];
        const idx = all.indexOf(trigger);
        const items = all.map((el) => ({
          src: el.dataset.src || '',
          name: el.dataset.name || 'Imatge',
        }));
        openLightbox(items, idx);
      }
    });

    // Loader buttons
    els.topLoader.addEventListener('click', (event) => {
      if (!event.target.closest('[data-action="older"]')) return;
      if (state.isFiltered) loadOlderFiltered();
      else loadOlderNormal();
    });
    els.bottomLoader.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="newer"]')) loadNewerNormal();
    });

    // Scroll & scroll-to-bottom
    els.chatScroll.addEventListener(
      'scroll',
      () => {
        const sc = els.chatScroll;
        const distance = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
        if (!state.isFiltered) state.stickToBottom = distance < 140;
        updateScrollButton();
        if (state.loadingOlder) return;
        // Do not auto-load older pages right after a programmatic jump to a date.
        if (sc.scrollTop < 240 && performance.now() >= state.suppressAutoLoadUntil) {
          if (state.isFiltered) loadOlderFiltered();
          else loadOlderNormal();
        }
      },
      { passive: true },
    );
    els.scrollBottomBtn.addEventListener('click', goToLatest);

    // Keep the newest messages in view while images/videos load.
    const onMediaLoaded = (event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement) && !(target instanceof HTMLVideoElement)) return;
      if (state.isFiltered) return;
      const sc = els.chatScroll;
      const distance = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
      // Only keep the view pinned when the reader is actually at the bottom;
      // never yank them down after a date jump or while reading older messages.
      if (distance < 140) sc.scrollTop = sc.scrollHeight;
    };
    els.messageList.addEventListener('load', onMediaLoaded, true);
    els.messageList.addEventListener('loadedmetadata', onMediaLoaded, true);

    // Lightbox
    els.lightboxClose.addEventListener('click', closeLightbox);
    els.lightboxPrev.addEventListener('click', () => stepLightbox(-1));
    els.lightboxNext.addEventListener('click', () => stepLightbox(1));
    els.lightbox.addEventListener('click', (event) => {
      if (event.target === els.lightbox || event.target.classList.contains('lightbox-stage')) closeLightbox();
    });

    // Upload modal
    els.uploadClose.addEventListener('click', () => requestCloseModal(els.uploadModal));
    els.uploadCancel.addEventListener('click', () => requestCloseModal(els.uploadModal));
    els.uploadModal.addEventListener('click', (event) => {
      if (event.target === els.uploadModal) requestCloseModal(els.uploadModal);
    });
    els.uploadForm.addEventListener('submit', submitUpload);
    els.dropzone.addEventListener('click', () => {
      if (state.upload.busy) return;
      els.zipInput.click();
    });
    els.dropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!state.upload.busy) els.zipInput.click();
      }
    });
    els.zipInput.addEventListener('change', () => {
      const file = els.zipInput.files && els.zipInput.files[0];
      if (file) setUploadFile(file);
    });
    for (const type of ['dragenter', 'dragover']) {
      els.dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        if (state.upload.busy) return;
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        els.dropzone.classList.add('dragover');
      });
    }
    for (const type of ['dragleave', 'dragend']) {
      els.dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        els.dropzone.classList.remove('dragover');
      });
    }
    els.dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      els.dropzone.classList.remove('dragover');
      if (state.upload.busy) return;
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) {
        // Reset the native input so selecting the same file again triggers change.
        els.zipInput.value = '';
        setUploadFile(file);
      }
    });

    // Rename modal
    els.renameClose.addEventListener('click', () => requestCloseModal(els.renameModal));
    els.renameCancel.addEventListener('click', () => requestCloseModal(els.renameModal));
    els.renameModal.addEventListener('click', (event) => {
      if (event.target === els.renameModal) requestCloseModal(els.renameModal);
    });
    els.renameForm.addEventListener('submit', submitRename);
    els.renameInput.addEventListener('input', () => {
      els.renameError.hidden = true;
    });

    // Delete modal
    els.deleteClose.addEventListener('click', () => requestCloseModal(els.deleteModal));
    els.deleteCancel.addEventListener('click', () => requestCloseModal(els.deleteModal));
    els.deleteModal.addEventListener('click', (event) => {
      if (event.target === els.deleteModal) requestCloseModal(els.deleteModal);
    });
    els.deleteConfirm.addEventListener('click', confirmDelete);

    // Keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      if (!els.lightbox.classList.contains('hidden')) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeLightbox();
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          stepLightbox(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          stepLightbox(1);
        }
        return;
      }
      if (event.key === 'Escape') {
        if (state.activeModal) {
          event.preventDefault();
          requestCloseModal(state.activeModal);
          return;
        }
        if (els.sidebar.classList.contains('open')) {
          closeSidebar();
          return;
        }
      }
      const target = event.target;
      const isTyping =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (event.key === '/' && !isTyping && state.chat && !state.activeModal) {
        event.preventDefault();
        els.searchInput.focus();
      }
    });

    // Manual hash navigation (e.g. pasted link).
    window.addEventListener('hashchange', () => {
      const id = chatIdFromHash();
      if (id && id !== state.selectedId && state.chats.some((c) => c.id === id)) {
        selectChat(id, { skipHash: true });
      }
    });
  }

  function chatIdFromHash() {
    try {
      const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      return params.get('xat');
    } catch {
      return null;
    }
  }

  // ======================================================================
  // Init
  // ======================================================================

  async function init() {
    initTheme();
    wireEvents();
    try {
      const [configRes, chats] = await Promise.all([
        api('/api/config').catch(() => null),
        loadChats(),
      ]);
      if (configRes && Number(configRes.maxUploadMb) > 0) {
        state.upload.maxUploadMb = Number(configRes.maxUploadMb);
        updateDropzoneDefault();
      }
      const wanted = chatIdFromHash();
      const initial = chats.find((c) => c.id === wanted) || chats[0] || null;
      if (initial) {
        await selectChat(initial.id, { skipHash: Boolean(wanted && wanted === initial.id) });
      } else {
        showEmpty();
      }
    } catch (error) {
      if (error.status !== 401) {
        showToast(error.message || 'No s\'ha pogut carregar l\'aplicació.', true);
        showEmpty();
      }
    }
  }

  init();
})();
