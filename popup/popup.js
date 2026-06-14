/* global pdfjsLib, jspdf, PDFLib */

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  'lib/pdf.worker.min.js'
);

const { jsPDF } = jspdf;
const { PDFDocument } = PDFLib;

const RENDER_SCALE = 1.5;
const MAX_CANVAS_SIDE = 4096;

const fileInput = document.getElementById('fileInput');
const uploadZone = document.getElementById('uploadZone');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.getElementById('fileName');
const fileMeta = document.getElementById('fileMeta');
const qualitySection = document.getElementById('qualitySection');
const qualitySlider = document.getElementById('qualitySlider');
const qualityValue = document.getElementById('qualityValue');
const previewPlaceholder = document.getElementById('previewPlaceholder');
const previewCanvas = document.getElementById('previewCanvas');
const compressBtn = document.getElementById('compressBtn');
const status = document.getElementById('status');
const modeInputs = document.querySelectorAll('input[name="mode"]');

let selectedFile = null;
let pdfDoc = null;
let pageCount = 0;

function getMode() {
  return document.querySelector('input[name="mode"]:checked').value;
}

function setStatus(text, type = '') {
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

function resetPreview() {
  previewPlaceholder.hidden = false;
  previewCanvas.hidden = true;
  const ctx = previewCanvas.getContext('2d');
  ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
}

function updateQualitySection() {
  qualitySection.hidden = getMode() !== 'image';
}

function getPageRenderScale(page) {
  const base = page.getViewport({ scale: 1 });
  const maxSide = Math.max(base.width, base.height);
  if (maxSide * RENDER_SCALE <= MAX_CANVAS_SIDE) return RENDER_SCALE;
  return Math.max(0.4, MAX_CANVAS_SIDE / maxSide);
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

async function renderPreviewPage(pageNum) {
  const page = await pdfDoc.getPage(pageNum);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxWidth = 340;
  const scale = maxWidth / baseViewport.width;
  const viewport = page.getViewport({ scale });

  previewCanvas.width = Math.floor(viewport.width);
  previewCanvas.height = Math.floor(viewport.height);

  const ctx = previewCanvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  previewPlaceholder.hidden = true;
  previewCanvas.hidden = false;
}

async function handleFile(file) {
  if (!isPdfFile(file)) {
    setStatus('Please choose a valid PDF file', 'error');
    return;
  }

  selectedFile = file;
  pdfDoc = null;
  pageCount = 0;
  compressBtn.disabled = true;
  fileInfo.hidden = true;
  resetPreview();

  fileName.textContent = file.name;
  fileMeta.textContent = `${formatSize(file.size)} · loading…`;
  fileInfo.hidden = false;
  setStatus('Loading PDF…', 'processing');

  try {
    const data = new Uint8Array(await file.arrayBuffer());
    pdfDoc = await pdfjsLib.getDocument({ data }).promise;
    pageCount = pdfDoc.numPages;

    fileMeta.textContent = `${formatSize(file.size)} · ${pageCount} page${pageCount === 1 ? '' : 's'}`;
    await renderPreviewPage(1);

    compressBtn.disabled = false;
    setStatus(`Loaded "${file.name}" — ready to compress`);
  } catch (err) {
    console.error('PDF load failed:', err);
    selectedFile = null;
    pdfDoc = null;
    fileInfo.hidden = true;
    resetPreview();
    setStatus('Could not read this PDF — try another file', 'error');
  }
}

function resetProcessingState() {
  compressBtn.classList.remove('loading');
  compressBtn.disabled = !selectedFile;
  compressBtn.textContent = 'Compress & Download';
}

async function compressTextFriendly() {
  const originalBytes = await selectedFile.arrayBuffer();
  const pdf = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  setStatus('Optimizing PDF structure…', 'processing');
  const saved = await pdf.save({ useObjectStreams: true });
  const blob = new Blob([saved], { type: 'application/pdf' });
  downloadBlob(blob, outputFileName());

  const savedPct = ((1 - blob.size / selectedFile.size) * 100).toFixed(0);
  const delta =
    blob.size < selectedFile.size
      ? `saved ~${savedPct}%`
      : 'already pretty lean';
  setStatus(`Done! Text-friendly download ready (${delta}) 💕`, 'success');
}

async function compressAsImages() {
  const quality = Number(qualitySlider.value) / 100;
  let doc = null;

  for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
    setStatus(`Rendering page ${pageNum}/${pageCount}…`, 'processing');

    const page = await pdfDoc.getPage(pageNum);
    const pageSize = page.getViewport({ scale: 1 });
    const widthPt = pageSize.width;
    const heightPt = pageSize.height;
    const orientation = widthPt > heightPt ? 'landscape' : 'portrait';
    const scale = getPageRenderScale(page);

    const canvas = await renderPageToCanvas(page, scale);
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
  setStatus('Done! Max compression download started 💕', 'success');
}

async function runCompress() {
  if (!selectedFile || !pdfDoc) return;

  compressBtn.disabled = true;
  compressBtn.classList.add('loading');
  compressBtn.textContent = 'Compressing…';

  try {
    if (getMode() === 'text') {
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

modeInputs.forEach((input) => {
  input.addEventListener('change', updateQualitySection);
});

qualitySlider.addEventListener('input', () => {
  qualityValue.textContent = `${qualitySlider.value}%`;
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

updateQualitySection();
