/* global pdfjsLib, PDFLib, fontkit */

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  'lib/pdf.worker.min.js'
);

const { PDFDocument, StandardFonts, rgb, degrees, PDFName, decodePDFRawStream } = PDFLib;

const THEME_STORAGE_KEY = 'alanniTheme';
const DEFAULT_THEME = 'pink';
const DB_NAME = 'alanni-pdf';
const STORE = 'handoff';
const HANDOFF_KEY = 'current';
const SESSION_KEY = 'session';
const TEXT_SIZE = 16;
const MAX_CANVAS_SIDE = 4096;

const docName = document.getElementById('docName');
const fileInput = document.getElementById('fileInput');
const imageInput = document.getElementById('imageInput');
const downloadBtn = document.getElementById('downloadBtn');
const passwordBar = document.getElementById('passwordBar');
const passwordInput = document.getElementById('passwordInput');
const passwordBtn = document.getElementById('passwordBtn');
const rotateBtn = document.getElementById('rotateBtn');
const duplicateBtn = document.getElementById('duplicateBtn');
const deleteBtn = document.getElementById('deleteBtn');
const thumbs = document.getElementById('thumbs');
const canvasWrap = document.getElementById('canvasWrap');
const emptyState = document.getElementById('emptyState');
const stage = document.getElementById('stage');
const pageFrame = document.getElementById('pageFrame');
const pageCanvas = document.getElementById('pageCanvas');
const overlay = document.getElementById('overlay');
const statusEl = document.getElementById('status');
const signModal = document.getElementById('signModal');
const signCanvas = document.getElementById('signCanvas');
const signCtx = signCanvas.getContext('2d');

let fileName = 'document.pdf';
let fileBytes = null;
let pdfPassword = '';
let pending = null;
let pdfDoc = null;
let pages = [];
let marks = [];
let runs = [];
let pageImages = [];
let activePage = 0;
let userZoom = 1;
let tool = 'select';
let selectedMarkId = null;
let selectedRunId = null;
let selectedPageImageId = null;
let nextId = 1;
let currentViewport = null;
let renderTask = null;
let renderGen = 0;
let thumbGen = 0;
let dragSrcId = null;
let interaction = null;
let rubber = null;
let signHasInk = false;
let signDrawing = null;
let applyingHistory = false;
let textSessionRecorded = false;
let imageZoomHistoryAt = 0;

const undoStack = [];
const redoStack = [];
const HISTORY_LIMIT = 40;

const urlCache = new Map();
const thumbCache = new Map();
const fontCache = new Map();
/** BaseFont / short name → TTF bytes extracted from the open PDF */
const pdfFontBytes = new Map();
let measureCanvas = null;

function fontLookupKey(name) {
  return String(name || '')
    .replace(/^.*\+/, '')
    .replace(/[^a-z0-9]+/gi, '')
    .toLowerCase();
}

function findPdfFontBytes(...names) {
  for (const name of names) {
    if (!name) continue;
    const direct = pdfFontBytes.get(name) || pdfFontBytes.get(String(name).replace(/^\//, ''));
    if (direct) return direct;
    const key = fontLookupKey(name);
    if (pdfFontBytes.has(key)) return pdfFontBytes.get(key);
  }
  return null;
}

function rememberPdfFont(name, bytes) {
  if (!name || !bytes?.length) return;
  const clean = String(name).replace(/^\//, '');
  pdfFontBytes.set(clean, bytes);
  pdfFontBytes.set(fontLookupKey(clean), bytes);
}

function pdfNameText(value) {
  if (!value) return '';
  if (typeof value.decodeText === 'function') return value.decodeText();
  return String(value).replace(/^\//, '');
}

function takeFontFileBytes(desc) {
  if (!desc) return null;
  for (const ff of ['FontFile2', 'FontFile3', 'FontFile']) {
    const stream = desc.lookup(PDFName.of(ff));
    if (!stream) continue;
    try {
      return decodePDFRawStream(stream).decode();
    } catch (err) {
      /* try next stream */
    }
  }
  return null;
}

async function loadPdfFontBytes(bytes) {
  pdfFontBytes.clear();
  try {
    const src = await PDFDocument.load(cloneBytes(bytes), {
      password: pdfPassword || undefined,
      ignoreEncryption: !pdfPassword,
      updateMetadata: false,
    });
    for (const page of src.getPages()) {
      const resources = page.node.Resources();
      const fonts = resources?.lookup?.(PDFName.of('Font'));
      if (!fonts?.dict) continue;
      for (const [, ref] of fonts.dict.entries()) {
        const font = src.context.lookup(ref);
        if (!font) continue;
        const baseFont = pdfNameText(font.get(PDFName.of('BaseFont')));
        let fileBytes = takeFontFileBytes(font.lookup(PDFName.of('FontDescriptor')));
        let childBase = '';
        if (!fileBytes) {
          const descendants = font.lookup(PDFName.of('DescendantFonts'));
          const arr = descendants?.asArray ? descendants.asArray() : [];
          const child = arr[0] ? src.context.lookup(arr[0]) : null;
          if (child) {
            childBase = pdfNameText(child.get(PDFName.of('BaseFont')));
            fileBytes = takeFontFileBytes(child.lookup(PDFName.of('FontDescriptor')));
          }
        }
        if (!fileBytes) continue;
        rememberPdfFont(baseFont, fileBytes);
        rememberPdfFont(childBase, fileBytes);
      }
    }
  } catch (err) {
    console.warn('Could not extract PDF fonts', err);
  }
}

function runPlainText(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/[\r\n]+/g, '');
}

function uid() {
  nextId += 1;
  return nextId;
}

function asU8(bytes) {
  if (!bytes) return null;
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  try {
    return new Uint8Array(bytes);
  } catch (err) {
    return null;
  }
}

function cloneBytes(bytes) {
  const raw = asU8(bytes);
  return raw ? raw.slice() : new Uint8Array();
}

function byteLen(bytes) {
  const raw = asU8(bytes);
  return raw ? raw.byteLength : 0;
}

function captureState() {
  return {
    pages: pages.map((page) => ({ ...page })),
    marks: marks.map((mark) => ({
      ...mark,
      bytes: mark.bytes ? mark.bytes.slice() : undefined,
    })),
    runs: runs.map((run) => ({ ...run })),
    pageImages: pageImages.map((img) => ({
      ...img,
      bytes: img.bytes ? img.bytes.slice() : undefined,
    })),
    activePage,
    selectedMarkId,
    selectedPageImageId,
    nextId,
  };
}

function docStamp() {
  return `${pages.map((page) => `${page.id}:${page.sourceIndex}:${page.rotation}`).join(',')}@${activePage}`;
}

function updateHistoryButtons() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

function pushHistory() {
  if (applyingHistory) return;
  undoStack.push(captureState());
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
  scheduleSessionSave();
}

async function applySnapshot(state) {
  applyingHistory = true;
  const stamp = docStamp();
  try {
    pages = state.pages.map((page) => ({ ...page }));
    marks = state.marks.map((mark) => ({
      ...mark,
      bytes: mark.bytes ? mark.bytes.slice() : undefined,
    }));
    runs = state.runs.map((run) => ({ ...run }));
    pageImages = (state.pageImages || []).map((img) => ({
      ...img,
      bytes: img.bytes ? img.bytes.slice() : undefined,
    }));
    activePage = state.activePage;
    selectedMarkId = state.selectedMarkId;
    selectedPageImageId = state.selectedPageImageId ?? null;
    nextId = state.nextId;
    clearUrlCache();
    updatePageButtons();
    if (docStamp() !== stamp) {
      renderThumbs();
      await renderActive();
    } else {
      paintMarks();
    }
  } finally {
    applyingHistory = false;
    updateHistoryButtons();
    scheduleSessionSave();
  }
}

async function undo() {
  if (!undoStack.length || applyingHistory) return;
  redoStack.push(captureState());
  await applySnapshot(undoStack.pop());
}

async function redo() {
  if (!redoStack.length || applyingHistory) return;
  undoStack.push(captureState());
  await applySnapshot(redoStack.pop());
}

function runChanged(run) {
  const originX = run.originX ?? run.pdfX;
  const originY = run.originY ?? run.pdfY;
  const originSize = run.originSize ?? run.fontSize;
  const originColor = run.originColor || run.color;
  const originWeight = run.originWeight || '400';
  const originStyle = run.originStyle || 'normal';
  return (
    run.text !== run.original ||
    Math.abs(run.pdfX - originX) > 0.4 ||
    Math.abs(run.pdfY - originY) > 0.4 ||
    Math.abs(run.fontSize - originSize) > 0.4 ||
    run.color !== originColor ||
    (run.fontWeight || '400') !== originWeight ||
    (run.fontStyle || 'normal') !== originStyle ||
    !!run.strike ||
    !!run.userFamily
  );
}

function hexFromRgb01(rgb01) {
  const [r, g, b] = rgb01 || [0, 0, 0];
  return `#${[r, g, b]
    .map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0'))
    .join('')}`;
}

function rgb01FromHex(hex) {
  const raw = String(hex || '').replace('#', '');
  if (raw.length !== 6) return [0, 0, 0];
  return [
    parseInt(raw.slice(0, 2), 16) / 255,
    parseInt(raw.slice(2, 4), 16) / 255,
    parseInt(raw.slice(4, 6), 16) / 255,
  ];
}

function familyKeyFor(runOrMark) {
  if (runOrMark.userFamily) return runOrMark.userFamily;
  if (runOrMark.originFaceLocked || runOrMark.faceLocked) return 'original';
  const standard = runOrMark.standard || '';
  if (/Times/i.test(standard) || /times/i.test(runOrMark.cssFamily || '')) return 'times';
  if (/Courier/i.test(standard) || /courier|mono/i.test(runOrMark.cssFamily || '')) {
    return 'courier';
  }
  if (runOrMark.type === 'text' && !runOrMark.pageId) return 'helvetica';
  return 'original';
}

function applyFamilyKey(target, key, { isRun = false } = {}) {
  const bold = (target.fontWeight || '400') === '700';
  const italic = (target.fontStyle || 'normal') === 'italic';
  if (isRun && (key === 'original' || !key)) {
    target.userFamily = null;
    target.faceLocked = !!target.originFaceLocked;
    target.cssFamily = target.originCssFamily || target.cssFamily;
    target.standard = target.originStandard || target.standard;
    target.baseName = target.originBaseName || target.baseName;
    if (target.faceLocked) {
      target.fontWeight = '400';
      target.fontStyle = 'normal';
    } else {
      target.fontWeight = bold ? '700' : target.originWeight || '400';
      target.fontStyle = italic ? 'italic' : target.originStyle || 'normal';
      target.standard = standardFontFor(target.baseName || 'Helvetica', bold, italic);
    }
    return;
  }
  target.userFamily = key;
  if (isRun) target.faceLocked = false;
  if (key === 'times') {
    target.cssFamily = '"Times New Roman", Times, serif';
    target.baseName = 'Times-Roman';
    target.standard = standardFontFor('Times-Roman', bold, italic);
  } else if (key === 'courier') {
    target.cssFamily = '"Courier New", Courier, monospace';
    target.baseName = 'Courier';
    target.standard = standardFontFor('Courier', bold, italic);
  } else {
    target.userFamily = 'helvetica';
    target.cssFamily = 'Helvetica, Arial, sans-serif';
    target.baseName = 'Helvetica';
    target.standard = standardFontFor('Helvetica', bold, italic);
  }
  target.fontWeight = bold ? '700' : '400';
  target.fontStyle = italic ? 'italic' : 'normal';
}

function resolveStyleTarget() {
  if (selectedRunId != null) {
    const run = runs.find((item) => item.id === selectedRunId);
    if (run) {
      const el = overlay.querySelector(`[data-run-id="${run.id}"]`);
      return { kind: 'run', run, el };
    }
  }
  const active = document.activeElement;
  const runEl = active?.closest?.('.text-run');
  if (runEl) {
    const run = runs.find((item) => item.id === Number(runEl.dataset.runId));
    if (run) return { kind: 'run', run, el: runEl };
  }
  if (selectedMarkId != null) {
    const mark = marks.find((item) => item.id === selectedMarkId && item.type === 'text');
    if (mark) {
      const el = overlay.querySelector(`[data-id="${mark.id}"]`);
      return { kind: 'mark', mark, el };
    }
  }
  return null;
}

function setColorSwatchChip(hex) {
  const chip = document.getElementById('colorSwatchChip');
  if (chip) chip.style.background = hex || '#222222';
}

function syncStyleToolbar() {
  const family = document.getElementById('fontFamily');
  const boldBtn = document.getElementById('boldBtn');
  const italicBtn = document.getElementById('italicBtn');
  const strikeBtn = document.getElementById('strikeBtn');
  const colorInput = document.getElementById('textColor');
  if (!family || !boldBtn || !italicBtn || !strikeBtn || !colorInput) return;
  const target = resolveStyleTarget();
  const source = target?.kind === 'run' ? target.run : target?.mark;
  if (!source) {
    family.value = 'helvetica';
    boldBtn.setAttribute('aria-pressed', 'false');
    italicBtn.setAttribute('aria-pressed', 'false');
    strikeBtn.setAttribute('aria-pressed', 'false');
    colorInput.value = '#3a2a4a';
    setColorSwatchChip('#3a2a4a');
    return;
  }
  const key = familyKeyFor(source);
  family.value = [...family.options].some((opt) => opt.value === key) ? key : 'helvetica';
  const lockedFace = !!(source.faceLocked && !source.userFamily);
  const boldOn = lockedFace
    ? (source.originWeight || '400') === '700'
    : (source.fontWeight || '400') === '700';
  const italicOn = lockedFace
    ? (source.originStyle || 'normal') === 'italic'
    : (source.fontStyle || 'normal') === 'italic';
  boldBtn.setAttribute('aria-pressed', boldOn ? 'true' : 'false');
  italicBtn.setAttribute('aria-pressed', italicOn ? 'true' : 'false');
  strikeBtn.setAttribute('aria-pressed', source.strike ? 'true' : 'false');
  const hex = hexFromRgb01(source.colorRgb || rgb01FromHex(source.color || '#222222'));
  colorInput.value = hex;
  setColorSwatchChip(hex);
}

function refreshStyleTarget(target) {
  if (!target) return;
  if (target.kind === 'run') {
    const el = target.el || overlay.querySelector(`[data-run-id="${target.run.id}"]`);
    if (el) {
      el.classList.toggle('edited', runChanged(target.run));
      el.classList.toggle('deleted', runChanged(target.run) && !runPlainText(target.run.text));
      layoutRun(el, target.run);
    } else {
      paintMarks();
    }
  } else if (target.el) {
    layoutMark(target.el, target.mark);
  } else {
    paintMarks();
  }
  syncStyleToolbar();
}

function applyActiveTextStyle(mutator) {
  const target = resolveStyleTarget();
  if (!target) {
    setStatus('Select text to change its style', 'error');
    return;
  }
  pushHistory();
  mutator(target);
  refreshStyleTarget(target);
}

function armTextHistory(el) {
  el.dataset.history = 'ready';
}

function takeTextHistory(el) {
  if (el.dataset.history !== 'ready') return;
  pushHistory();
  el.dataset.history = 'used';
  textSessionRecorded = true;
}

function glyphCover(start, end, fontSize, coverWidth) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const ux = length > 0.01 ? dx / length : 1;
  const uy = length > 0.01 ? dy / length : 0;
  const upx = -uy;
  const upy = ux;
  const descent = fontSize * 0.32;
  const ascent = fontSize * 1.15;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const along of [-1, coverWidth + 1]) {
    for (const across of [-descent, ascent]) {
      const x = start.x + ux * along + upx * across;
      const y = start.y + uy * along + upy * across;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function isPdfFile(file) {
  return (
    file &&
    (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))
  );
}

function isPasswordError(err) {
  return (
    err?.name === 'PasswordException' ||
    (err?.message && /password/i.test(err.message))
  );
}

function setStatus(text, type = '') {
  if (!text) {
    statusEl.hidden = true;
    statusEl.textContent = '';
    statusEl.className = 'status';
    return;
  }
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.className = `status ${type}`.trim();
}

function applyTheme(theme) {
  document.body.dataset.theme = theme;
}

function initTheme() {
  chrome.storage.local.get(THEME_STORAGE_KEY, (result) => {
    applyTheme(result[THEME_STORAGE_KEY] || DEFAULT_THEME);
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return idbRequest(db.transaction(STORE, 'readonly').objectStore(STORE).get(key));
}

async function idbPut(key, value) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(value, key);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).delete(key);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function takeHandoff() {
  const value = (await idbGet(HANDOFF_KEY)) || null;
  if (value) await idbDelete(HANDOFF_KEY);
  return value;
}

function serializeSession() {
  if (!byteLen(fileBytes)) return null;
  return {
    bytes: cloneBytes(fileBytes),
    password: pdfPassword || '',
    name: fileName || 'document.pdf',
    activePage,
    nextId,
    userZoom,
    pages: pages.map((page) => ({
      id: page.id,
      sourceIndex: page.sourceIndex,
      rotation: page.rotation,
      imagesReady: !!page.imagesReady,
    })),
    marks: marks.map((mark) => ({
      ...mark,
      bytes: byteLen(mark.bytes) ? cloneBytes(mark.bytes) : undefined,
    })),
    runs: runs.map((run) => ({ ...run })),
    pageImages: pageImages.map((img) => ({
      ...img,
      bytes: byteLen(img.bytes) ? cloneBytes(img.bytes) : undefined,
    })),
  };
}

async function saveSession() {
  const data = serializeSession();
  if (!data) {
    await idbDelete(SESSION_KEY);
    return;
  }
  await idbPut(SESSION_KEY, data);
}

let sessionSaveTimer = 0;
function scheduleSessionSave() {
  window.clearTimeout(sessionSaveTimer);
  sessionSaveTimer = window.setTimeout(() => {
    saveSession().catch((err) => console.warn('Could not persist editor session', err));
  }, 450);
}

async function clearSession() {
  window.clearTimeout(sessionSaveTimer);
  await idbDelete(SESSION_KEY);
}

async function rehydrateRunFonts() {
  if (!pdfDoc || !runs.length) return;
  const byPage = new Map();
  runs.forEach((run) => {
    if (!run.fontName) return;
    if (!byPage.has(run.pageId)) byPage.set(run.pageId, new Set());
    byPage.get(run.pageId).add(run.fontName);
  });
  for (const [pageId, names] of byPage) {
    const meta = pages.find((page) => page.id === pageId);
    if (!meta) continue;
    const page = await pdfDoc.getPage(meta.sourceIndex + 1);
    for (const fontName of names) {
      const info = await describeFont(page, fontName, null);
      runs.forEach((run) => {
        if (run.pageId !== pageId || run.fontName !== fontName) return;
        run.cssFamily = info.cssFamily;
        run.faceLocked = !!info.faceLocked;
        if (run.faceLocked && !run.userFamily) {
          run.fontWeight = '400';
          run.fontStyle = 'normal';
        }
      });
    }
  }
}

async function restoreSession(session) {
  if (!byteLen(session?.bytes)) return false;
  await loadDocument(session.bytes, session.password || '', session.name || 'document.pdf', {
    preserveEdits: true,
  });
  if (!pdfDoc) return false;
  pages = (session.pages || pages).map((page) => ({ ...page }));
  marks = (session.marks || []).map((mark) => ({
    ...mark,
    bytes: byteLen(mark.bytes) ? cloneBytes(mark.bytes) : undefined,
  }));
  runs = (session.runs || []).map((run) => ({ ...run }));
  pageImages = (session.pageImages || []).map((img) => ({
    ...img,
    bytes: byteLen(img.bytes) ? cloneBytes(img.bytes) : undefined,
  }));
  pages.forEach((page) => {
    if (pageImages.some((img) => img.pageId === page.id)) page.imagesReady = true;
  });
  activePage = Math.min(
    Math.max(0, session.activePage || 0),
    Math.max(0, pages.length - 1)
  );
  if (session.nextId) nextId = Math.max(nextId, session.nextId);
  if (session.userZoom) {
    userZoom = session.userZoom;
    const zoomLabel = document.getElementById('zoomLabel');
    if (zoomLabel) zoomLabel.textContent = `${Math.round(userZoom * 100)}%`;
  }
  selectedMarkId = null;
  selectedPageImageId = null;
  selectedRunId = null;
  undoStack.length = 0;
  redoStack.length = 0;
  updateHistoryButtons();
  await rehydrateRunFonts();
  updatePageButtons();
  await renderThumbs();
  await renderActive();
  scheduleSessionSave();
  return true;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let imageCtxMenu = null;

function hideImageContextMenu() {
  imageCtxMenu?.remove();
  imageCtxMenu = null;
}

function saveImageToDisk(asset) {
  const bytes = cloneBytes(asset?.bytes);
  if (!byteLen(bytes)) {
    setStatus('No image data to save', 'error');
    return false;
  }
  const mime = asset.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
  downloadBlob(new Blob([bytes], { type: mime }), `image-${asset.id || 'export'}.${ext}`);
  setStatus('Image saved', 'success');
  return true;
}

function showImageContextMenu(clientX, clientY, asset) {
  hideImageContextMenu();
  if (!asset || !byteLen(asset.bytes)) {
    setStatus('No image data to save', 'error');
    return;
  }
  const menu = document.createElement('div');
  menu.className = 'image-ctx-menu';
  menu.setAttribute('role', 'menu');
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.setAttribute('role', 'menuitem');
  saveBtn.textContent = 'Save image';
  saveBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    hideImageContextMenu();
    saveImageToDisk(asset);
  });
  menu.appendChild(saveBtn);
  document.body.appendChild(menu);
  imageCtxMenu = menu;
  const pad = 8;
  const rect = menu.getBoundingClientRect();
  const left = Math.min(clientX, window.innerWidth - rect.width - pad);
  const top = Math.min(clientY, window.innerHeight - rect.height - pad);
  menu.style.left = `${Math.max(pad, left)}px`;
  menu.style.top = `${Math.max(pad, top)}px`;
}

function bindImageContextMenu(el, getAsset) {
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    interaction = null;
    const asset = getAsset();
    if (!asset || asset.deleted) return;
    if (asset.pageId != null) selectPageImage(asset.id);
    else selectMark(asset.id);
    showImageContextMenu(event.clientX, event.clientY, asset);
  });
}

function isPrimaryPointer(event) {
  return event.button === 0 || event.buttons === 1;
}

function editedName(name) {
  const base = String(name || 'document').replace(/\.pdf$/i, '') || 'document';
  return `${base}-edited.pdf`;
}

function placement(width, height, clockwise) {
  const rotation = ((clockwise % 360) + 360) % 360;
  if (rotation === 0) return { size: [width, height], x: 0, y: 0, rotate: 0 };
  if (rotation === 90) return { size: [height, width], x: 0, y: width, rotate: -90 };
  if (rotation === 180) return { size: [width, height], x: width, y: height, rotate: 180 };
  return { size: [height, width], x: height, y: 0, rotate: 90 };
}

function clearUrlCache() {
  for (const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
}

function markUrl(mark) {
  if (!urlCache.has(mark.id)) {
    const raw = asU8(mark.bytes) || new Uint8Array();
    const blob = new Blob([raw], { type: mark.mime || 'image/png' });
    urlCache.set(mark.id, URL.createObjectURL(blob));
  }
  return urlCache.get(mark.id);
}

function revokeMarkUrl(id) {
  const url = urlCache.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(id);
  }
}

function pageImageChanged(img) {
  if (!img || img.deleted) return true;
  return (
    Math.abs(img.x - img.originX) > 0.4 ||
    Math.abs(img.y - img.originY) > 0.4 ||
    Math.abs(img.width - img.originWidth) > 0.4 ||
    Math.abs(img.height - img.originHeight) > 0.4 ||
    Math.abs((img.angle || 0) - (img.originAngle || 0)) > 0.4
  );
}

function multiplyCtm(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

async function pdfImageToPngBytes(img) {
  if (!img || !(img.width > 0) || !(img.height > 0)) return null;
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (img.bitmap) {
    ctx.drawImage(img.bitmap, 0, 0);
  } else if (img.data) {
    const rgba = new Uint8ClampedArray(img.width * img.height * 4);
    const src = img.data;
    const kind = img.kind;
    if (kind === 3 || src.length >= img.width * img.height * 4) {
      rgba.set(src.subarray(0, img.width * img.height * 4));
    } else if (kind === 2 || src.length >= img.width * img.height * 3) {
      for (let i = 0, p = 0; i < img.width * img.height; i += 1, p += 3) {
        const o = i * 4;
        rgba[o] = src[p];
        rgba[o + 1] = src[p + 1];
        rgba[o + 2] = src[p + 2];
        rgba[o + 3] = 255;
      }
    } else if (kind === 1) {
      // 1bpp packed — uncommon for photos; skip rather than mis-decode.
      return null;
    } else {
      return null;
    }
    ctx.putImageData(new ImageData(rgba, img.width, img.height), 0, 0);
  } else {
    return null;
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

function readPdfJsImage(page, nameOrObj) {
  if (!nameOrObj) return null;
  if (typeof nameOrObj === 'object' && nameOrObj.width) return nameOrObj;
  try {
    const fromPage = page.objs.get(nameOrObj);
    if (fromPage) return fromPage;
  } catch (err) {
    /* ignore */
  }
  try {
    const fromCommon = page.commonObjs.get(nameOrObj);
    if (fromCommon) return fromCommon;
  } catch (err) {
    /* ignore */
  }
  return null;
}

async function ensurePageImages(meta) {
  if (!meta || meta.imagesReady) return;
  meta.imagesReady = true;
  const page = await pdfDoc.getPage(meta.sourceIndex + 1);
  const view = await scale1Viewport(meta);
  const op = await page.getOperatorList();
  const OPS = pdfjsLib.OPS || {};
  const TRANSFORM = OPS.transform ?? 12;
  const SAVE = OPS.save ?? 10;
  const RESTORE = OPS.restore ?? 11;
  const PAINT_IMAGE = OPS.paintImageXObject ?? 85;
  const PAINT_INLINE = OPS.paintInlineImageXObject ?? 86;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const found = [];

  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const arg = op.argsArray[i];
    if (fn === SAVE) {
      stack.push(ctm.slice());
    } else if (fn === RESTORE) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === TRANSFORM && arg) {
      ctm = multiplyCtm(ctm, arg);
    } else if (fn === PAINT_IMAGE || fn === PAINT_INLINE) {
      const raw = fn === PAINT_INLINE ? arg?.[0] : readPdfJsImage(page, arg?.[0]);
      if (!raw) continue;
      const bytes = await pdfImageToPngBytes(raw);
      if (!bytes) continue;
      const [a, b, c, d, e, f] = ctm;
      const bl = sourceToVisual(view, e, f);
      const br = sourceToVisual(view, a + e, b + f);
      const tl = sourceToVisual(view, c + e, d + f);
      const width = Math.hypot(br.x - bl.x, br.y - bl.y);
      const height = Math.hypot(tl.x - bl.x, tl.y - bl.y);
      if (!(width >= 24 && height >= 24)) continue;
      const angle = (Math.atan2(br.y - bl.y, br.x - bl.x) * 180) / Math.PI;
      const next = {
        id: uid(),
        pageId: meta.id,
        x: bl.x,
        y: bl.y,
        width,
        height,
        angle,
        originX: bl.x,
        originY: bl.y,
        originWidth: width,
        originHeight: height,
        originAngle: angle,
        bytes,
        mime: 'image/png',
        deleted: false,
      };
      const dup = found.some(
        (other) =>
          Math.abs(other.originX - next.originX) < 1 &&
          Math.abs(other.originY - next.originY) < 1 &&
          Math.abs(other.originWidth - next.originWidth) < 1 &&
          Math.abs(other.originHeight - next.originHeight) < 1
      );
      if (!dup) found.push(next);
    }
  }

  pageImages.push(...found);
}

function showWorkspace(hasDoc) {
  emptyState.hidden = hasDoc;
  stage.hidden = !hasDoc;
  updatePageButtons();
}

function updatePageButtons() {
  const has = pages.length > 0;
  rotateBtn.disabled = !has;
  duplicateBtn.disabled = !has;
  deleteBtn.disabled = pages.length < 2;
  downloadBtn.disabled = !has;
}

function showPassword(show) {
  passwordBar.hidden = !show;
  if (show) passwordInput.focus();
}

async function scale1Viewport(meta) {
  const page = await pdfDoc.getPage(meta.sourceIndex + 1);
  const rotation = ((page.rotate || 0) + meta.rotation) % 360;
  return page.getViewport({ scale: 1, rotation });
}

function visualToSource(vp, x, y) {
  const [sx, sy] = vp.convertToPdfPoint(x, vp.height - y);
  return { x: sx, y: sy };
}

function sourceToVisual(vp, x, y) {
  const [vx, vy] = vp.convertToViewportPoint(x, y);
  return { x: vx, y: vp.height - vy };
}

function overlayToVisual(ox, oy) {
  const scale = currentViewport.scale;
  return {
    x: ox / scale,
    y: (currentViewport.height - oy) / scale,
  };
}

function visualToOverlay(x, y) {
  const scale = currentViewport.scale;
  return {
    x: x * scale,
    y: currentViewport.height - y * scale,
  };
}

function pointerVisual(event) {
  const rect = overlay.getBoundingClientRect();
  return overlayToVisual(event.clientX - rect.left, event.clientY - rect.top);
}

function clearDocument() {
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch (err) {
      /* ignore */
    }
    renderTask = null;
  }
  clearUrlCache();
  thumbCache.clear();
  pdfDoc = null;
  pages = [];
  marks = [];
  runs = [];
  pageImages = [];
  activePage = 0;
  selectedMarkId = null;
  selectedPageImageId = null;
  currentViewport = null;
  fileBytes = null;
  thumbs.innerHTML = '';
  overlay.innerHTML = '';
  renderGen += 1;
  thumbGen += 1;
  undoStack.length = 0;
  redoStack.length = 0;
  textSessionRecorded = false;
  fontCache.forEach((info) => {
    if (info.face) document.fonts.delete(info.face);
  });
  fontCache.clear();
  pdfFontBytes.clear();
  updateHistoryButtons();
  showWorkspace(false);
}

async function loadDocument(bytes, password, name, options = {}) {
  setStatus('Loading PDF…', 'processing');
  try {
    const data = cloneBytes(bytes);
    const doc = await pdfjsLib.getDocument({
      data,
      password: password || undefined,
      standardFontDataUrl: new URL('../lib/standard_fonts/', window.location.href).href,
      useSystemFonts: false,
    }).promise;
    clearDocument();
    pdfDoc = doc;
    fileBytes = cloneBytes(bytes);
    pdfPassword = password || '';
    fileName = name || 'document.pdf';
    docName.textContent = fileName;
    pending = { bytes: fileBytes.slice(), name: fileName };
    pages = Array.from({ length: pdfDoc.numPages }, (_, index) => ({
      id: uid(),
      sourceIndex: index,
      rotation: 0,
    }));
    marks = [];
    pageImages = [];
    selectedPageImageId = null;
    activePage = 0;
    await loadPdfFontBytes(fileBytes);
    showPassword(false);
    showWorkspace(true);
    if (!options.preserveEdits) {
      await renderThumbs();
      await renderActive();
      await saveSession();
    }
    setStatus('');
  } catch (err) {
    pending = { bytes: cloneBytes(bytes), name: name || 'document.pdf' };
    if (isPasswordError(err)) {
      showPassword(true);
      setStatus(password ? 'Wrong password — try again' : 'This PDF is password-protected', 'error');
      return;
    }
    console.error(err);
    setStatus('Could not read this PDF', 'error');
  }
}

function fitViewport(page, rotation) {
  const maxW = Math.max(240, canvasWrap.clientWidth - 48);
  const maxH = Math.max(240, canvasWrap.clientHeight - 48);
  const base = page.getViewport({ scale: 1, rotation });
  let scale = Math.min(maxW / base.width, maxH / base.height, 2);
  scale = Math.max(scale, 0.2) * userZoom;
  let viewport = page.getViewport({ scale, rotation });
  const longest = Math.max(viewport.width, viewport.height);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (longest * dpr > MAX_CANVAS_SIDE) {
    scale *= MAX_CANVAS_SIDE / (longest * dpr);
    viewport = page.getViewport({ scale, rotation });
  }
  return viewport;
}

async function renderActive() {
  if (!pdfDoc || !pages[activePage]) return;
  const gen = ++renderGen;
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch (err) {
      /* ignore */
    }
    renderTask = null;
  }

  const meta = pages[activePage];
  const page = await pdfDoc.getPage(meta.sourceIndex + 1);
  if (gen !== renderGen) return;
  const rotation = ((page.rotate || 0) + meta.rotation) % 360;
  const viewport = fitViewport(page, rotation);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvasCtx = pageCanvas.getContext('2d');
  pageCanvas.width = Math.floor(viewport.width * dpr);
  pageCanvas.height = Math.floor(viewport.height * dpr);
  pageCanvas.style.width = `${viewport.width}px`;
  pageCanvas.style.height = `${viewport.height}px`;
  pageFrame.style.width = `${viewport.width}px`;
  pageFrame.style.height = `${viewport.height}px`;
  overlay.style.width = `${viewport.width}px`;
  overlay.style.height = `${viewport.height}px`;

  const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null;
  renderTask = page.render({ canvasContext: canvasCtx, viewport, transform });
  try {
    await renderTask.promise;
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') return;
    throw err;
  }
  if (gen !== renderGen) return;
  currentViewport = viewport;
  await ensureRuns(meta);
  if (gen !== renderGen) return;
  await ensurePageImages(meta);
  if (gen !== renderGen) return;
  paintMarks();
}

async function ensureThumb(meta) {
  const page = await pdfDoc.getPage(meta.sourceIndex + 1);
  const rotation = ((page.rotate || 0) + meta.rotation) % 360;
  const key = `${meta.sourceIndex}:${rotation}`;
  if (thumbCache.has(key)) return thumbCache.get(key);
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: 120 / base.width, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({
    canvasContext: canvas.getContext('2d'),
    viewport,
  }).promise;
  thumbCache.set(key, canvas);
  return canvas;
}

function renderThumbs() {
  const gen = ++thumbGen;
  thumbs.innerHTML = '';
  pages.forEach((meta, index) => {
    const li = document.createElement('li');
    li.className = 'thumb';
    li.classList.toggle('active', index === activePage);
    li.draggable = true;
    li.dataset.id = String(meta.id);
    li.dataset.index = String(index);

    const canvas = document.createElement('canvas');
    canvas.className = 'thumb-canvas';
    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.textContent = `Page ${index + 1}`;
    li.appendChild(canvas);
    li.appendChild(label);

    li.addEventListener('click', () => {
      if (activePage === index) return;
      activePage = index;
      selectedMarkId = null;
      updateThumbSelection();
      renderActive();
    });
    li.addEventListener('dragstart', () => {
      dragSrcId = meta.id;
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      dragSrcId = null;
      li.classList.remove('dragging');
    });
    li.addEventListener('dragover', (event) => {
      event.preventDefault();
      li.classList.add('drag-over');
    });
    li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
    li.addEventListener('drop', (event) => {
      event.preventDefault();
      li.classList.remove('drag-over');
      if (!dragSrcId || dragSrcId === meta.id) return;
      const from = pages.findIndex((page) => page.id === dragSrcId);
      const to = pages.findIndex((page) => page.id === meta.id);
      movePage(from, to);
    });

    thumbs.appendChild(li);
    paintThumb(meta, canvas, gen);
  });
}

function updateThumbSelection() {
  thumbs.querySelectorAll('.thumb').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.index) === activePage);
  });
}

async function paintThumb(meta, canvas, gen) {
  try {
    const src = await ensureThumb(meta);
    if (gen !== thumbGen) return;
    canvas.width = src.width;
    canvas.height = src.height;
    canvas.getContext('2d').drawImage(src, 0, 0);
  } catch (err) {
    console.warn('Thumbnail failed', err);
  }
}

function remapIndex(index, from, to) {
  if (index === from) return to;
  if (from < to && index > from && index <= to) return index - 1;
  if (to < from && index >= to && index < from) return index + 1;
  return index;
}

function movePage(from, to) {
  if (from < 0 || to < 0 || from === to) return;
  pushHistory();
  const [page] = pages.splice(from, 1);
  pages.splice(to, 0, page);
  marks.forEach((mark) => {
    mark.pageIndex = remapIndex(mark.pageIndex, from, to);
  });
  activePage = remapIndex(activePage, from, to);
  renderThumbs();
}

async function rotateActive() {
  const meta = pages[activePage];
  if (!meta) return;
  const oldVp = await scale1Viewport(meta);
  pushHistory();
  meta.rotation = (meta.rotation + 90) % 360;
  const newVp = await scale1Viewport(meta);
  marks.forEach((mark) => {
    if (mark.pageIndex !== activePage) return;
    const src = visualToSource(oldVp, mark.x, mark.y);
    const vis = sourceToVisual(newVp, src.x, src.y);
    mark.x = vis.x;
    mark.y = vis.y;
    mark.angle = ((mark.angle || 0) + 90) % 360;
  });
  pageImages.forEach((img) => {
    if (img.pageId !== meta.id) return;
    const src = visualToSource(oldVp, img.x, img.y);
    const vis = sourceToVisual(newVp, src.x, src.y);
    img.x = vis.x;
    img.y = vis.y;
    img.angle = ((img.angle || 0) + 90) % 360;
    const oSrc = visualToSource(oldVp, img.originX, img.originY);
    const oVis = sourceToVisual(newVp, oSrc.x, oSrc.y);
    img.originX = oVis.x;
    img.originY = oVis.y;
    img.originAngle = ((img.originAngle || 0) + 90) % 360;
    const swapped = img.width;
    img.width = img.height;
    img.height = swapped;
    const oSwap = img.originWidth;
    img.originWidth = img.originHeight;
    img.originHeight = oSwap;
  });
  renderThumbs();
  await renderActive();
}

function cloneMark(mark, pageIndex) {
  return {
    ...mark,
    id: uid(),
    pageIndex,
    bytes: mark.bytes ? mark.bytes.slice() : undefined,
  };
}

async function duplicateActive() {
  const index = activePage;
  const src = pages[index];
  if (!src) return;
  await ensureRuns(src);
  await ensurePageImages(src);
  pushHistory();
  const newPage = {
    id: uid(),
    sourceIndex: src.sourceIndex,
    rotation: src.rotation,
  };
  runs.push(
    ...runs
      .filter((run) => run.pageId === src.id)
      .map((run) => ({ ...run, id: uid(), pageId: newPage.id }))
  );
  pageImages.push(
    ...pageImages
      .filter((img) => img.pageId === src.id)
      .map((img) => ({
        ...img,
        id: uid(),
        pageId: newPage.id,
        bytes: img.bytes ? img.bytes.slice() : undefined,
      }))
  );
  pages.splice(index + 1, 0, newPage);
  marks.forEach((mark) => {
    if (mark.pageIndex > index) mark.pageIndex += 1;
  });
  const clones = marks
    .filter((mark) => mark.pageIndex === index)
    .map((mark) => cloneMark(mark, index + 1));
  marks.push(...clones);
  activePage = index + 1;
  selectedMarkId = null;
  selectedPageImageId = null;
  updatePageButtons();
  renderThumbs();
  renderActive();
}

function deleteActive() {
  if (pages.length < 2) {
    setStatus('A PDF needs at least one page', 'error');
    return;
  }
  pushHistory();
  const index = activePage;
  const removedPageId = pages[index].id;
  runs = runs.filter((run) => run.pageId !== removedPageId);
  pageImages
    .filter((img) => img.pageId === removedPageId)
    .forEach((img) => revokeMarkUrl(img.id));
  pageImages = pageImages.filter((img) => img.pageId !== removedPageId);
  const removed = new Set(
    marks.filter((mark) => mark.pageIndex === index).map((mark) => mark.id)
  );
  removed.forEach(revokeMarkUrl);
  pages.splice(index, 1);
  marks = marks
    .filter((mark) => mark.pageIndex !== index)
    .map((mark) =>
      mark.pageIndex > index ? { ...mark, pageIndex: mark.pageIndex - 1 } : mark
    );
  activePage = Math.min(index, pages.length - 1);
  selectedMarkId = null;
  selectedPageImageId = null;
  updatePageButtons();
  renderThumbs();
  renderActive();
}

function layoutMark(el, mark) {
  if (!currentViewport) return;
  const angle = mark.angle || 0;
  if (mark.type === 'text') {
    const text = el.querySelector('.mark-text');
    const origin = visualToOverlay(mark.x, mark.y);
    const size = mark.fontSize * currentViewport.scale;
    text.style.left = `${origin.x}px`;
    text.style.top = `${origin.y - size}px`;
    text.style.fontSize = `${size}px`;
    text.style.fontFamily = mark.cssFamily || 'Helvetica, Arial, sans-serif';
    text.style.fontWeight = mark.fontWeight || '400';
    text.style.fontStyle = mark.fontStyle || 'normal';
    text.style.color = mark.color || '#3a2a4a';
    text.style.textDecoration = mark.strike ? 'line-through' : 'none';
    text.style.transformOrigin = `0 ${size}px`;
    text.style.transform = `rotate(${angle}deg)`;
    const remove = el.querySelector('.mark-remove');
    const grip = el.querySelector('.mark-grip');
    if (remove) {
      remove.style.left = `${origin.x + size}px`;
      remove.style.top = `${origin.y - size - 8}px`;
    }
    if (grip) {
      grip.style.left = `${origin.x - 18}px`;
      grip.style.top = `${origin.y - size}px`;
    }
    return;
  }

  const box = el.querySelector('.mark-box');
  if (mark.type === 'image') {
    layoutImageBox(box, mark);
    return;
  }
  const width = mark.width * currentViewport.scale;
  const height = mark.height * currentViewport.scale;
  const origin = visualToOverlay(mark.x, mark.y);
  box.style.left = `${origin.x}px`;
  box.style.top = `${origin.y - height}px`;
  box.style.width = `${width}px`;
  box.style.height = `${height}px`;
  box.style.transformOrigin = '0 100%';
  box.style.transform = `rotate(${angle}deg)`;
}

function selectMark(id) {
  selectedMarkId = id;
  selectedRunId = null;
  selectedPageImageId = null;
  overlay.querySelectorAll('.mark').forEach((el) => {
    el.classList.toggle('selected', Number(el.dataset.id) === id);
  });
  overlay.querySelectorAll('.page-image').forEach((el) => {
    el.classList.remove('selected');
  });
  syncStyleToolbar();
}

function selectPageImage(id) {
  selectedPageImageId = id;
  selectedMarkId = null;
  selectedRunId = null;
  overlay.querySelectorAll('.mark').forEach((el) => el.classList.remove('selected'));
  overlay.querySelectorAll('.page-image').forEach((el) => {
    el.classList.toggle('selected', Number(el.dataset.id) === id);
  });
  syncStyleToolbar();
}

function removePageImage(id, record = true) {
  const img = pageImages.find((item) => item.id === id);
  if (!img || applyingHistory) return;
  if (record) pushHistory();
  img.deleted = true;
  img.width = img.originWidth;
  img.height = img.originHeight;
  img.x = img.originX;
  img.y = img.originY;
  img.angle = img.originAngle;
  if (selectedPageImageId === id) selectedPageImageId = null;
  paintMarks();
}

function layoutPageImage(el, img) {
  if (!currentViewport) return;
  const changed = pageImageChanged(img);
  el.classList.toggle('changed', changed);
  el.classList.toggle('deleted', !!img.deleted);
  const box = el.querySelector('.page-image-box');
  layoutImageBox(box, img);
  const picture = el.querySelector('.page-image-preview');
  if (picture) picture.classList.toggle('ghost', !changed || !!img.deleted);

  let cover = el.querySelector('.page-image-cover');
  if (changed) {
    if (!cover) {
      cover = document.createElement('div');
      cover.className = 'page-image-cover';
      el.prepend(cover);
    }
    const oW = img.originWidth * currentViewport.scale;
    const oH = img.originHeight * currentViewport.scale;
    const oOrigin = visualToOverlay(img.originX, img.originY);
    const oAngle = img.originAngle || 0;
    cover.style.left = `${oOrigin.x}px`;
    cover.style.top = `${oOrigin.y - oH}px`;
    cover.style.width = `${oW}px`;
    cover.style.height = `${oH}px`;
    cover.style.transformOrigin = '0 100%';
    cover.style.transform = Math.abs(oAngle) > 0.4 ? `rotate(${oAngle}deg)` : 'none';
  } else {
    cover?.remove();
  }
}

function renderPageImage(img) {
  const el = document.createElement('div');
  el.className = 'page-image';
  el.classList.toggle('selected', img.id === selectedPageImageId);
  el.classList.toggle('changed', pageImageChanged(img));
  el.classList.toggle('deleted', !!img.deleted);
  el.dataset.id = String(img.id);
  el.title =
    'Drag to move · corners resize · top handle rotates around center · Delete removes';

  const box = document.createElement('div');
  box.className = 'page-image-box';
  if (!img.deleted) {
    const picture = document.createElement('img');
    picture.alt = '';
    picture.src = markUrl(img);
    picture.className = 'page-image-preview';
    picture.classList.toggle('ghost', !pageImageChanged(img));
    box.appendChild(picture);
    ['nw', 'ne', 'sw', 'se'].forEach((corner) => {
      const scale = document.createElement('button');
      scale.type = 'button';
      scale.className = 'mark-scale';
      scale.dataset.corner = corner;
      scale.title = 'Drag to resize. Scroll to zoom.';
      box.appendChild(scale);
      scale.addEventListener('pointerdown', (event) => {
        if (!isPrimaryPointer(event)) return;
        event.preventDefault();
        event.stopPropagation();
        selectPageImage(img.id);
        beginScale(event, img, 'pageImage');
      });
    });
    const rotate = document.createElement('button');
    rotate.type = 'button';
    rotate.className = 'mark-rotate';
    rotate.title =
      'Drag to rotate around center · any angle · snaps near 45°/90°/180° · Shift locks';
    box.appendChild(rotate);
    rotate.addEventListener('pointerdown', (event) => {
      if (!isPrimaryPointer(event)) return;
      event.preventDefault();
      event.stopPropagation();
      selectPageImage(img.id);
      beginRotate(event, img, 'pageImage');
    });
  }
  el.appendChild(box);

  box.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.mark-scale') || event.target.closest('.mark-rotate')) return;
    if (!isPrimaryPointer(event)) return;
    event.preventDefault();
    event.stopPropagation();
    hideImageContextMenu();
    selectPageImage(img.id);
    const pt = pointerVisual(event);
    if (!img.deleted && nearCorner(img, pt)) beginScale(event, img, 'pageImage');
    else beginMove(event, img, 'pageImage');
  });
  bindImageContextMenu(box, () => pageImages.find((item) => item.id === img.id) || img);

  layoutPageImage(el, img);
  return el;
}

function removeMark(id, record = true) {
  if (applyingHistory) return;
  if (!marks.some((mark) => mark.id === id)) return;
  if (record) pushHistory();
  revokeMarkUrl(id);
  marks = marks.filter((mark) => mark.id !== id);
  if (selectedMarkId === id) selectedMarkId = null;
  paintMarks();
}

/** Clear existing PDF text (cover original glyphs). */
function removeRun(run, record = true) {
  if (applyingHistory || !run) return;
  if (record) pushHistory();
  run.text = '';
  // paintMarks destroys the focused label; blur must not restore the old string.
  paintMarks();
}

function paintMarks() {
  overlay.innerHTML = '';
  if (!currentViewport) return;
  const meta = pages[activePage];
  if (meta) {
    pageImages
      .filter((img) => img.pageId === meta.id)
      .forEach((img) => overlay.appendChild(renderPageImage(img)));
    runs
      .filter((run) => run.pageId === meta.id)
      .forEach((run) => overlay.appendChild(renderRun(run)));
  }
  marks.forEach((mark) => {
    if (mark.pageIndex !== activePage) return;
    overlay.appendChild(renderMark(mark));
  });
}

function measureContext() {
  if (!measureCanvas) measureCanvas = document.createElement('canvas');
  return measureCanvas.getContext('2d');
}

function cssFamilyFor(fontName, fallback) {
  const name = fontName || '';
  const generic = String(fallback || '').toLowerCase();
  if (/courier|mono/i.test(name) || generic === 'monospace') {
    return '"Courier New", Courier, monospace';
  }
  if (/times|serif/i.test(name) || generic === 'serif') {
    return '"Times New Roman", Times, serif';
  }
  if (/helvetica|arial|sans/i.test(name) || generic === 'sans-serif') {
    return 'Helvetica, Arial, sans-serif';
  }
  if (/symbol/i.test(name)) return 'Symbol, serif';
  if (fallback) return fallback;
  return 'Helvetica, Arial, sans-serif';
}

function standardFontFor(loadedName, bold, italic) {
  const name = loadedName || '';
  const table = [
    ['Helvetica-BoldOblique', 'HelveticaBoldOblique'],
    ['Helvetica-Bold', 'HelveticaBold'],
    ['Helvetica-Oblique', 'HelveticaOblique'],
    ['Helvetica', 'Helvetica'],
    ['Times-BoldItalic', 'TimesBoldItalic'],
    ['Times-Bold', 'TimesBold'],
    ['Times-Italic', 'TimesItalic'],
    ['Times-Roman', 'TimesRoman'],
    ['Times', 'TimesRoman'],
    ['Courier-BoldOblique', 'CourierBoldOblique'],
    ['Courier-Bold', 'CourierBold'],
    ['Courier-Oblique', 'CourierOblique'],
    ['Courier', 'Courier'],
  ];
  let standard = 'Helvetica';
  for (const [needle, value] of table) {
    if (name === needle || name.startsWith(`${needle}-`) || name.startsWith(`${needle}+`)) {
      standard = value;
      break;
    }
  }
  if (standard === 'Helvetica' && bold && italic) return 'HelveticaBoldOblique';
  if (standard === 'Helvetica' && bold) return 'HelveticaBold';
  if (standard === 'Helvetica' && italic) return 'HelveticaOblique';
  if (standard === 'TimesRoman' && bold && italic) return 'TimesBoldItalic';
  if (standard === 'TimesRoman' && bold) return 'TimesBold';
  if (standard === 'TimesRoman' && italic) return 'TimesItalic';
  if (standard === 'Courier' && bold && italic) return 'CourierBoldOblique';
  if (standard === 'Courier' && bold) return 'CourierBold';
  if (standard === 'Courier' && italic) return 'CourierOblique';
  return standard;
}

async function describeFont(page, fontName, style) {
  if (fontCache.has(fontName)) return fontCache.get(fontName);
  let loadedName = '';
  let baseName = '';
  let bold = false;
  let italic = false;
  let bytes = null;
  try {
    const font = page.commonObjs.get(fontName);
    loadedName = font.loadedName || '';
    baseName = font.name || '';
    bold = !!font.bold || /bold/i.test(baseName);
    italic = !!font.italic || /oblique|italic/i.test(baseName);
    if (font.data && font.data.length) bytes = new Uint8Array(font.data);
  } catch (err) {
    loadedName = '';
  }
  if (!bytes?.length) bytes = findPdfFontBytes(baseName, loadedName, fontName);
  const fallbackFamily = cssFamilyFor(baseName, style?.fontFamily);
  let cssFamily = fallbackFamily;
  let face = null;
  let faceLocked = false;
  const already = loadedName
    ? [...document.fonts].find(
        (item) => item.family.replace(/"/g, '') === loadedName && item.status === 'loaded'
      )
    : null;
  if (already || bytes) {
    try {
      if (already) {
        face = already;
      } else {
        // Face already encodes bold/italic; register as normal weight to avoid double-bold.
        face = new FontFace(loadedName || `Alanni${fontName}`, bytes, {
          weight: '400',
          style: 'normal',
        });
        await face.load();
        document.fonts.add(face);
      }
      cssFamily = `"${face.family.replace(/"/g, '')}", ${fallbackFamily}`;
      faceLocked = true;
    } catch (err) {
      face = null;
      cssFamily = fallbackFamily;
      faceLocked = false;
    }
  }
  const info = {
    cssFamily,
    baseName,
    standard: standardFontFor(baseName, bold, italic),
    // When a PDF FontFace is used, weight/style stay normal — the face is already bold/italic.
    fontWeight: faceLocked ? '400' : bold ? '700' : '400',
    fontStyle: faceLocked ? 'normal' : italic ? 'italic' : 'normal',
    faceLocked,
    bytes,
    face,
  };
  fontCache.set(fontName, info);
  return info;
}

function channelByte(value, scale01) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const raw = scale01 ? n * 255 : n;
  return Math.max(0, Math.min(255, Math.round(raw)));
}

function textColor(values) {
  const list = Array.isArray(values) ? values.filter((v) => Number.isFinite(Number(v))) : [];
  // pdf.js may give 0–1 or 0–255 depending on the operator path
  const scale01 = list.length > 0 && list.every((v) => Number(v) >= 0 && Number(v) <= 1);
  let r = 0;
  let g = 0;
  let b = 0;
  if (list.length >= 3) {
    r = channelByte(list[0], scale01);
    g = channelByte(list[1], scale01);
    b = channelByte(list[2], scale01);
  } else if (list.length === 1) {
    r = g = b = channelByte(list[0], scale01);
  }
  return { css: `rgb(${r}, ${g}, ${b})`, rgb: [r / 255, g / 255, b / 255] };
}

function colorLuminance(rgb01) {
  const [r, g, b] = rgb01 || [0, 0, 0];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function glyphText(arg) {
  const list = Array.isArray(arg?.[0]) ? arg[0] : Array.isArray(arg) ? arg : [];
  let text = '';
  list.forEach((glyph) => {
    if (typeof glyph === 'string') text += glyph;
    else if (glyph && typeof glyph === 'object' && glyph.unicode) text += glyph.unicode;
  });
  return text;
}

function normalizeShowText(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function textShows(page) {
  const op = await page.getOperatorList();
  // Prefer pdf.js OPS ids when present; fall back to the 3.11 numeric codes.
  const OPS = pdfjsLib.OPS || {};
  const FILL_RGB = OPS.setFillRGBColor ?? 59;
  const FILL_GRAY = OPS.setFillGray ?? 57;
  const FILL_CMYK = OPS.setFillCMYKColor ?? 61;
  const SET_FONT = OPS.setFont ?? 37;
  const SHOW = new Set([
    OPS.showText ?? 44,
    OPS.showSpacedText ?? 45,
    OPS.nextLineShowText ?? 46,
    OPS.nextLineSetSpacingShowText ?? 47,
  ]);
  let color = [0, 0, 0];
  let fontName = '';
  const shows = [];
  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const arg = op.argsArray[i];
    if (fn === FILL_RGB && arg) {
      color = [arg[0], arg[1], arg[2]];
    } else if (fn === FILL_GRAY && arg) {
      const g = arg[0];
      color = [g, g, g];
    } else if (fn === FILL_CMYK && arg) {
      const [c, m, y, k] = arg;
      color = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
    } else if (fn === SET_FONT && arg) {
      fontName = arg[0];
    } else if (SHOW.has(fn)) {
      const text = glyphText(arg);
      if (normalizeShowText(text)) {
        shows.push({
          text,
          key: normalizeShowText(text),
          color: color.slice(),
          fontName,
        });
      }
    }
  }
  return shows;
}

function matchShow(shows, showIndex, itemText) {
  const key = normalizeShowText(itemText);
  if (!key) return { show: null, nextIndex: showIndex };
  let show = shows[showIndex];
  if (show && show.key === key) return { show, nextIndex: showIndex + 1 };
  const window = shows.slice(showIndex, showIndex + 12);
  let found = window.findIndex((entry) => entry.key === key);
  if (found < 0) {
    found = window.findIndex(
      (entry) =>
        key.startsWith(entry.key) ||
        entry.key.startsWith(key) ||
        key.includes(entry.key) ||
        entry.key.includes(key)
    );
  }
  if (found >= 0) {
    return { show: window[found], nextIndex: showIndex + found + 1 };
  }
  // Last resort: search a bit behind (joined/split runs can desync the cursor)
  const back = shows.slice(Math.max(0, showIndex - 6), showIndex + 24);
  const backFound = back.find((entry) => entry.key === key);
  if (backFound) {
    const absolute = shows.indexOf(backFound);
    return { show: backFound, nextIndex: absolute >= 0 ? absolute + 1 : showIndex };
  }
  return { show: null, nextIndex: showIndex };
}

async function ensureRuns(meta) {
  if (!meta || runs.some((run) => run.pageId === meta.id)) return;
  const page = await pdfDoc.getPage(meta.sourceIndex + 1);
  const content = await page.getTextContent();
  const shows = await textShows(page);
  let showIndex = 0;
  for (const item of content.items) {
    if (!item.str || !String(item.str).trim()) continue;
    const matched = matchShow(shows, showIndex, item.str);
    const show = matched.show;
    showIndex = matched.nextIndex;
    const fontName = show?.fontName || item.fontName;
    const style = content.styles[fontName] || content.styles[item.fontName];
    const info = await describeFont(page, fontName, style);
    const color = textColor(show?.color ?? [0, 0, 0]);
    const transform = item.transform;
    const fontSize = Math.hypot(transform[2], transform[3]) || item.height || 12;
    const length = Math.hypot(transform[0], transform[1]) || 1;
    const ascentRatio =
      typeof style?.ascent === 'number' && style.ascent > 0.2 && style.ascent < 1.5
        ? style.ascent
        : 0.8;
    const next = {
      id: uid(),
      pageId: meta.id,
      text: item.str,
      original: item.str,
      pdfX: transform[4],
      pdfY: transform[5],
      originX: transform[4],
      originY: transform[5],
      pdfWidth: item.width,
      originWidth: item.width,
      fontSize,
      originSize: fontSize,
      ascentRatio,
      dirX: transform[0] / length,
      dirY: transform[1] / length,
      fontName,
      baseName: info.baseName || '',
      cssFamily: info.cssFamily,
      fontWeight: info.fontWeight,
      fontStyle: info.fontStyle,
      faceLocked: !!info.faceLocked,
      originFaceLocked: !!info.faceLocked,
      originCssFamily: info.cssFamily,
      originStandard: info.standard,
      originBaseName: info.baseName || '',
      originWeight: info.fontWeight,
      originStyle: info.fontStyle,
      originColor: color.css,
      standard: info.standard,
      color: color.css,
      colorRgb: color.rgb,
      strike: false,
      userFamily: null,
      scaleX: 1,
    };
    const prev = runs.length && runs[runs.length - 1].pageId === meta.id ? runs[runs.length - 1] : null;
    if (prev && canJoinRuns(prev, next)) joinRuns(prev, next);
    else runs.push(next);
  }
}

function canJoinRuns(prev, next) {
  if (prev.fontName !== next.fontName || prev.color !== next.color) return false;
  if (Math.abs(prev.fontSize - next.fontSize) > 0.4) return false;
  if (Math.abs(prev.dirX - next.dirX) > 0.02 || Math.abs(prev.dirY - next.dirY) > 0.02) return false;
  if (Math.abs(prev.pdfY - next.pdfY) > prev.fontSize * 0.35) return false;
  const prevEnd = prev.pdfX + prev.dirX * prev.pdfWidth;
  const gap = (next.pdfX - prevEnd) * prev.dirX + (next.pdfY - (prev.pdfY + prev.dirY * prev.pdfWidth)) * prev.dirY;
  return gap > -prev.fontSize * 0.15 && gap < prev.fontSize * 1.25;
}

function joinRuns(prev, next) {
  const prevEnd = prev.pdfX + prev.dirX * prev.pdfWidth;
  const gap = (next.pdfX - prevEnd) * prev.dirX + (next.pdfY - (prev.pdfY + prev.dirY * prev.pdfWidth)) * prev.dirY;
  const spacer = gap > prev.fontSize * 0.12 ? ' ' : '';
  prev.text += spacer + next.text;
  prev.original += spacer + next.original;
  const advance = Math.max(0, gap) + (next.originWidth ?? next.pdfWidth);
  prev.originWidth = (prev.originWidth ?? prev.pdfWidth) + advance;
  prev.pdfWidth += Math.max(0, gap) + next.pdfWidth;
}

function layoutRun(el, run) {
  const [vx, vy] = currentViewport.convertToViewportPoint(run.pdfX, run.pdfY);
  const end = currentViewport.convertToViewportPoint(
    run.pdfX + run.dirX * run.pdfWidth,
    run.pdfY + run.dirY * run.pdfWidth
  );
  const size = run.fontSize * currentViewport.scale;
  const angle = (Math.atan2(end[1] - vy, end[0] - vx) * 180) / Math.PI;
  const ascentRatio =
    typeof run.ascentRatio === 'number' && run.ascentRatio > 0.2 && run.ascentRatio < 1.5
      ? run.ascentRatio
      : 0.8;
  // Match pdf.js text-layer metrics instead of the browser's FontFace bounding box,
  // which often makes edited text look larger than the canvas glyphs underneath.
  const ascent = size * ascentRatio;
  const descent = size * Math.max(0.18, 1.05 - ascentRatio);
  const pad = Math.max(1, size * 0.06);
  const lockedFace = !!(run.faceLocked && !run.userFamily);
  const weight = lockedFace ? '400' : run.fontWeight || '400';
  const style = lockedFace ? 'normal' : run.fontStyle || 'normal';
  const family = run.cssFamily || 'Helvetica, Arial, sans-serif';
  const ctx = measureContext();
  ctx.font = `${style} ${weight} ${size}px ${family}`;
  el.style.left = `${vx}px`;
  el.style.fontSize = `${size}px`;
  el.style.fontFamily = family;
  el.style.fontWeight = weight;
  el.style.fontStyle = style;
  el.style.textDecoration = run.strike ? 'line-through' : 'none';
  el.style.fontKerning = 'none';
  el.style.fontVariantLigatures = 'none';
  el.style.letterSpacing = '0';
  el.style.caretColor = run.color || '#222';
  // Plate lives on .run-cover only — a background on the editable reads as a new text box.
  el.style.background = 'transparent';
  if (runChanged(run)) {
    run.coverRgb = coverColorFor(run).rgb;
    el.style.color = runPlainText(run.text) ? run.color || '#111' : 'transparent';
  } else {
    el.style.color = 'transparent';
  }
  el.style.top = `${vy - ascent - pad}px`;
  el.style.paddingTop = `${pad}px`;
  el.style.height = `${ascent + descent + pad * 2}px`;
  el.style.paddingBottom = `${pad}px`;
  const originWidthPx = Math.max(8, (run.originWidth ?? run.pdfWidth) * currentViewport.scale);
  el.style.minWidth = `${originWidthPx}px`;
  el.style.transformOrigin = `${0}px ${ascent + pad}px`;
  const transforms = [];
  const plain = runPlainText(run.text);
  if (runChanged(run) && plain) {
    const natural = Math.max(1, ctx.measureText(plain).width);
    const origLen = Math.max(1, runPlainText(run.original).length);
    const lenRatio = plain.length / origLen;
    // Stretch/shrink mildly to the original advance so edits keep the same visual size.
    if (lenRatio <= 1.2 && natural > 0) {
      const sx = originWidthPx / natural;
      if (sx > 0.82 && sx < 1.28) {
        run.scaleX = sx;
        transforms.push(`scaleX(${sx})`);
      } else {
        run.scaleX = 1;
      }
    } else {
      run.scaleX = 1;
    }
  } else {
    run.scaleX = 1;
  }
  if (Math.abs(angle) > 0.4) transforms.push(`rotate(${angle}deg)`);
  el.style.transform = transforms.length ? transforms.join(' ') : 'none';
  const originX = run.originX ?? run.pdfX;
  const originY = run.originY ?? run.pdfY;
  el.classList.toggle(
    'moved',
    Math.abs(run.pdfX - originX) > 0.4 || Math.abs(run.pdfY - originY) > 0.4
  );
  placeRunCover(run);
}

function samplePageRgb(cssX, cssY) {
  if (!pageCanvas || !currentViewport) return null;
  const dpr = pageCanvas.width / Math.max(1, currentViewport.width);
  const x = Math.max(0, Math.min(pageCanvas.width - 1, Math.floor(cssX * dpr)));
  const y = Math.max(0, Math.min(pageCanvas.height - 1, Math.floor(cssY * dpr)));
  try {
    const data = pageCanvas.getContext('2d').getImageData(x, y, 1, 1).data;
    return [data[0] / 255, data[1] / 255, data[2] / 255];
  } catch (err) {
    return null;
  }
}

function coverColorFor(run) {
  const textRgb = run.colorRgb || [0, 0, 0];
  if (colorLuminance(textRgb) <= 0.82) {
    return { css: '#ffffff', rgb: [1, 1, 1] };
  }
  // Near-white text sits on a dark/colored plate — a white cover would erase it.
  if (currentViewport) {
    const originX = run.originX ?? run.pdfX;
    const originY = run.originY ?? run.pdfY;
    const [vx, vy] = currentViewport.convertToViewportPoint(originX, originY);
    const size = (run.originSize ?? run.fontSize) * currentViewport.scale;
    const samples = [
      samplePageRgb(vx - 5, vy + size * 0.28),
      samplePageRgb(vx + 3, vy + size * 0.4),
      samplePageRgb(vx - 8, vy - size * 0.05),
    ].filter(Boolean);
    if (samples.length) {
      const avg = [0, 0, 0];
      samples.forEach((s) => {
        avg[0] += s[0];
        avg[1] += s[1];
        avg[2] += s[2];
      });
      const n = samples.length;
      let rgb01 = [avg[0] / n, avg[1] / n, avg[2] / n];
      if (colorLuminance(rgb01) > 0.85) {
        rgb01 = [74 / 255, 32 / 255, 96 / 255];
      }
      const [r, g, b] = rgb01.map((v) => Math.round(v * 255));
      return { css: `rgb(${r}, ${g}, ${b})`, rgb: rgb01 };
    }
  }
  if (run.coverRgb) {
    const [r, g, b] = run.coverRgb.map((v) => Math.round(v * 255));
    return { css: `rgb(${r}, ${g}, ${b})`, rgb: run.coverRgb };
  }
  return { css: 'rgb(74, 32, 96)', rgb: [74 / 255, 32 / 255, 96 / 255] };
}

function placeRunCover(run) {
  if (!overlay || !currentViewport) return;
  let cover = overlay.querySelector(`[data-cover="${run.id}"]`);
  if (!runChanged(run)) {
    cover?.remove();
    return;
  }
  if (!cover) {
    cover = document.createElement('div');
    cover.className = 'run-cover';
    cover.dataset.cover = String(run.id);
    overlay.prepend(cover);
  }
  const plate = coverColorFor(run);
  run.coverRgb = plate.rgb;
  cover.style.background = plate.css;
  const originX = run.originX ?? run.pdfX;
  const originY = run.originY ?? run.pdfY;
  const originSize = run.originSize ?? run.fontSize;
  const originWidth = run.originWidth ?? run.pdfWidth;
  const [vx, vy] = currentViewport.convertToViewportPoint(originX, originY);
  const end = currentViewport.convertToViewportPoint(
    originX + (run.dirX || 1) * originWidth,
    originY + (run.dirY || 0) * originWidth
  );
  const span = Math.hypot(end[0] - vx, end[1] - vy);
  const size = Math.max(originSize, run.fontSize) * currentViewport.scale;
  const lockedFace = !!(run.faceLocked && !run.userFamily);
  const weight = lockedFace ? '400' : run.fontWeight || '400';
  const style = lockedFace ? 'normal' : run.fontStyle || 'normal';
  const family = run.cssFamily || 'Helvetica, Arial, sans-serif';
  const ctx = measureContext();
  ctx.font = `${style} ${weight} ${run.fontSize * currentViewport.scale}px ${family}`;
  const typed = ctx.measureText(run.text || '').width * (run.scaleX || 1);
  const pad = Math.max(3, size * 0.18);
  const ascentRatio =
    typeof run.ascentRatio === 'number' && run.ascentRatio > 0.2 && run.ascentRatio < 1.5
      ? run.ascentRatio
      : 0.8;
  const ascent = size * ascentRatio + pad;
  const descent = size * Math.max(0.22, 1.08 - ascentRatio) + pad;
  const angle = (Math.atan2(end[1] - vy, end[0] - vx) * 180) / Math.PI;
  cover.style.left = `${vx - pad}px`;
  cover.style.top = `${vy - ascent}px`;
  cover.style.width = `${Math.max(span, typed) + pad * 2}px`;
  cover.style.height = `${ascent + descent}px`;
  cover.style.transformOrigin = `${pad}px ${ascent}px`;
  cover.style.transform = Math.abs(angle) > 0.4 ? `rotate(${angle}deg)` : 'none';
}

function renderRun(run) {
  const el = document.createElement('div');
  el.className = 'text-run';
  el.dataset.runId = String(run.id);
  el.title = 'Click to edit, drag to move';
  el.classList.toggle('edited', runChanged(run));
  el.classList.toggle('deleted', runChanged(run) && !runPlainText(run.text));

  const label = document.createElement('div');
  label.className = 'text-run-label';
  label.contentEditable = 'true';
  label.spellcheck = false;
  label.textContent = run.text;

  el.appendChild(label);

  el.addEventListener('pointerdown', (event) => {
    // Placement tools: create text / start highlight instead of dragging the run.
    if (tool === 'text') {
      event.preventDefault();
      createText(event);
      setStatus('');
      return;
    }
    if (tool === 'highlight') {
      event.preventDefault();
      startHighlight(event);
      return;
    }
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startPt = pointerVisual(event);
    const origin = { x: run.pdfX, y: run.pdfY };
    let moved = false;
    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 12) return;
      if (!currentViewport) return;
      if (!moved) {
        moved = true;
        el.dataset.dragged = '1';
        pushHistory();
        label.blur();
      }
      const now = pointerVisual(ev);
      const from = visualToSource(currentViewport, startPt.x, startPt.y);
      const to = visualToSource(currentViewport, now.x, now.y);
      run.pdfX = origin.x + (to.x - from.x);
      run.pdfY = origin.y + (to.y - from.y);
      el.classList.toggle('edited', runChanged(run));
      el.classList.toggle('deleted', runChanged(run) && !runPlainText(run.text));
      layoutRun(el, run);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved) label.focus();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  el.addEventListener('click', (event) => {
    if (el.dataset.dragged !== '1') return;
    event.preventDefault();
    event.stopPropagation();
    el.dataset.dragged = '0';
    label.blur();
  });
  label.addEventListener('focus', () => {
    selectedRunId = run.id;
    selectedMarkId = null;
    selectedPageImageId = null;
    armTextHistory(label);
    syncStyleToolbar();
  });
  label.addEventListener('beforeinput', () => takeTextHistory(label));
  label.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      !runPlainText(label.innerText) &&
      !runPlainText(run.text)
    ) {
      event.preventDefault();
      removeRun(run);
    }
  });
  label.addEventListener('input', () => {
    run.text = runPlainText(label.innerText);
    el.classList.toggle('edited', runChanged(run));
    el.classList.toggle('deleted', runChanged(run) && !runPlainText(run.text));
    layoutRun(el, run);
  });
  label.addEventListener('blur', () => {
    // removeRun → paintMarks tears the node down; ignore that synthetic blur.
    if (!label.isConnected) return;
    textSessionRecorded = false;
    run.text = runPlainText(label.innerText);
    if (label.innerText !== run.text) label.textContent = run.text;
    el.classList.toggle('edited', runChanged(run));
    el.classList.toggle('deleted', runChanged(run) && !runPlainText(run.text));
    layoutRun(el, run);
  });
  layoutRun(el, run);
  return el;
}

function renderMark(mark) {
  const el = document.createElement('div');
  el.className = 'mark';
  el.classList.toggle('selected', mark.id === selectedMarkId);
  el.dataset.id = String(mark.id);

  if (mark.type === 'text') {
    const text = document.createElement('div');
    text.className = 'mark-text';
    text.contentEditable = 'true';
    text.spellcheck = false;
    text.textContent = mark.text;
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'mark-grip';
    grip.title = 'Move';
    grip.textContent = '⠿';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mark-remove';
    remove.title = 'Remove';
    remove.textContent = '×';
    el.appendChild(text);
    el.appendChild(grip);
    el.appendChild(remove);
    text.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      selectMark(mark.id);
    });
    text.addEventListener('focus', () => armTextHistory(text));
    text.addEventListener('beforeinput', () => takeTextHistory(text));
    text.addEventListener('input', () => {
      mark.text = text.innerText.replace(/\u00a0/g, ' ');
    });
    text.addEventListener('blur', () => {
      const recorded = textSessionRecorded;
      textSessionRecorded = false;
      if (!mark.text.trim()) removeMark(mark.id, !recorded);
    });
    grip.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      selectMark(mark.id);
      beginMove(event, mark);
    });
    remove.addEventListener('pointerdown', (event) => event.stopPropagation());
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      removeMark(mark.id);
    });
  } else {
    const box = document.createElement('div');
    box.className = mark.type === 'highlight' ? 'mark-box mark-highlight' : 'mark-box mark-image';
    if (mark.type === 'image') {
      const img = document.createElement('img');
      img.alt = '';
      img.src = markUrl(mark);
      box.appendChild(img);
      ['nw', 'ne', 'sw', 'se'].forEach((corner) => {
        const scale = document.createElement('button');
        scale.type = 'button';
        scale.className = 'mark-scale';
        scale.dataset.corner = corner;
        scale.title = 'Drag to resize. Scroll to zoom.';
        box.appendChild(scale);
        scale.addEventListener('pointerdown', (event) => {
          if (!isPrimaryPointer(event)) return;
          event.preventDefault();
          event.stopPropagation();
          selectMark(mark.id);
          beginScale(event, mark);
        });
      });
      const rotate = document.createElement('button');
      rotate.type = 'button';
      rotate.className = 'mark-rotate';
      rotate.title =
        'Drag to rotate around center · any angle · snaps near 45°/90°/180° · Shift locks';
      box.appendChild(rotate);
      rotate.addEventListener('pointerdown', (event) => {
        if (!isPrimaryPointer(event)) return;
        event.preventDefault();
        event.stopPropagation();
        selectMark(mark.id);
        beginRotate(event, mark);
      });
      bindImageContextMenu(box, () => marks.find((item) => item.id === mark.id) || mark);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mark-remove';
    remove.title = 'Remove';
    remove.textContent = '×';
    box.appendChild(remove);
    el.appendChild(box);
    box.addEventListener('pointerdown', (event) => {
      if (
        event.target.closest('.mark-remove') ||
        event.target.closest('.mark-scale') ||
        event.target.closest('.mark-rotate')
      ) {
        return;
      }
      if (!isPrimaryPointer(event)) return;
      event.preventDefault();
      event.stopPropagation();
      hideImageContextMenu();
      selectMark(mark.id);
      const pt = pointerVisual(event);
      if (mark.type === 'image' && nearCorner(mark, pt)) beginScale(event, mark);
      else beginMove(event, mark);
    });
    remove.addEventListener('pointerdown', (event) => event.stopPropagation());
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      removeMark(mark.id);
    });
  }

  layoutMark(el, mark);
  return el;
}

function beginMove(event, mark, target = 'mark') {
  if (!isPrimaryPointer(event)) return;
  const start = pointerVisual(event);
  interaction = {
    kind: 'move',
    target,
    id: mark.id,
    pointerId: event.pointerId,
    dx: mark.x - start.x,
    dy: mark.y - start.y,
    historyTaken: false,
  };
  event.target.setPointerCapture?.(event.pointerId);
}

function interactiveById(id, target = 'mark') {
  if (target === 'pageImage') {
    return pageImages.find((item) => item.id === id) || null;
  }
  return marks.find((item) => item.id === id) || null;
}

function imageCorners(mark) {
  return [
    { name: 'bl', x: mark.x, y: mark.y },
    { name: 'br', x: mark.x + mark.width, y: mark.y },
    { name: 'tl', x: mark.x, y: mark.y + mark.height },
    { name: 'tr', x: mark.x + mark.width, y: mark.y + mark.height },
  ];
}

function nearCorner(mark, pt) {
  const threshold = 22 / currentViewport.scale;
  return imageCorners(mark).some((corner) => Math.hypot(corner.x - pt.x, corner.y - pt.y) <= threshold);
}

function zoomImage(mark, factor) {
  const width = Math.max(24, mark.width * factor);
  const height = Math.max(24, mark.height * factor);
  const cx = mark.x + mark.width / 2;
  const cy = mark.y + mark.height / 2;
  mark.width = width;
  mark.height = height;
  mark.x = cx - width / 2;
  mark.y = cy - height / 2;
}

function beginScale(event, mark, target = 'mark') {
  if (!isPrimaryPointer(event)) return;
  const pt = pointerVisual(event);
  const corners = imageCorners(mark);
  let closest = corners[0];
  let best = Infinity;
  corners.forEach((corner) => {
    const distance = Math.hypot(corner.x - pt.x, corner.y - pt.y);
    if (distance < best) {
      best = distance;
      closest = corner;
    }
  });
  const oppositeName = { bl: 'tr', br: 'tl', tl: 'br', tr: 'bl' }[closest.name];
  const anchor = corners.find((corner) => corner.name === oppositeName);
  interaction = {
    kind: 'scale',
    target,
    id: mark.id,
    pointerId: event.pointerId,
    anchorX: anchor.x,
    anchorY: anchor.y,
    aspect: mark.width / mark.height || 1,
    historyTaken: false,
  };
  event.target.setPointerCapture?.(event.pointerId);
}

function pointerOverlayAngle(event, cx, cy) {
  const rect = overlay.getBoundingClientRect();
  const center = visualToOverlay(cx, cy);
  const ox = event.clientX - rect.left;
  const oy = event.clientY - rect.top;
  return (Math.atan2(oy - center.y, ox - center.x) * 180) / Math.PI;
}

function beginRotate(event, mark, target = 'mark') {
  if (!isPrimaryPointer(event)) return;
  const center = imageCenterVisual(mark);
  interaction = {
    kind: 'rotate',
    target,
    id: mark.id,
    pointerId: event.pointerId,
    cx: center.x,
    cy: center.y,
    startPointerAngle: pointerOverlayAngle(event, center.x, center.y),
    startAngle: mark.angle || 0,
    historyTaken: false,
  };
  event.target.setPointerCapture?.(event.pointerId);
}

function onPointerMove(event) {
  if (rubber && event.pointerId === rubber.pointerId) {
    const rect = overlay.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const left = Math.min(rubber.x, x);
    const top = Math.min(rubber.y, y);
    rubber.el.style.left = `${left}px`;
    rubber.el.style.top = `${top}px`;
    rubber.el.style.width = `${Math.abs(x - rubber.x)}px`;
    rubber.el.style.height = `${Math.abs(y - rubber.y)}px`;
    return;
  }
  if (!interaction || event.pointerId !== interaction.pointerId || !currentViewport) return;
  const target = interaction.target || 'mark';
  const mark = interactiveById(interaction.id, target);
  if (!mark) return;
  if (!interaction.historyTaken) {
    pushHistory();
    interaction.historyTaken = true;
  }
  if (interaction.kind === 'rotate') {
    const pointerAngle = pointerOverlayAngle(event, interaction.cx, interaction.cy);
    const raw = interaction.startAngle + (pointerAngle - interaction.startPointerAngle);
    const next = snapImageAngle(raw, event.shiftKey);
    applyImageAngleAtCenter(mark, next, interaction.cx, interaction.cy);
    const el = overlay.querySelector(`[data-id="${mark.id}"]`);
    if (!el) return;
    if (target === 'pageImage') layoutPageImage(el, mark);
    else layoutMark(el, mark);
    updateRotateAngleBadge(el, mark.angle || 0);
    setStatus(
      event.shiftKey
        ? `Rotating ${formatAngleLabel(mark.angle)} · Shift locks 45°`
        : `Rotating ${formatAngleLabel(mark.angle)} · near 45°/90° snaps`,
      'success'
    );
    return;
  }
  const pt = pointerVisual(event);
  if (interaction.kind === 'move') {
    mark.x = pt.x + interaction.dx;
    mark.y = pt.y + interaction.dy;
  } else {
    let width = Math.abs(pt.x - interaction.anchorX);
    let height = Math.abs(pt.y - interaction.anchorY);
    if (width / height > interaction.aspect) width = height * interaction.aspect;
    else height = width / interaction.aspect;
    width = Math.max(24, width);
    height = Math.max(24, height);
    mark.width = width;
    mark.height = height;
    mark.x = pt.x < interaction.anchorX ? interaction.anchorX - width : interaction.anchorX;
    mark.y = pt.y < interaction.anchorY ? interaction.anchorY - height : interaction.anchorY;
  }
  const el = overlay.querySelector(`[data-id="${mark.id}"]`);
  if (!el) return;
  if (target === 'pageImage') layoutPageImage(el, mark);
  else layoutMark(el, mark);
}

function onPointerUp(event) {
  if (rubber && event.pointerId === rubber.pointerId) {
    finishHighlight(event);
    return;
  }
  if (interaction && event.pointerId === interaction.pointerId) {
    if (interaction.kind === 'rotate') {
      const target = interaction.target || 'mark';
      const mark = interactiveById(interaction.id, target);
      const el = mark ? overlay.querySelector(`[data-id="${mark.id}"]`) : null;
      clearRotateAngleBadge(el);
      if (mark && interaction.historyTaken) {
        scheduleSessionSave();
        setStatus(`Image ${formatAngleLabel(mark.angle || 0)}`, 'success');
      }
    }
    interaction = null;
  }
}

function createText(event) {
  pushHistory();
  const pt = pointerVisual(event);
  const mark = {
    id: uid(),
    pageIndex: activePage,
    type: 'text',
    x: pt.x,
    y: pt.y,
    text: 'Text',
    fontSize: TEXT_SIZE,
    angle: 0,
    cssFamily: 'Helvetica, Arial, sans-serif',
    standard: 'Helvetica',
    fontWeight: '400',
    fontStyle: 'normal',
    color: '#3a2a4a',
    colorRgb: [58 / 255, 42 / 255, 74 / 255],
    strike: false,
    userFamily: 'helvetica',
  };
  marks.push(mark);
  selectedMarkId = mark.id;
  paintMarks();
  const node = overlay.querySelector(`[data-id="${mark.id}"] .mark-text`);
  if (!node) return;
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  setTool('select');
}

function startHighlight(event) {
  const rect = overlay.getBoundingClientRect();
  const draft = document.createElement('div');
  draft.className = 'draft-highlight';
  overlay.appendChild(draft);
  rubber = {
    pointerId: event.pointerId,
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
    el: draft,
  };
  overlay.setPointerCapture(event.pointerId);
}

function finishHighlight(event) {
  const rect = overlay.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const start = overlayToVisual(rubber.x, rubber.y);
  const end = overlayToVisual(x, y);
  rubber.el.remove();
  rubber = null;
  const width = Math.abs(end.x - start.x);
  const height = Math.abs(end.y - start.y);
  if (width < 4 || height < 4) return;
  pushHistory();
  const mark = {
    id: uid(),
    pageIndex: activePage,
    type: 'highlight',
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width,
    height,
    angle: 0,
  };
  marks.push(mark);
  selectedMarkId = mark.id;
  paintMarks();
}

async function imageSize(bytes, mime) {
  const blob = new Blob([bytes], { type: mime || 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** Re-encode any clipboard/browser image as PNG so pdf-lib can always embed it. */
async function normalizeImageToPng(bytes, mimeHint) {
  const raw = asU8(bytes);
  if (!raw?.byteLength) throw new Error('Image data is empty');
  const hint = mimeHint || 'image/png';
  const blob = new Blob([raw], { type: hint });
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    // Some pastes omit a reliable MIME type — retry as opaque bytes.
    bitmap = await createImageBitmap(new Blob([raw]));
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, bitmap.width);
    canvas.height = Math.max(1, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!out) throw new Error('Could not encode PNG');
    return new Uint8Array(await out.arrayBuffer());
  } finally {
    bitmap.close?.();
  }
}

async function embedPdfImage(out, bytes, mimeHint) {
  const raw = asU8(bytes);
  if (!raw?.byteLength) throw new Error('Image data is empty');
  if (mimeHint === 'image/jpeg') {
    try {
      return await out.embedJpg(raw);
    } catch (err) {
      /* fall through to PNG normalize */
    }
  }
  try {
    return await out.embedPng(raw);
  } catch (err) {
    const png = await normalizeImageToPng(raw, mimeHint);
    return out.embedPng(png);
  }
}

function normalizeAngle(deg) {
  return ((deg % 360) + 360) % 360;
}

function snapImageAngle(deg, forceSnap) {
  // Free angles by default; magnetize near 0/45/90/… Shift locks to those.
  const normalized = normalizeAngle(deg);
  const snapped = normalizeAngle(Math.round(deg / 45) * 45);
  if (forceSnap) return snapped;
  const delta = Math.min(
    Math.abs(normalized - snapped),
    360 - Math.abs(normalized - snapped)
  );
  return delta <= 7 ? snapped : normalized;
}

/** CSS angle is clockwise; map bottom-left (x,y) ↔ image center in visual space. */
function imageCenterVisual(mark) {
  const rad = ((mark.angle || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hx = mark.width / 2;
  const hy = mark.height / 2;
  return {
    x: mark.x + hx * cos + hy * sin,
    y: mark.y - hx * sin + hy * cos,
  };
}

function applyImageAngleAtCenter(mark, angleDeg, cx, cy) {
  const angle = normalizeAngle(angleDeg);
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hx = mark.width / 2;
  const hy = mark.height / 2;
  mark.angle = angle;
  mark.x = cx - hx * cos - hy * sin;
  mark.y = cy + hx * sin - hy * cos;
}

function layoutImageBox(box, mark) {
  if (!currentViewport || !box) return;
  const angle = mark.angle || 0;
  const width = mark.width * currentViewport.scale;
  const height = mark.height * currentViewport.scale;
  const center = imageCenterVisual(mark);
  const origin = visualToOverlay(center.x, center.y);
  box.style.left = `${origin.x - width / 2}px`;
  box.style.top = `${origin.y - height / 2}px`;
  box.style.width = `${width}px`;
  box.style.height = `${height}px`;
  box.style.transformOrigin = '50% 50%';
  box.style.transform = Math.abs(angle) > 0.05 ? `rotate(${angle}deg)` : 'none';
}

function formatAngleLabel(deg) {
  const n = Math.round(normalizeAngle(deg) * 10) / 10;
  return Number.isInteger(n) ? `${n}°` : `${n.toFixed(1)}°`;
}

function updateRotateAngleBadge(el, deg) {
  if (!el) return;
  const box = el.querySelector('.mark-box, .page-image-box');
  if (!box) return;
  let badge = box.querySelector('.mark-rotate-angle');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'mark-rotate-angle';
    box.appendChild(badge);
  }
  badge.textContent = formatAngleLabel(deg);
}

function clearRotateAngleBadge(el) {
  el?.querySelector('.mark-rotate-angle')?.remove();
}

function rotateSelectedImage(delta = 90) {
  const turn = ((delta % 360) + 360) % 360;
  if (!turn) return false;
  const mark = marks.find((item) => item.id === selectedMarkId && item.type === 'image');
  if (mark) {
    pushHistory();
    const center = imageCenterVisual(mark);
    applyImageAngleAtCenter(mark, (mark.angle || 0) + turn, center.x, center.y);
    const el = overlay.querySelector(`[data-id="${mark.id}"]`);
    if (el) layoutMark(el, mark);
    else paintMarks();
    scheduleSessionSave();
    setStatus(`Image ${formatAngleLabel(mark.angle)}`, 'success');
    return true;
  }
  const img = pageImages.find((item) => item.id === selectedPageImageId && !item.deleted);
  if (img) {
    pushHistory();
    const center = imageCenterVisual(img);
    applyImageAngleAtCenter(img, (img.angle || 0) + turn, center.x, center.y);
    const el = overlay.querySelector(`.page-image[data-id="${img.id}"]`);
    if (el) layoutPageImage(el, img);
    else paintMarks();
    scheduleSessionSave();
    setStatus(`Image ${formatAngleLabel(img.angle)}`, 'success');
    return true;
  }
  return false;
}

async function placeImageBytes(bytes, mime, preferWidth) {
  if (!currentViewport) return;
  let pngBytes;
  try {
    pngBytes = await normalizeImageToPng(bytes, mime);
  } catch (err) {
    console.error(err);
    setStatus('Could not read that image', 'error');
    return;
  }
  const size = await imageSize(pngBytes, 'image/png');
  const visualW = currentViewport.width / currentViewport.scale;
  const visualH = currentViewport.height / currentViewport.scale;
  let width = Math.min(preferWidth, visualW * 0.55);
  let height = width * (size.height / size.width);
  if (height > visualH * 0.55) {
    height = visualH * 0.55;
    width = height * (size.width / size.height);
  }
  pushHistory();
  const mark = {
    id: uid(),
    pageIndex: activePage,
    type: 'image',
    x: (visualW - width) / 2,
    y: (visualH - height) / 2,
    width,
    height,
    angle: 0,
    bytes: pngBytes,
    mime: 'image/png',
  };
  marks.push(mark);
  selectedMarkId = mark.id;
  selectedPageImageId = null;
  selectedRunId = null;
  paintMarks();
}

/** In-editor fallback when the system clipboard API is unavailable. */
let imageClipboard = null;

function selectedImagePayload() {
  if (selectedMarkId != null) {
    const mark = marks.find((item) => item.id === selectedMarkId && item.type === 'image');
    if (byteLen(mark?.bytes)) {
      return {
        bytes: cloneBytes(mark.bytes),
        mime: mark.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png',
      };
    }
  }
  if (selectedPageImageId != null) {
    const img = pageImages.find((item) => item.id === selectedPageImageId && !item.deleted);
    if (byteLen(img?.bytes)) {
      return {
        bytes: cloneBytes(img.bytes),
        mime: img.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png',
      };
    }
  }
  return null;
}

async function copySelectedImage() {
  const payload = selectedImagePayload();
  if (!payload) return false;
  imageClipboard = payload;
  const type = payload.mime;
  const blob = new Blob([payload.bytes], { type });
  try {
    if (navigator.clipboard?.write && globalThis.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
    }
  } catch (err) {
    try {
      // Some Chromium builds only accept image/png on the clipboard.
      if (type !== 'image/png') {
        const pngBlob = new Blob([payload.bytes], { type: 'image/png' });
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      } else {
        throw err;
      }
    } catch (inner) {
      console.warn('System clipboard copy failed; in-editor paste still works', inner);
    }
  }
  setStatus('Image copied', 'success');
  return true;
}

async function pasteImageFromDataTransfer(data) {
  if (!pdfDoc || !currentViewport || !data) return false;
  const items = data.items ? [...data.items] : [];
  for (const item of items) {
    if (!item.type?.startsWith('image/')) continue;
    const file = item.getAsFile?.();
    if (!file) continue;
    const mime = file.type || item.type || 'image/png';
    const bytes = new Uint8Array(await file.arrayBuffer());
    await placeImageBytes(bytes, mime, 180);
    setStatus('Image pasted', 'success');
    return true;
  }
  const files = data.files ? [...data.files] : [];
  for (const file of files) {
    if (!file.type?.startsWith('image/')) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await placeImageBytes(bytes, file.type || 'image/png', 180);
    setStatus('Image pasted', 'success');
    return true;
  }
  return false;
}

async function pasteImageFromEditorClipboard() {
  if (!byteLen(imageClipboard?.bytes) || !pdfDoc || !currentViewport) return false;
  await placeImageBytes(
    cloneBytes(imageClipboard.bytes),
    imageClipboard.mime || 'image/png',
    180
  );
  setStatus('Image pasted', 'success');
  return true;
}

function openSign() {
  signCtx.clearRect(0, 0, signCanvas.width, signCanvas.height);
  signHasInk = false;
  signModal.hidden = false;
}

function closeSign() {
  signModal.hidden = true;
  signDrawing = null;
}

function signPoint(event) {
  const rect = signCanvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) * signCanvas.width) / rect.width,
    y: ((event.clientY - rect.top) * signCanvas.height) / rect.height,
  };
}

function fontSafe(font, text, { allowNewline = false } = {}) {
  let out = '';
  for (const ch of String(text || '')) {
    if (ch === '\n' && allowNewline) {
      out += ch;
      continue;
    }
    if (ch === '\r' || ch === '\n' || ch === '\u200b' || ch === '\ufeff') continue;
    try {
      font.encodeText(ch);
      out += ch;
    } catch (err) {
      /* skip characters the font cannot encode */
    }
  }
  return out;
}

function textWidthSafe(font, text, size) {
  const flat = fontSafe(font, text, { allowNewline: false });
  if (!flat) return 0;
  try {
    return font.widthOfTextAtSize(flat, size);
  } catch (err) {
    return 0;
  }
}

async function probeCustomFont(bytes, sample) {
  if (!bytes?.length || !globalThis.fontkit) return false;
  try {
    const probe = await PDFDocument.create();
    probe.registerFontkit(globalThis.fontkit);
    const embedded = await probe.embedFont(bytes, { subset: false });
    embedded.widthOfTextAtSize(sample || 'H', 12);
    return true;
  } catch (err) {
    return false;
  }
}

async function embedRunFont(out, run, fallback) {
  const info = fontCache.get(run.fontName);
  const bytes =
    (info?.bytes && info.bytes.length && info.bytes) ||
    findPdfFontBytes(run.baseName, info?.baseName, run.fontName);
  if (bytes && (await probeCustomFont(bytes, runPlainText(run.text) || 'H'))) {
    try {
      out.registerFontkit(globalThis.fontkit);
      try {
        return await out.embedFont(bytes, { subset: true });
      } catch (err) {
        return await out.embedFont(bytes, { subset: false });
      }
    } catch (err) {
      console.warn('Custom font embed failed, using standard font', run.baseName || run.fontName, err);
    }
  }
  const standard = StandardFonts[run.standard] || StandardFonts.Helvetica;
  if (standard === StandardFonts.Helvetica) return fallback;
  return out.embedFont(standard);
}

async function rasterizeRunPng(run) {
  const text = runPlainText(run.text);
  if (!text) return null;
  const dpr = 2;
  const size = Math.max(1, run.fontSize * dpr);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const lockedFace = !!(run.faceLocked && !run.userFamily);
  const weight = lockedFace ? '400' : run.fontWeight || '400';
  const style = lockedFace ? 'normal' : run.fontStyle || 'normal';
  const family = run.cssFamily || 'Helvetica, Arial, sans-serif';
  ctx.font = `${style} ${weight} ${size}px ${family}`;
  ctx.fontKerning = 'none';
  const metrics = ctx.measureText(text);
  const ascent = metrics.fontBoundingBoxAscent || size * 0.8;
  const descent = metrics.fontBoundingBoxDescent || size * 0.2;
  const pad = Math.max(2, size * 0.08);
  const natural = Math.max(1, metrics.width);
  const originPx = Math.max(0, (run.originWidth ?? run.pdfWidth ?? 0) * dpr);
  // Subset FontFaces often measure narrower than the PDF advance; stretch mildly
  // to the original slot when the edited string is not much longer.
  let scaleX = run.scaleX && run.scaleX > 0.5 ? run.scaleX : 1;
  if (scaleX === 1 && originPx > 1) {
    const origLen = Math.max(1, runPlainText(run.original).length);
    const lenRatio = text.length / origLen;
    if (lenRatio <= 1.2) {
      const sx = originPx / natural;
      if (sx > 0.82 && sx < 1.28) scaleX = sx;
    }
  }
  const textWidth = natural * scaleX;
  const width = Math.max(1, Math.ceil(textWidth + pad * 2));
  const height = Math.max(1, Math.ceil(ascent + descent + pad * 2));
  canvas.width = width;
  canvas.height = height;
  ctx.font = `${style} ${weight} ${size}px ${family}`;
  ctx.fontKerning = 'none';
  ctx.fillStyle = run.color || '#111';
  ctx.textBaseline = 'alphabetic';
  ctx.setTransform(scaleX, 0, 0, 1, pad, 0);
  ctx.fillText(text, 0, ascent + pad);
  if (run.strike) {
    const mid = ascent + pad - size * 0.28;
    ctx.lineWidth = Math.max(1, size * 0.07);
    ctx.strokeStyle = run.color || '#111';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(natural, mid);
    ctx.stroke();
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return null;
  const buffer = new Uint8Array(await blob.arrayBuffer());
  return {
    bytes: buffer,
    width: width / dpr,
    height: height / dpr,
    baseline: (ascent + pad) / dpr,
    pad: pad / dpr,
  };
}

function drawStrikeLine(page, start, widthPx, fontSize, angleDeg, colorRgb) {
  if (!(widthPx > 0) || !(fontSize > 0)) return;
  const rad = ((Number.isFinite(angleDeg) ? angleDeg : 0) * Math.PI) / 180;
  const lift = fontSize * 0.3;
  const x0 = start.x - Math.sin(rad) * lift;
  const y0 = start.y + Math.cos(rad) * lift;
  const x1 = x0 + Math.cos(rad) * widthPx;
  const y1 = y0 + Math.sin(rad) * widthPx;
  const [cr, cg, cb] = colorRgb || [0, 0, 0];
  page.drawLine({
    start: { x: x0, y: y0 },
    end: { x: x1, y: y1 },
    thickness: Math.max(0.5, fontSize * 0.055),
    color: rgb(cr, cg, cb),
  });
}

async function exportPdf() {
  if (!fileBytes || !pages.length) return;
  downloadBtn.disabled = true;
  setStatus('Saving…', 'processing');
  try {
    const src = await PDFDocument.load(cloneBytes(fileBytes), {
      password: pdfPassword || undefined,
      ignoreEncryption: !pdfPassword,
      updateMetadata: false,
    });
    const out = await PDFDocument.create();
    if (globalThis.fontkit) out.registerFontkit(globalThis.fontkit);
    const font = await out.embedFont(StandardFonts.Helvetica);
    const embedded = new Map();
    const exportFonts = new Map();

    async function fontForRun(run) {
      const key = run.fontName || run.baseName || run.standard || 'Helvetica';
      if (exportFonts.has(key)) return exportFonts.get(key);
      const embeddedFont = await embedRunFont(out, run, font);
      exportFonts.set(key, embeddedFont);
      return embeddedFont;
    }

    for (let i = 0; i < pages.length; i += 1) {
      const meta = pages[i];
      const srcPage = src.getPage(meta.sourceIndex);
      const total = ((srcPage.getRotation().angle || 0) + meta.rotation) % 360;
      let embeddedPage = embedded.get(meta.sourceIndex);
      if (!embeddedPage) {
        embeddedPage = await out.embedPage(srcPage);
        embedded.set(meta.sourceIndex, embeddedPage);
      }
      const place = placement(embeddedPage.width, embeddedPage.height, total);
      const page = out.addPage(place.size);
      page.drawPage(embeddedPage, {
        x: place.x,
        y: place.y,
        rotate: degrees(place.rotate),
      });

      const view = await scale1Viewport(meta);
      const pageRuns = runs.filter((run) => run.pageId === meta.id && runChanged(run));
      for (const run of pageRuns) {
        const originX = run.originX ?? run.pdfX;
        const originY = run.originY ?? run.pdfY;
        const originSize = run.originSize ?? run.fontSize;
        const originWidth = run.originWidth ?? run.pdfWidth ?? 0;
        const dirX = run.dirX || 1;
        const dirY = run.dirY || 0;
        const originStart = sourceToVisual(view, originX, originY);
        const originEnd = sourceToVisual(
          view,
          originX + dirX * originWidth,
          originY + dirY * originWidth
        );
        const plain = runPlainText(run.text);
        let typedWidth = 0;
        const useRaster =
          plain &&
          run.faceLocked &&
          !run.userFamily &&
          (run.faceLocked || findPdfFontBytes(run.baseName, run.fontName));
        const raster = useRaster ? await rasterizeRunPng(run) : null;
        if (raster) typedWidth = Math.max(0, raster.width - raster.pad * 2);
        let runFont = null;
        let safe = '';
        if (!raster && plain) {
          runFont = await fontForRun(run);
          safe = fontSafe(runFont, plain);
          typedWidth = textWidthSafe(runFont, safe, run.fontSize);
        }
        const coverWidth = Math.max(originWidth, typedWidth) + originSize * 0.2;
        const cover = glyphCover(
          originStart,
          originEnd,
          Math.max(originSize, run.fontSize),
          Math.max(1, coverWidth)
        );
        if (
          Number.isFinite(cover.x) &&
          Number.isFinite(cover.y) &&
          Number.isFinite(cover.width) &&
          Number.isFinite(cover.height) &&
          cover.width > 0 &&
          cover.height > 0
        ) {
          const plate = run.coverRgb || coverColorFor(run).rgb;
          run.coverRgb = plate;
          page.drawRectangle({
            x: cover.x,
            y: cover.y,
            width: cover.width,
            height: cover.height,
            color: rgb(plate[0], plate[1], plate[2]),
          });
        }
        const start = sourceToVisual(view, run.pdfX, run.pdfY);
        const end = sourceToVisual(
          view,
          run.pdfX + dirX * Math.max(originWidth, typedWidth || originWidth),
          run.pdfY + dirY * Math.max(originWidth, typedWidth || originWidth)
        );
        const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
        const rot = degrees(Number.isFinite(angle) ? angle : 0);
        if (raster) {
          const image = await out.embedPng(raster.bytes);
          page.drawImage(image, {
            x: start.x - raster.pad,
            y: start.y - (raster.height - raster.baseline),
            width: raster.width,
            height: raster.height,
            rotate: rot,
          });
        } else if (safe && runFont) {
          const [cr, cg, cb] = run.colorRgb || [0, 0, 0];
          page.drawText(safe, {
            x: start.x,
            y: start.y,
            size: run.fontSize,
            font: runFont,
            color: rgb(cr, cg, cb),
            rotate: rot,
          });
          if (run.strike) {
            drawStrikeLine(
              page,
              start,
              typedWidth || originWidth,
              run.fontSize,
              Number.isFinite(angle) ? angle : 0,
              [cr, cg, cb]
            );
          }
        }
      }

      const changedPageImages = pageImages.filter(
        (img) => img.pageId === meta.id && pageImageChanged(img)
      );
      for (const img of changedPageImages) {
        const oAngle = degrees(-(img.originAngle || 0));
        page.drawRectangle({
          x: img.originX,
          y: img.originY,
          width: Math.max(1, img.originWidth),
          height: Math.max(1, img.originHeight),
          color: rgb(1, 1, 1),
          rotate: oAngle,
        });
        if (!img.deleted && byteLen(img.bytes)) {
          try {
            const embedded = await embedPdfImage(out, img.bytes, img.mime);
            page.drawImage(embedded, {
              x: img.x,
              y: img.y,
              width: img.width,
              height: img.height,
              rotate: degrees(-(img.angle || 0)),
            });
          } catch (err) {
            console.warn('Could not embed page image', img.id, err);
          }
        }
      }

      const pageMarks = marks.filter((mark) => mark.pageIndex === i);
      for (const mark of pageMarks) {
        const angle = degrees(-(mark.angle || 0));
        if (mark.type === 'text') {
          const markFont = await embedRunFont(
            out,
            {
              standard: mark.standard || 'Helvetica',
              baseName: mark.baseName || 'Helvetica',
              fontName: mark.fontName,
              fontWeight: mark.fontWeight,
              fontStyle: mark.fontStyle,
            },
            font
          );
          const safe = fontSafe(markFont, mark.text || '', { allowNewline: true });
          if (!safe.trim()) continue;
          const lines = safe.split('\n');
          const rad = ((mark.angle || 0) * Math.PI) / 180;
          const [cr, cg, cb] = mark.colorRgb || [0.23, 0.16, 0.29];
          lines.forEach((line, lineIndex) => {
            if (!line) return;
            const lineStart = {
              x: mark.x - Math.sin(rad) * mark.fontSize * lineIndex,
              y: mark.y - Math.cos(rad) * mark.fontSize * lineIndex,
            };
            page.drawText(line, {
              x: lineStart.x,
              y: lineStart.y,
              size: mark.fontSize,
              font: markFont,
              color: rgb(cr, cg, cb),
              rotate: angle,
            });
            if (mark.strike) {
              const lineWidth = textWidthSafe(markFont, line, mark.fontSize);
              drawStrikeLine(page, lineStart, lineWidth, mark.fontSize, mark.angle || 0, [
                cr,
                cg,
                cb,
              ]);
            }
          });
        } else if (mark.type === 'highlight') {
          page.drawRectangle({
            x: mark.x,
            y: mark.y,
            width: mark.width,
            height: mark.height,
            color: rgb(1, 0.84, 0.24),
            opacity: 0.45,
            rotate: angle,
          });
        } else if (mark.type === 'image') {
          if (!byteLen(mark.bytes)) {
            console.warn('Skipping image mark without bytes', mark.id);
            continue;
          }
          try {
            const image = await embedPdfImage(out, mark.bytes, mark.mime);
            // Keep a PNG copy so a later save does not depend on clipboard MIME quirks.
            if (mark.mime !== 'image/png') {
              try {
                mark.bytes = await normalizeImageToPng(mark.bytes, mark.mime);
                mark.mime = 'image/png';
              } catch (err) {
                /* embedded already succeeded */
              }
            }
            page.drawImage(image, {
              x: mark.x,
              y: mark.y,
              width: mark.width,
              height: mark.height,
              rotate: angle,
            });
          } catch (err) {
            console.warn('Could not embed image mark', mark.id, err);
          }
        }
      }
    }

    const saved = await out.save();
    const pdfBytes = asU8(saved) || saved;
    downloadBlob(new Blob([pdfBytes], { type: 'application/pdf' }), editedName(fileName));
    setStatus('Downloaded edited PDF', 'success');
  } catch (err) {
    console.error(err);
    setStatus(`Could not save this PDF: ${err.message || 'unknown error'}`, 'error');
  } finally {
    updatePageButtons();
  }
}

function setTool(next) {
  tool = next;
  overlay.dataset.tool = next;
  document.querySelectorAll('.tool').forEach((item) => {
    item.classList.toggle('active', item.dataset.tool === next);
  });
}

function toolHint(next) {
  if (!pdfDoc || !currentViewport) {
    setStatus('Open a PDF before using markup tools', 'processing');
    return;
  }
  if (next === 'text') setStatus('Click the page to place text', 'processing');
  else if (next === 'highlight') setStatus('Drag on the page to highlight', 'processing');
  else if (next === 'image') setStatus('Choose a PNG or JPEG to place', 'processing');
}

function isOverlayPlaceEvent(event) {
  if (event.target === overlay) return true;
  return event.target instanceof Element && event.target.classList.contains('run-cover');
}

document.querySelectorAll('.tool').forEach((button) => {
  button.addEventListener('click', () => {
    const next = button.dataset.tool;
    if (next === 'text' && tool === 'text') {
      setTool('select');
      setStatus('');
      return;
    }
    if (next === 'highlight' && tool === 'highlight') {
      setTool('select');
      setStatus('');
      return;
    }
    setTool(next);
    if (next === 'sign') {
      if (!pdfDoc) {
        setStatus('Open a PDF before using markup tools', 'error');
        setTool('select');
        return;
      }
      setStatus('');
      openSign();
      return;
    }
    if (next === 'image') {
      if (!pdfDoc) {
        setStatus('Open a PDF before using markup tools', 'error');
        setTool('select');
        return;
      }
      toolHint('image');
      imageInput.click();
      return;
    }
    toolHint(next);
  });
});

overlay.addEventListener('pointerdown', (event) => {
  if (!currentViewport) return;
  if (tool !== 'text' && tool !== 'highlight') {
    if (event.target !== overlay) return;
    if (selectedMarkId != null) {
      selectedMarkId = null;
      paintMarks();
    }
    return;
  }
  if (
    !isOverlayPlaceEvent(event) &&
    event.target !== overlay &&
    !overlay.contains(event.target)
  ) {
    return;
  }
  if (tool === 'text') {
    event.preventDefault();
    createText(event);
    setStatus('');
    return;
  }
  if (tool === 'highlight') {
    event.preventDefault();
    startHighlight(event);
  }
});

window.addEventListener('pointermove', onPointerMove);
window.addEventListener('pointerup', onPointerUp);
window.addEventListener('pointercancel', onPointerUp);
document.addEventListener('pointerdown', (event) => {
  if (imageCtxMenu && !imageCtxMenu.contains(event.target)) hideImageContextMenu();
});
window.addEventListener('blur', hideImageContextMenu);
window.addEventListener('scroll', hideImageContextMenu, true);

rotateBtn.addEventListener('click', () => {
  rotateActive().catch((err) => {
    console.error(err);
    setStatus('Could not rotate this page', 'error');
  });
});
downloadBtn.addEventListener('click', () => {
  exportPdf().catch((err) => {
    console.error(err);
    setStatus(`Could not save this PDF: ${err.message || 'unknown error'}`, 'error');
  });
});
duplicateBtn.addEventListener('click', () => {
  duplicateActive().catch((err) => {
    console.error(err);
    setStatus('Could not duplicate this page', 'error');
  });
});
deleteBtn.addEventListener('click', deleteActive);

let zoomRenderTimer = 0;
function setZoom(next) {
  const zoom = Math.min(3, Math.max(0.5, Math.round(next * 100) / 100));
  if (zoom === userZoom) return;
  userZoom = zoom;
  document.getElementById('zoomLabel').textContent = `${Math.round(userZoom * 100)}%`;
  if (!pdfDoc) return;
  // Coalesce rapid zoom clicks / trackpad gestures so the page does not tear.
  window.clearTimeout(zoomRenderTimer);
  zoomRenderTimer = window.setTimeout(() => {
    renderActive().catch((err) => console.error(err));
  }, 40);
}

document.getElementById('zoomIn').addEventListener('click', () => setZoom(userZoom * 1.15));
document.getElementById('zoomOut').addEventListener('click', () => setZoom(userZoom / 1.15));

canvasWrap.addEventListener(
  'wheel',
  (event) => {
    // Ctrl/⌘+wheel always zooms the page. Plain wheel over a selected image
    // resizes that image — never steal zoom when the image is not selected.
    const pageZoom = event.ctrlKey || event.metaKey;
    if (!pageZoom && currentViewport) {
      const pageBox = event.target.closest?.('.page-image-box');
      if (pageBox) {
        const id = Number(pageBox.closest('.page-image')?.dataset.id);
        const img = pageImages.find(
          (item) => item.id === id && !item.deleted && item.id === selectedPageImageId
        );
        if (img) {
          event.preventDefault();
          const now = Date.now();
          if (now - imageZoomHistoryAt > 500) pushHistory();
          imageZoomHistoryAt = now;
          zoomImage(img, event.deltaY < 0 ? 1.08 : 0.92);
          const el = overlay.querySelector(`.page-image[data-id="${img.id}"]`);
          if (el) layoutPageImage(el, img);
          return;
        }
      }
      const box = event.target.closest?.('.mark-image');
      if (box) {
        const id = Number(box.closest('.mark')?.dataset.id);
        const mark = marks.find((item) => item.id === id && item.id === selectedMarkId);
        if (mark) {
          event.preventDefault();
          const now = Date.now();
          if (now - imageZoomHistoryAt > 500) pushHistory();
          imageZoomHistoryAt = now;
          zoomImage(mark, event.deltaY < 0 ? 1.08 : 0.92);
          const el = overlay.querySelector(`[data-id="${mark.id}"]`);
          if (el) layoutMark(el, mark);
          return;
        }
      }
    }
    if (!pageZoom) return;
    event.preventDefault();
    setZoom(userZoom * (event.deltaY < 0 ? 1.1 : 0.92));
  },
  { passive: false }
);

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  if (!isPdfFile(file)) {
    setStatus('Please choose a PDF file', 'error');
    return;
  }
  file.arrayBuffer().then((buffer) => {
    loadDocument(new Uint8Array(buffer), '', file.name);
  });
});

imageInput.addEventListener('change', () => {
  const file = imageInput.files?.[0];
  imageInput.value = '';
  if (!file || !pdfDoc) return;
  const mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
    setStatus('Use a PNG or JPEG image', 'error');
    return;
  }
  file.arrayBuffer().then((buffer) => placeImageBytes(new Uint8Array(buffer), mime, 180));
});

passwordBtn.addEventListener('click', () => {
  if (!pending) return;
  loadDocument(pending.bytes, passwordInput.value, pending.name);
});
passwordInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') passwordBtn.click();
});

canvasWrap.addEventListener('dragover', (event) => {
  event.preventDefault();
});
canvasWrap.addEventListener('drop', (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (isPdfFile(file)) {
    file.arrayBuffer().then((buffer) => {
      loadDocument(new Uint8Array(buffer), '', file.name);
    });
    return;
  }
  if (pdfDoc && (file.type === 'image/png' || file.type === 'image/jpeg')) {
    const mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    file.arrayBuffer().then((buffer) => placeImageBytes(new Uint8Array(buffer), mime, 180));
  }
});

['undoBtn', 'redoBtn', 'fontDown', 'fontUp', 'boldBtn', 'italicBtn', 'strikeBtn'].forEach((id) => {
  document.getElementById(id).addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
});
document.getElementById('fontFamily').addEventListener('mousedown', () => {
  /* keep selectedRunId / selectedMarkId when opening the menu */
});
document.getElementById('undoBtn').addEventListener('click', () => {
  undo().catch((err) => console.error(err));
});
document.getElementById('redoBtn').addEventListener('click', () => {
  redo().catch((err) => console.error(err));
});

function bumpFont(delta) {
  applyActiveTextStyle((target) => {
    if (target.kind === 'run') {
      target.run.fontSize = Math.min(96, Math.max(6, target.run.fontSize + delta));
    } else {
      target.mark.fontSize = Math.min(72, Math.max(8, target.mark.fontSize + delta));
    }
  });
}

function unlockRunFaceIfNeeded(run) {
  if (!run.faceLocked || run.userFamily) return;
  applyFamilyKey(run, 'helvetica', { isRun: true });
}

document.getElementById('fontDown').addEventListener('click', () => bumpFont(-2));
document.getElementById('fontUp').addEventListener('click', () => bumpFont(2));

document.getElementById('fontFamily').addEventListener('change', (event) => {
  const key = event.target.value;
  applyActiveTextStyle((target) => {
    if (target.kind === 'run') applyFamilyKey(target.run, key, { isRun: true });
    else applyFamilyKey(target.mark, key === 'original' ? 'helvetica' : key);
  });
});

document.getElementById('boldBtn').addEventListener('click', () => {
  applyActiveTextStyle((target) => {
    const src = target.kind === 'run' ? target.run : target.mark;
    const lockedFace = target.kind === 'run' && src.faceLocked && !src.userFamily;
    const currentlyBold = lockedFace
      ? (src.originWeight || '400') === '700'
      : (src.fontWeight || '400') === '700';
    if (target.kind === 'run') unlockRunFaceIfNeeded(src);
    const next = !currentlyBold;
    src.fontWeight = next ? '700' : '400';
    src.standard = standardFontFor(
      src.baseName || 'Helvetica',
      next,
      (src.fontStyle || 'normal') === 'italic'
    );
  });
});

document.getElementById('italicBtn').addEventListener('click', () => {
  applyActiveTextStyle((target) => {
    const src = target.kind === 'run' ? target.run : target.mark;
    const lockedFace = target.kind === 'run' && src.faceLocked && !src.userFamily;
    const currentlyItalic = lockedFace
      ? (src.originStyle || 'normal') === 'italic'
      : (src.fontStyle || 'normal') === 'italic';
    if (target.kind === 'run') unlockRunFaceIfNeeded(src);
    const next = !currentlyItalic;
    src.fontStyle = next ? 'italic' : 'normal';
    src.standard = standardFontFor(
      src.baseName || 'Helvetica',
      (src.fontWeight || '400') === '700',
      next
    );
  });
});

document.getElementById('strikeBtn').addEventListener('click', () => {
  applyActiveTextStyle((target) => {
    const src = target.kind === 'run' ? target.run : target.mark;
    src.strike = !src.strike;
  });
});

let colorStyleHistoryReady = false;
document.getElementById('textColor').addEventListener('mousedown', () => {
  colorStyleHistoryReady = true;
});
document.getElementById('textColor').addEventListener('input', (event) => {
  const target = resolveStyleTarget();
  if (!target) {
    setStatus('Select text to change its style', 'error');
    return;
  }
  if (colorStyleHistoryReady) {
    pushHistory();
    colorStyleHistoryReady = false;
  }
  const src = target.kind === 'run' ? target.run : target.mark;
  src.color = event.target.value;
  src.colorRgb = rgb01FromHex(event.target.value);
  setColorSwatchChip(event.target.value);
  refreshStyleTarget(target);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !signModal.hidden) {
    closeSign();
    return;
  }
  if (!signModal.hidden) return;
  const shortcut = event.metaKey || event.ctrlKey;
  const typing =
    document.activeElement?.isContentEditable ||
    document.activeElement?.tagName === 'INPUT' ||
    document.activeElement?.tagName === 'TEXTAREA' ||
    document.activeElement?.tagName === 'SELECT';
  if (shortcut && event.key.toLowerCase() === 'z' && !typing) {
    event.preventDefault();
    if (event.shiftKey) redo().catch((err) => console.error(err));
    else undo().catch((err) => console.error(err));
    return;
  }
  if (shortcut && event.key.toLowerCase() === 'y' && !typing) {
    event.preventDefault();
    redo().catch((err) => console.error(err));
    return;
  }
  if (shortcut && event.key.toLowerCase() === 'c' && !typing) {
    copySelectedImage()
      .then((ok) => {
        if (ok) event.preventDefault();
      })
      .catch((err) => console.error(err));
    return;
  }
  if (!typing && event.key.toLowerCase() === 'r' && !shortcut) {
    if (rotateSelectedImage(90)) {
      event.preventDefault();
      return;
    }
  }
  if (event.key === 'Escape') {
    if (imageCtxMenu) {
      hideImageContextMenu();
      return;
    }
    if (selectedMarkId != null || selectedPageImageId != null) {
      selectedMarkId = null;
      selectedPageImageId = null;
      paintMarks();
    }
    return;
  }
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  if (typing) return;
  if (selectedPageImageId != null) {
    event.preventDefault();
    removePageImage(selectedPageImageId);
    return;
  }
  if (selectedMarkId != null) {
    event.preventDefault();
    removeMark(selectedMarkId);
  }
});

document.addEventListener('paste', (event) => {
  if (!pdfDoc || !signModal.hidden) return;
  const typing =
    document.activeElement?.isContentEditable ||
    document.activeElement?.tagName === 'INPUT' ||
    document.activeElement?.tagName === 'TEXTAREA';
  const types = event.clipboardData ? [...event.clipboardData.types] : [];
  const hasImage =
    types.some((type) => type.startsWith('image/')) ||
    [...(event.clipboardData?.items || [])].some((item) => item.type?.startsWith('image/')) ||
    [...(event.clipboardData?.files || [])].some(
      (file) => file.type === 'image/png' || file.type === 'image/jpeg'
    );
  // While editing text, keep normal text paste unless the clipboard is image-only.
  if (typing && types.includes('text/plain') && !hasImage) return;
  if (typing && types.includes('text/plain') && hasImage) return;
  if (!hasImage && !byteLen(imageClipboard?.bytes)) return;
  if (!hasImage && typing) return;
  event.preventDefault();
  pasteImageFromDataTransfer(event.clipboardData)
    .then(async (ok) => {
      if (ok) return;
      await pasteImageFromEditorClipboard();
    })
    .catch((err) => console.error(err));
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (pdfDoc) renderActive();
  }, 150);
});

signCanvas.addEventListener('pointerdown', (event) => {
  const pt = signPoint(event);
  signDrawing = { pointerId: event.pointerId, ...pt };
  signCtx.strokeStyle = '#3a2a4a';
  signCtx.lineWidth = 2.4;
  signCtx.lineCap = 'round';
  signCtx.lineJoin = 'round';
  signCtx.beginPath();
  signCtx.moveTo(pt.x, pt.y);
  signCanvas.setPointerCapture(event.pointerId);
});
signCanvas.addEventListener('pointermove', (event) => {
  if (!signDrawing || event.pointerId !== signDrawing.pointerId) return;
  const pt = signPoint(event);
  signCtx.beginPath();
  signCtx.moveTo(signDrawing.x, signDrawing.y);
  signCtx.lineTo(pt.x, pt.y);
  signCtx.stroke();
  signHasInk = true;
  signDrawing.x = pt.x;
  signDrawing.y = pt.y;
});
signCanvas.addEventListener('pointerup', () => {
  signDrawing = null;
});
document.getElementById('signClear').addEventListener('click', () => {
  signCtx.clearRect(0, 0, signCanvas.width, signCanvas.height);
  signHasInk = false;
});
document.getElementById('signCancel').addEventListener('click', closeSign);
document.getElementById('signUse').addEventListener('click', async () => {
  if (!signHasInk) {
    setStatus('Draw a signature first', 'error');
    return;
  }
  if (!pdfDoc) {
    setStatus('Open a PDF before placing a signature', 'error');
    closeSign();
    return;
  }
  const blob = await new Promise((resolve) => signCanvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    setStatus('Could not read the signature', 'error');
    return;
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  closeSign();
  await placeImageBytes(bytes, 'image/png', 200);
});

initTheme();

window.addEventListener('pagehide', () => {
  if (!byteLen(fileBytes)) return;
  // Best-effort flush before the tab goes away (refresh/close).
  saveSession().catch(() => {});
});

takeHandoff()
  .then(async (handoff) => {
    if (handoff?.bytes) {
      await loadDocument(
        handoff.bytes,
        handoff.password || '',
        handoff.name || 'document.pdf'
      );
      return;
    }
    const session = await idbGet(SESSION_KEY);
    if (session?.bytes) {
      const ok = await restoreSession(session);
      if (ok) setStatus('Restored previous PDF', 'success');
    }
  })
  .catch((err) => {
    console.error(err);
    setStatus('Could not open the saved PDF', 'error');
  });
