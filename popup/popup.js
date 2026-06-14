import * as pdfjsLib from '../lib/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  'lib/pdf.worker.min.mjs'
);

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

function resetPreview() {
  previewPlaceholder.hidden = false;
  previewCanvas.hidden = true;
  const ctx = previewCanvas.getContext('2d');
  ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
}

function updateQualitySection() {
  qualitySection.hidden = getMode() !== 'image';
}

async function renderPreviewPage(pageNum) {
  const page = await pdfDoc.getPage(pageNum);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxWidth = 340;
  const scale = maxWidth / baseViewport.width;
  const viewport = page.getViewport({ scale });

  previewCanvas.width = viewport.width;
  previewCanvas.height = viewport.height;

  await page.render({
    canvasContext: previewCanvas.getContext('2d'),
    viewport,
  }).promise;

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
    const loadingTask = pdfjsLib.getDocument({ data });
    pdfDoc = await loadingTask.promise;
    pageCount = pdfDoc.numPages;

    fileMeta.textContent = `${formatSize(file.size)} · ${pageCount} page${pageCount === 1 ? '' : 's'}`;
    await renderPreviewPage(1);

    compressBtn.disabled = false;
    setStatus(`Loaded "${file.name}" — ready to compress`);
  } catch {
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

function runFakeCompress() {
  if (!selectedFile || !pdfDoc) return;

  compressBtn.disabled = true;
  compressBtn.classList.add('loading');
  compressBtn.textContent = 'Compressing…';

  const mode = getMode();
  const total = pageCount;
  let step = 0;

  setStatus(`Processing page 1/${total}…`, 'processing');

  const timer = setInterval(() => {
    step += 1;
    if (step < total) {
      setStatus(`Processing page ${step + 1}/${total}…`, 'processing');
      return;
    }

    clearInterval(timer);
    resetProcessingState();

    const modeLabel = mode === 'text' ? 'text-friendly' : 'image';
    setStatus(`Done! (${modeLabel} mode — download coming next step 💕)`, 'success');
  }, 400);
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

compressBtn.addEventListener('click', runFakeCompress);

updateQualitySection();
