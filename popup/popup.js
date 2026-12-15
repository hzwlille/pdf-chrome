/* global pdfjsLib, PDFLib, JSZip */

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  'lib/pdf.worker.min.js'
);

const { PDFDocument } = PDFLib;

const MAX_CANVAS_SIDE = 4096;
const MIN_JPEG_QUALITY = 0.55;
const MIN_RENDER_SCALE = 0.85;
const TEXT_CHARS_THRESHOLD = 80;

const SIZE_LEVELS = {
  light: { quality: 0.82, scale: 1.35 },
  balanced: { quality: 0.7, scale: 1.15 },
  smaller: { quality: 0.6, scale: 1.0 },
};

const TAB_LABELS = {
  compress: {
    upload: 'Drop a PDF here or click to browse',
    hint: 'Smart hybrid compression',
    action: 'Compress & Download',
    loading: 'Compressing…',
  },
  merge: {
    upload: 'Drop PDFs here or click to add files',
    hint: 'Add multiple PDFs · drag to reorder',
    action: 'Merge & Download',
    loading: 'Merging…',
  },
  split: {
    upload: 'Drop a PDF here or click to browse',
    hint: 'Split every page to a zip, or extract a page range',
    action: 'Split & Download',
    loading: 'Splitting…',
  },
  edit: {
    upload: 'Drop a PDF here or click to browse',
    hint: 'Rotate, reorder, and mark up pages',
    action: 'Open editor',
    loading: 'Opening…',
  },
};

const tabs = document.querySelectorAll('.tab');
const fileInput = document.getElementById('fileInput');
const uploadZone = document.getElementById('uploadZone');
const uploadLabel = document.getElementById('uploadLabel');
const uploadHint = document.getElementById('uploadHint');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.getElementById('fileName');
const fileMeta = document.getElementById('fileMeta');
const fileDetect = document.getElementById('fileDetect');
const passwordSection = document.getElementById('passwordSection');
const passwordInput = document.getElementById('passwordInput');
const passwordBtn = document.getElementById('passwordBtn');
const mergeList = document.getElementById('mergeList');
const actionBtn = document.getElementById('actionBtn');
const status = document.getElementById('status');
const sizeSection = document.getElementById('sizeSection');
const sizeInputs = document.querySelectorAll('input[name="size"]');
const extractSection = document.getElementById('extractSection');
const extractPagesInput = document.getElementById('extractPagesInput');
const extractBtn = document.getElementById('extractBtn');

let currentTab = 'compress';
let pdfPassword = '';
let passwordCallback = null;

let selectedFile = null;
let pdfDoc = null;
let pageCount = 0;
let fileBytes = null;
let estimatedSize = null;
let pageTypes = [];

let mergeItems = [];
let dragSrcId = null;
let loadGeneration = 0;

function getSizeLevel() {
  return document.querySelector('input[name="size"]:checked').value;
}

function getCompressionSettings() {
  const level = SIZE_LEVELS[getSizeLevel()];
  return {
    quality: Math.max(level.quality, MIN_JPEG_QUALITY),
    scale: Math.max(level.scale, MIN_RENDER_SCALE),
  };
}

function setStatus(text, type = '') {
  if (!text) {
    status.hidden = true;
    status.textContent = '';
    status.className = 'status';
    return;
  }
  status.hidden = false;
  status.textContent = text;
  status.className = 'status' + (type ? ` ${type}` : '');
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatBeforeAfter(before, after) {
  if (after < before) {
    const pct = ((1 - after / before) * 100).toFixed(0);
    return `${formatSize(before)} → ${formatSize(after)} (saved ${pct}%)`;
  }
  return `${formatSize(before)} → ${formatSize(after)}`;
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

function outputFileName(suffix) {
  const base = selectedFile.name.replace(/\.pdf$/i, '') || 'document';
  return `${base}-${suffix}.pdf`;
}

function showPasswordPrompt(onUnlock) {
  passwordCallback = onUnlock;
  passwordSection.hidden = false;
  passwordInput.value = pdfPassword;
  passwordInput.focus();
}

function hidePasswordPrompt() {
  passwordSection.hidden = true;
  passwordCallback = null;
}

function cloneBytes(bytes) {
  if (bytes instanceof Uint8Array) return bytes.slice();
  return new Uint8Array(bytes).slice();
}

async function loadPdfJs(bytes, password) {
  const data = cloneBytes(bytes);
  return pdfjsLib.getDocument({
    data,
    password: password || undefined,
  }).promise;
}

async function loadPdfLib(bytes, password) {
  return PDFDocument.load(cloneBytes(bytes), {
    password: password || undefined,
    ignoreEncryption: !password,
    updateMetadata: false,
  });
}

function getPageRenderScale(page, targetScale) {
  const base = page.getViewport({ scale: 1 });
  const maxSide = Math.max(base.width, base.height);
  const capped = Math.min(targetScale, MAX_CANVAS_SIDE / maxSide);
  return Math.max(MIN_RENDER_SCALE, capped);
}

async function classifyPage(doc, pageNum) {
  const page = await doc.getPage(pageNum);
  const ops = await page.getOperatorList();
  const { OPS } = pdfjsLib;
  const imageOps = new Set(
    [
      OPS.paintImageXObject,
      OPS.paintJpegXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageXObjectRepeat,
    ].filter((op) => op != null)
  );
  if (ops.fnArray.some((fn) => imageOps.has(fn))) {
    return 'image';
  }

  const content = await page.getTextContent();
  const chars = content.items.reduce(
    (sum, item) => sum + (item.str || '').replace(/\s+/g, '').length,
    0
  );
  return chars >= TEXT_CHARS_THRESHOLD ? 'text' : 'image';
}

async function renderPageToCanvas(page, scale) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

async function canvasToJpegBytes(canvas, quality) {
  const blob = await new Promise((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

function countPageTypes() {
  const text = pageTypes.filter((t) => t === 'text').length;
  const image = pageTypes.filter((t) => t === 'image').length;
  return { text, image };
}

function updateFileMeta() {
  if (!selectedFile) return;

  let meta = `${formatSize(selectedFile.size)} · ${pageCount} page${pageCount === 1 ? '' : 's'}`;
  if (currentTab === 'compress' && estimatedSize != null) {
    meta += ` → ~${formatSize(estimatedSize)} est.`;
  }
  fileMeta.textContent = meta;

  if (currentTab === 'edit') {
    fileDetect.textContent = 'Opens in a full editor tab';
    return;
  }

  const { text, image } = countPageTypes();
  if (text && image) {
    fileDetect.textContent = `Hybrid: ${text} text + ${image} image page${image === 1 ? '' : 's'} ✨`;
  } else if (image) {
    fileDetect.textContent = 'Image/scan PDF — compressing photos 🖼️';
  } else {
    fileDetect.textContent = 'Text PDF — keeping text sharp ✨';
  }
}

function shouldShowSizeSection() {
  return currentTab === 'compress' && Boolean(selectedFile && pdfDoc);
}

function updateActionButton() {
  const labels = TAB_LABELS[currentTab];
  actionBtn.textContent = labels.action;

  if (currentTab === 'merge') {
    actionBtn.disabled = mergeItems.length < 2;
    return;
  }
  actionBtn.disabled = !selectedFile || !pdfDoc;
}

function updateExtractButton() {
  extractBtn.disabled =
    currentTab !== 'split' || !selectedFile || !pdfDoc || !fileBytes;
}

function updateTabUi() {
  const labels = TAB_LABELS[currentTab];
  uploadLabel.textContent = labels.upload;
  uploadHint.textContent = labels.hint;
  fileInput.multiple = currentTab === 'merge';
  mergeList.hidden = currentTab !== 'merge' || mergeItems.length === 0;
  sizeSection.hidden = !shouldShowSizeSection();
  extractSection.hidden = currentTab !== 'split';
  updateActionButton();
  updateExtractButton();
}

function restoreUiFromState() {
  if (currentTab === 'merge') {
    fileInfo.hidden = true;
    renderMergeList();
  } else if (selectedFile) {
    fileName.textContent = selectedFile.name;
    fileInfo.hidden = false;
    if (pdfDoc) {
      updateFileMeta();
    } else {
      fileMeta.textContent = `${formatSize(selectedFile.size)}${
        passwordCallback ? ' · password required 🔒' : ''
      }`;
      fileDetect.textContent = '';
    }
  } else {
    fileInfo.hidden = true;
  }
  updateTabUi();
}

function resetSingleFileState() {
  selectedFile = null;
  pdfDoc = null;
  pageCount = 0;
  fileBytes = null;
  estimatedSize = null;
  pageTypes = [];
  fileInfo.hidden = true;
  hidePasswordPrompt();
  updateTabUi();
}

function resetMergeState() {
  mergeItems = [];
  renderMergeList();
}

function switchTab(tab) {
  const sameTab = tab === currentTab;
  currentTab = tab;
  setStatus('');

  if (!sameTab) {
    fileInput.value = '';
  }

  tabs.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });

  restoreUiFromState();

  if (!sameTab && currentTab === 'compress' && selectedFile && pdfDoc) {
    if (pageTypes.length !== pageCount) {
      analyzePages(pdfDoc).then(() => {
        if (currentTab === 'compress') refreshEstimate();
      });
    } else {
      refreshEstimate();
    }
  }
}

async function analyzePages(doc) {
  pageTypes = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    if (doc.numPages > 8 && i % 3 === 1) {
      setStatus(`Analyzing page ${i}/${doc.numPages}…`, 'processing');
    }
    pageTypes.push(await classifyPage(doc, i));
  }
}

async function estimateHybridSize() {
  const { text, image } = countPageTypes();
  if (image === 0) {
    const saved = await loadPdfLib(fileBytes, pdfPassword);
    return (await saved.save({ useObjectStreams: true })).byteLength;
  }
  if (text === 0) {
    return estimateImageOnlySize();
  }
  const textPart = (fileBytes.byteLength * text) / pageCount * 0.88;
  const imagePart = ((await estimateImageOnlySize()) - 12000) * (image / pageCount);
  return Math.round(textPart + imagePart + 12000);
}

async function estimateImageOnlySize() {
  const { quality, scale } = getCompressionSettings();
  const page = await pdfDoc.getPage(1);
  const renderScale = getPageRenderScale(page, scale);
  const canvas = await renderPageToCanvas(page, renderScale);
  const jpegBytes = await canvasToJpegBytes(canvas, quality);
  return Math.round(12000 + jpegBytes.byteLength * pageCount * 1.08);
}

async function refreshEstimate() {
  if (!selectedFile || !pdfDoc || currentTab !== 'compress') return;

  estimatedSize = null;
  updateFileMeta();
  setStatus('Estimating output size…', 'processing');

  try {
    estimatedSize = await estimateHybridSize();
    updateFileMeta();
    setStatus('');
  } catch (err) {
    console.warn('Size estimate failed:', err);
    setStatus('');
  }
}

async function openSinglePdf(file, password) {
  const buffer = await file.arrayBuffer();
  fileBytes = new Uint8Array(buffer).slice();
  pdfDoc = await loadPdfJs(fileBytes.slice(), password);
  pageCount = pdfDoc.numPages;
  if (currentTab === 'edit') {
    pageTypes = [];
  } else {
    await analyzePages(pdfDoc);
  }
}

async function handleSingleFile(file, password = pdfPassword) {
  if (!isPdfFile(file)) {
    setStatus('Please choose a valid PDF file', 'error');
    return;
  }

  const gen = ++loadGeneration;
  selectedFile = file;
  actionBtn.disabled = true;
  fileName.textContent = file.name;
  fileInfo.hidden = false;
  fileMeta.textContent = `${formatSize(file.size)} · Loading…`;
  fileDetect.textContent = '';
  setStatus('Loading PDF…', 'processing');

  try {
    await openSinglePdf(file, password);
    if (gen !== loadGeneration) return;

    pdfPassword = password || '';
    hidePasswordPrompt();

    updateFileMeta();

    if (currentTab === 'compress') {
      await refreshEstimate();
    }
    if (gen !== loadGeneration) return;

    updateTabUi();
    setStatus('');
  } catch (err) {
    if (gen !== loadGeneration) return;

    if (isPasswordError(err)) {
      pdfDoc = null;
      fileMeta.textContent = `${formatSize(file.size)} · password required 🔒`;
      fileDetect.textContent = '';
      showPasswordPrompt(() => handleSingleFile(file, passwordInput.value));
      setStatus('This PDF is password-protected', 'processing');
      updateTabUi();
      return;
    }
    console.error('PDF load failed:', err);
    resetSingleFileState();
    setStatus('Could not read this PDF — try another file', 'error');
  }
}

function renderMergeList() {
  mergeList.innerHTML = '';
  mergeList.hidden = currentTab !== 'merge' || mergeItems.length === 0;

  mergeItems.forEach((item, index) => {
    const li = document.createElement('li');
    li.className = 'merge-item';
    li.draggable = true;
    li.dataset.id = item.id;
    li.innerHTML = `
      <span class="merge-handle" title="Drag to reorder">⠿</span>
      <span class="merge-name">${index + 1}. ${item.name}</span>
      <span class="merge-meta">${item.pageCount} pg · ${formatSize(item.size)}</span>
      <button type="button" class="merge-remove" title="Remove">×</button>
    `;

    li.addEventListener('dragstart', () => {
      dragSrcId = item.id;
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      dragSrcId = null;
      li.classList.remove('dragging');
    });
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      li.classList.add('drag-over');
    });
    li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drag-over');
      if (!dragSrcId || dragSrcId === item.id) return;
      const from = mergeItems.findIndex((m) => m.id === dragSrcId);
      const to = mergeItems.findIndex((m) => m.id === item.id);
      const [moved] = mergeItems.splice(from, 1);
      mergeItems.splice(to, 0, moved);
      renderMergeList();
      updateActionButton();
    });

    li.querySelector('.merge-remove').addEventListener('click', () => {
      mergeItems = mergeItems.filter((m) => m.id !== item.id);
      renderMergeList();
      updateActionButton();
    });

    mergeList.appendChild(li);
  });
}

async function addMergeFile(file, password = pdfPassword) {
  if (!isPdfFile(file)) return;

  try {
    const buffer = await file.arrayBuffer();
    const bytesCopy = new Uint8Array(buffer).slice();
    const doc = await loadPdfJs(bytesCopy.slice(), password);
    mergeItems.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      bytes: bytesCopy,
      name: file.name,
      size: file.size,
      pageCount: doc.numPages,
      password: password || '',
    });
    renderMergeList();
    updateActionButton();
    setStatus('');
    hidePasswordPrompt();
  } catch (err) {
    if (isPasswordError(err)) {
      selectedFile = file;
      showPasswordPrompt(async () => {
        pdfPassword = passwordInput.value;
        await addMergeFile(file, pdfPassword);
      });
      setStatus(`Password needed for "${file.name}"`, 'processing');
      return;
    }
    setStatus(`Could not add "${file.name}"`, 'error');
  }
}

async function handleFiles(files) {
  const list = Array.from(files).filter(isPdfFile);
  if (!list.length) {
    setStatus('Please choose valid PDF file(s)', 'error');
    return;
  }

  if (currentTab === 'merge') {
    for (const file of list) {
      await addMergeFile(file);
    }
    return;
  }

  await handleSingleFile(list[0]);
}

async function buildHybridPdf(onProgress) {
  const srcPdf = await loadPdfLib(fileBytes, pdfPassword);
  const outPdf = await PDFDocument.create();
  const { quality, scale } = getCompressionSettings();

  for (let i = 0; i < pageCount; i += 1) {
    onProgress(i + 1);
    if (pageTypes[i] === 'text') {
      const [copied] = await outPdf.copyPages(srcPdf, [i]);
      outPdf.addPage(copied);
    } else {
      const page = await pdfDoc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      const renderScale = getPageRenderScale(page, scale);
      const canvas = await renderPageToCanvas(page, renderScale);
      const jpegBytes = await canvasToJpegBytes(canvas, quality);
      const img = await outPdf.embedJpg(jpegBytes);
      const newPage = outPdf.addPage([vp.width, vp.height]);
      newPage.drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
    }
  }

  return outPdf.save({ useObjectStreams: true });
}

async function runCompress() {
  if (!selectedFile || !pdfDoc) return;

  actionBtn.disabled = true;
  actionBtn.classList.add('loading');
  actionBtn.textContent = TAB_LABELS.compress.loading;
  const beforeBytes = selectedFile.size;

  try {
    const saved = await buildHybridPdf((n) => {
      setStatus(`Processing page ${n}/${pageCount}…`, 'processing');
    });
    const blob = new Blob([saved], { type: 'application/pdf' });
    downloadBlob(blob, outputFileName('compressed'));

    const afterBytes = blob.size;
    const summary = formatBeforeAfter(beforeBytes, afterBytes);
    fileMeta.textContent = summary;
    setStatus(`Done! ${summary} 💕`, 'success');
  } catch (err) {
    console.error('Compression failed:', err);
    if (isPasswordError(err)) {
      showPasswordPrompt(() => runCompress());
      setStatus('Wrong password — try again', 'error');
    } else {
      setStatus(`Compression failed: ${err.message || 'unknown error'}`, 'error');
    }
  } finally {
    actionBtn.classList.remove('loading');
    updateActionButton();
  }
}

async function runMerge() {
  if (mergeItems.length < 2) return;

  actionBtn.disabled = true;
  actionBtn.classList.add('loading');
  actionBtn.textContent = TAB_LABELS.merge.loading;
  const beforeBytes = mergeItems.reduce((sum, item) => sum + item.size, 0);

  try {
    const merged = await PDFDocument.create();

    for (let i = 0; i < mergeItems.length; i += 1) {
      const item = mergeItems[i];
      setStatus(`Merging file ${i + 1}/${mergeItems.length}…`, 'processing');
      const pdf = await loadPdfLib(item.bytes, item.password);
      const indices = pdf.getPageIndices();
      const pages = await merged.copyPages(pdf, indices);
      pages.forEach((page) => merged.addPage(page));
    }

    const saved = await merged.save({ useObjectStreams: true });
    const blob = new Blob([saved], { type: 'application/pdf' });
    downloadBlob(blob, 'merged.pdf');

    const summary = formatBeforeAfter(beforeBytes, blob.size);
    setStatus(`Done! ${summary} 💕`, 'success');
  } catch (err) {
    console.error('Merge failed:', err);
    setStatus(`Merge failed: ${err.message || 'unknown error'}`, 'error');
  } finally {
    actionBtn.classList.remove('loading');
    updateActionButton();
  }
}

/** Parse "1,3,5-8" into 1-based page numbers within 1..total. Empty → []; invalid → null. */
function parsePageSpec(spec, total) {
  const raw = String(spec || '').trim();
  if (!raw) return [];
  const pages = new Set();
  for (const part of raw.split(/[,，\s]+/).filter(Boolean)) {
    const range = part.match(/^(\d+)\s*[-–—~至到]\s*(\d+)$/);
    if (range) {
      let a = Number(range[1]);
      let b = Number(range[2]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
      if (a > b) [a, b] = [b, a];
      for (let p = a; p <= b; p += 1) {
        if (p < 1 || p > total) return null;
        pages.add(p);
      }
      continue;
    }
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 1 || n > total) return null;
    pages.add(n);
  }
  return [...pages].sort((a, b) => a - b);
}

async function runExtract() {
  if (!selectedFile || !fileBytes || !pdfDoc) return;

  const total = pageCount || pdfDoc.numPages;
  const pages = parsePageSpec(extractPagesInput?.value || '', total);
  if (!pages || !pages.length) {
    setStatus(`Enter pages between 1 and ${total} (e.g. 1,3,5-8)`, 'error');
    return;
  }

  extractBtn.disabled = true;
  extractBtn.classList.add('loading');
  extractBtn.textContent = 'Extracting…';
  const beforeBytes = selectedFile.size;

  try {
    setStatus(`Extracting ${pages.length} page${pages.length === 1 ? '' : 's'}…`, 'processing');
    const src = await loadPdfLib(fileBytes, pdfPassword);
    const out = await PDFDocument.create();
    const indices = pages.map((p) => p - 1);
    const copied = await out.copyPages(src, indices);
    copied.forEach((page) => out.addPage(page));
    const saved = await out.save({ useObjectStreams: true });
    const blob = new Blob([saved], { type: 'application/pdf' });
    const base = selectedFile.name.replace(/\.pdf$/i, '') || 'document';
    const tag =
      pages.length <= 6 ? pages.join('-') : `${pages[0]}-etc-${pages.length}p`;
    downloadBlob(blob, `${base}-pages-${tag}.pdf`);
    const summary = formatBeforeAfter(beforeBytes, blob.size);
    setStatus(
      `Done! Extracted ${pages.length} page${pages.length === 1 ? '' : 's'} · ${summary} 💕`,
      'success'
    );
  } catch (err) {
    console.error('Extract failed:', err);
    if (isPasswordError(err)) {
      showPasswordPrompt(() => runExtract());
      setStatus('Wrong password — try again', 'error');
    } else {
      setStatus(`Extract failed: ${err.message || 'unknown error'}`, 'error');
    }
  } finally {
    extractBtn.classList.remove('loading');
    extractBtn.textContent = 'Extract & Download';
    updateExtractButton();
  }
}

async function runSplit() {
  if (!selectedFile || !fileBytes) return;

  actionBtn.disabled = true;
  actionBtn.classList.add('loading');
  actionBtn.textContent = TAB_LABELS.split.loading;
  const beforeBytes = selectedFile.size;

  try {
    const src = await loadPdfLib(fileBytes, pdfPassword);
    const total = src.getPageCount();
    const zip = new JSZip();
    const base = selectedFile.name.replace(/\.pdf$/i, '') || 'document';

    for (let i = 0; i < total; i += 1) {
      setStatus(`Splitting page ${i + 1}/${total}…`, 'processing');
      const single = await PDFDocument.create();
      const [page] = await single.copyPages(src, [i]);
      single.addPage(page);
      const bytes = await single.save();
      zip.file(`${base}-page-${String(i + 1).padStart(2, '0')}.pdf`, bytes);
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(zipBlob, `${base}-split.zip`);

    const summary = formatBeforeAfter(beforeBytes, zipBlob.size);
    setStatus(`Done! ${total} pages → zip · ${summary} 💕`, 'success');
  } catch (err) {
    console.error('Split failed:', err);
    if (isPasswordError(err)) {
      showPasswordPrompt(() => runSplit());
      setStatus('Wrong password — try again', 'error');
    } else {
      setStatus(`Split failed: ${err.message || 'unknown error'}`, 'error');
    }
  } finally {
    actionBtn.classList.remove('loading');
    updateActionButton();
  }
}

const HANDOFF_DB = 'alanni-pdf';
const HANDOFF_STORE = 'handoff';
const HANDOFF_KEY = 'current';

function openHandoffDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDOFF_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDOFF_STORE)) {
        req.result.createObjectStore(HANDOFF_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveHandoff(record) {
  const db = await openHandoffDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDOFF_STORE, 'readwrite');
    tx.objectStore(HANDOFF_STORE).put(record, HANDOFF_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function runEdit() {
  if (!selectedFile || !fileBytes || !pdfDoc) return;

  actionBtn.disabled = true;
  actionBtn.classList.add('loading');
  actionBtn.textContent = TAB_LABELS.edit.loading;

  try {
    await saveHandoff({
      name: selectedFile.name,
      bytes: fileBytes.slice(),
      password: pdfPassword || '',
    });
    await chrome.tabs.create({ url: chrome.runtime.getURL('editor/editor.html') });
    setStatus('Editor opened in a new tab', 'success');
  } catch (err) {
    console.error(err);
    setStatus('Could not open the editor', 'error');
  } finally {
    actionBtn.classList.remove('loading');
    updateActionButton();
  }
}

function runAction() {
  if (currentTab === 'compress') runCompress();
  else if (currentTab === 'merge') runMerge();
  else if (currentTab === 'edit') runEdit();
  else runSplit();
}

tabs.forEach((tab) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});

sizeInputs.forEach((input) => {
  input.addEventListener('change', () => {
    if (currentTab === 'compress' && pdfDoc && pageTypes.some((t) => t === 'image')) {
      refreshEstimate();
    }
  });
});

passwordBtn.addEventListener('click', () => {
  pdfPassword = passwordInput.value;
  if (passwordCallback) passwordCallback();
});

passwordInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') passwordBtn.click();
});

fileInput.addEventListener('click', () => {
  // Allow picking the same file again; memory state stays until a new file is chosen.
  fileInput.value = '';
});

fileInput.addEventListener('cancel', () => {
  restoreUiFromState();
});

fileInput.addEventListener('change', () => {
  if (!fileInput.files?.length) {
    restoreUiFromState();
    return;
  }
  handleFiles(fileInput.files);
});

uploadZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  uploadZone.classList.add('dragover');
});

uploadZone.addEventListener('dragleave', () => {
  uploadZone.classList.remove('dragover');
});

uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadZone.classList.remove('dragover');
  if (e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files);
});

actionBtn.addEventListener('click', runAction);

extractBtn.addEventListener('click', () => {
  runExtract();
});

extractPagesInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    runExtract();
  }
});

const THEME_STORAGE_KEY = 'alanniTheme';
const DEFAULT_THEME = 'pink';
const themeInputs = document.querySelectorAll('input[name="theme"]');

function applyTheme(theme) {
  document.body.dataset.theme = theme;
}

function saveTheme(theme) {
  chrome.storage.local.set({ [THEME_STORAGE_KEY]: theme });
}

function initTheme() {
  chrome.storage.local.get(THEME_STORAGE_KEY, (result) => {
    const theme = result[THEME_STORAGE_KEY] || DEFAULT_THEME;
    const input = document.querySelector(`input[name="theme"][value="${theme}"]`);
    if (input) input.checked = true;
    applyTheme(theme);
  });
}

themeInputs.forEach((input) => {
  input.addEventListener('change', () => {
    if (input.checked) {
      applyTheme(input.value);
      saveTheme(input.value);
    }
  });
});

initTheme();
updateTabUi();
