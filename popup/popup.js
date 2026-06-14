/* global pdfjsLib, jspdf, PDFLib */

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  'lib/pdf.worker.min.js'
);

const { jsPDF } = jspdf;
const { PDFDocument } = PDFLib;

const MAX_CANVAS_SIDE = 4096;
const MIN_JPEG_QUALITY = 0.55;
const MIN_RENDER_SCALE = 0.85;
const TEXT_CHARS_THRESHOLD = 80;

const SIZE_LEVELS = {
  light: { quality: 0.82, scale: 1.35, label: 'Light' },
  balanced: { quality: 0.7, scale: 1.15, label: 'Balanced' },
  smaller: { quality: 0.6, scale: 1.0, label: 'Smaller' },
};

const fileInput = document.getElementById('fileInput');
const uploadZone = document.getElementById('uploadZone');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.getElementById('fileName');
const fileMeta = document.getElementById('fileMeta');
const fileDetect = document.getElementById('fileDetect');
const compressBtn = document.getElementById('compressBtn');
const status = document.getElementById('status');
const sizeSection = document.getElementById('sizeSection');
const sizeInputs = document.querySelectorAll('input[name="size"]');

let selectedFile = null;
let pdfDoc = null;
let pageCount = 0;
let pdfType = 'text';
let fileBytes = null;
let estimatedSize = null;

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

function isPdfFile(file) {
  return (
    file &&
    (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))
  );
}

function outputFileName() {
  const base = selectedFile.name.replace(/\.pdf$/i, '') || 'document';
  return `${base}-alanni-compressed.pdf`;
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

function updateFileMeta() {
  if (!selectedFile) return;

  let meta = `${formatSize(selectedFile.size)} · ${pageCount} page${pageCount === 1 ? '' : 's'}`;
  if (estimatedSize != null) {
    meta += ` → ~${formatSize(estimatedSize)} est.`;
  }
  fileMeta.textContent = meta;

  fileDetect.textContent =
    pdfType === 'text'
      ? 'Text PDF — will keep text sharp ✨'
      : 'Image/scan PDF — will compress photos 🖼️';

  sizeSection.hidden = pdfType === 'text';
}

function getPageRenderScale(page, targetScale) {
  const base = page.getViewport({ scale: 1 });
  const maxSide = Math.max(base.width, base.height);
  const capped = Math.min(targetScale, MAX_CANVAS_SIDE / maxSide);
  return Math.max(MIN_RENDER_SCALE, capped);
}

async function detectPdfType(doc) {
  const pagesToCheck = Math.min(doc.numPages, 3);
  let totalChars = 0;

  for (let i = 1; i <= pagesToCheck; i += 1) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const chars = content.items.reduce(
      (sum, item) => sum + (item.str || '').replace(/\s+/g, '').length,
      0
    );
    totalChars += chars;
  }

  const avgChars = totalChars / pagesToCheck;
  return avgChars >= TEXT_CHARS_THRESHOLD ? 'text' : 'image';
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

function dataUrlByteSize(dataUrl) {
  const base64 = dataUrl.split(',')[1] || '';
  return Math.ceil((base64.length * 3) / 4);
}

async function estimateTextSize(bytes) {
  const pdf = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const saved = await pdf.save({ useObjectStreams: true });
  return saved.byteLength;
}

async function estimateImageSize() {
  const { quality, scale } = getCompressionSettings();
  const page = await pdfDoc.getPage(1);
  const renderScale = getPageRenderScale(page, scale);
  const canvas = await renderPageToCanvas(page, renderScale);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const pageBytes = dataUrlByteSize(dataUrl);
  const pdfOverhead = 12000;
  return Math.round(pdfOverhead + pageBytes * pageCount * 1.08);
}

async function refreshEstimate() {
  if (!selectedFile || !pdfDoc) return;

  estimatedSize = null;
  updateFileMeta();
  setStatus('Estimating output size…', 'processing');

  try {
    if (pdfType === 'text') {
      estimatedSize = await estimateTextSize(fileBytes);
    } else {
      estimatedSize = await estimateImageSize();
    }
    updateFileMeta();
    setStatus('');
  } catch (err) {
    console.warn('Size estimate failed:', err);
    setStatus('');
  }
}

async function handleFile(file) {
  if (!isPdfFile(file)) {
    setStatus('Please choose a valid PDF file', 'error');
    return;
  }

  selectedFile = file;
  pdfDoc = null;
  pageCount = 0;
  pdfType = 'text';
  fileBytes = null;
  estimatedSize = null;
  compressBtn.disabled = true;
  fileInfo.hidden = true;
  setStatus('Loading PDF…', 'processing');

  try {
    fileBytes = await file.arrayBuffer();
    const data = new Uint8Array(fileBytes);
    pdfDoc = await pdfjsLib.getDocument({ data }).promise;
    pageCount = pdfDoc.numPages;
    pdfType = await detectPdfType(pdfDoc);

    fileName.textContent = file.name;
    fileInfo.hidden = false;
    updateFileMeta();

    await refreshEstimate();
    compressBtn.disabled = false;
  } catch (err) {
    console.error('PDF load failed:', err);
    selectedFile = null;
    pdfDoc = null;
    fileBytes = null;
    fileInfo.hidden = true;
    setStatus('Could not read this PDF — try another file', 'error');
  }
}

function resetProcessingState() {
  compressBtn.classList.remove('loading');
  compressBtn.disabled = !selectedFile;
  compressBtn.textContent = 'Compress & Download';
}

async function compressTextFriendly() {
  const pdf = await PDFDocument.load(fileBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  setStatus('Optimizing PDF…', 'processing');
  const saved = await pdf.save({ useObjectStreams: true });
  const blob = new Blob([saved], { type: 'application/pdf' });
  downloadBlob(blob, outputFileName());

  const savedPct = ((1 - blob.size / selectedFile.size) * 100).toFixed(0);
  const delta =
    blob.size < selectedFile.size
      ? `saved ~${savedPct}%`
      : 'already pretty lean';
  setStatus(`Done! Download ready (${delta}) 💕`, 'success');
}

async function compressAsImages() {
  const { quality, scale } = getCompressionSettings();
  let doc = null;

  for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
    setStatus(`Rendering page ${pageNum}/${pageCount}…`, 'processing');

    const page = await pdfDoc.getPage(pageNum);
    const pageSize = page.getViewport({ scale: 1 });
    const widthPt = pageSize.width;
    const heightPt = pageSize.height;
    const orientation = widthPt > heightPt ? 'landscape' : 'portrait';
    const renderScale = getPageRenderScale(page, scale);

    const canvas = await renderPageToCanvas(page, renderScale);
    const imageData = canvas.toDataURL('image/jpeg', quality);

    if (pageNum === 1) {
      doc = new jsPDF({
        orientation,
        unit: 'pt',
        format: [widthPt, heightPt],
        compress: true,
      });
    } else {
      doc.addPage([widthPt, heightPt], orientation);
    }

    doc.addImage(imageData, 'JPEG', 0, 0, widthPt, heightPt, undefined, 'FAST');
  }

  setStatus('Building compressed PDF…', 'processing');
  doc.save(outputFileName());
  setStatus('Done! Download started 💕', 'success');
}

async function runCompress() {
  if (!selectedFile || !pdfDoc) return;

  compressBtn.disabled = true;
  compressBtn.classList.add('loading');
  compressBtn.textContent = 'Compressing…';

  try {
    if (pdfType === 'text') {
      await compressTextFriendly();
    } else {
      await compressAsImages();
    }
  } catch (err) {
    console.error('Compression failed:', err);
    setStatus(`Compression failed: ${err.message || 'unknown error'}`, 'error');
  } finally {
    resetProcessingState();
  }
}

sizeInputs.forEach((input) => {
  input.addEventListener('change', () => {
    if (pdfType === 'image' && pdfDoc) refreshEstimate();
  });
});

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleFile(fileInput.files[0]);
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
  if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
});

compressBtn.addEventListener('click', runCompress);
