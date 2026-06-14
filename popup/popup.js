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
let fakePageCount = 0;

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

function updateQualitySection() {
  const show = getMode() === 'image';
  qualitySection.hidden = !show;
}

function drawFakePreview() {
  previewPlaceholder.hidden = true;
  previewCanvas.hidden = false;

  const ctx = previewCanvas.getContext('2d');
  previewCanvas.width = 280;
  previewCanvas.height = 160;

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 280, 160);
  ctx.strokeStyle = '#e8b4d4';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, 256, 136);

  ctx.fillStyle = '#6b4c8a';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText('Preview placeholder', 24, 40);
  ctx.fillStyle = '#a87bb5';
  ctx.font = '12px sans-serif';
  ctx.fillText(selectedFile.name, 24, 62);
  ctx.fillText(`${fakePageCount} page(s) — real render in Step 6`, 24, 82);
  ctx.font = '20px sans-serif';
  ctx.fillText('💕', 240, 36);
}

function handleFile(file) {
  if (!file || file.type !== 'application/pdf') {
    setStatus('Please choose a valid PDF file', 'error');
    return;
  }

  selectedFile = file;
  fakePageCount = Math.max(1, (Math.floor(file.size / 50000) % 12) + 1);

  fileName.textContent = file.name;
  fileMeta.textContent = `${formatSize(file.size)} · ${fakePageCount} pages (estimated)`;
  fileInfo.hidden = false;

  compressBtn.disabled = false;
  drawFakePreview();
  setStatus(`Loaded "${file.name}" — ready to compress`);
}

function resetProcessingState() {
  compressBtn.classList.remove('loading');
  compressBtn.disabled = false;
  compressBtn.textContent = 'Compress & Download';
}

function runFakeCompress() {
  if (!selectedFile) return;

  compressBtn.disabled = true;
  compressBtn.classList.add('loading');
  compressBtn.textContent = 'Compressing…';

  const mode = getMode();
  const total = fakePageCount;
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
    setStatus(`Done! (${modeLabel} mode — fake download for now 💕)`, 'success');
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
