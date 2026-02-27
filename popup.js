const stateIdle = document.getElementById("state-idle");
const stateCapturing = document.getElementById("state-capturing");
const stateDone = document.getElementById("state-done");
const btnCapture = document.getElementById("btn-capture");
const btnDownloadZip = document.getElementById("btn-download-zip");
const btnNewCapture = document.getElementById("btn-new-capture");
const toggleHideFixed = document.getElementById("toggle-hide-fixed");
const progressText = document.getElementById("progress-text");
const thumbnailGrid = document.getElementById("thumbnail-grid");
const copyButtonsContainer = document.getElementById("copy-buttons");
const toast = document.getElementById("toast");

// Conservative max canvas height that works on all Chrome platforms/GPUs.
// Chrome's hard max is 32,767px but many GPUs cap at 16,384px.
const MAX_CANVAS_HEIGHT = 16384;

let currentTabId = null;
let screenshots = [];

// --- State transitions ---

function showState(state) {
  stateIdle.classList.add("hidden");
  stateCapturing.classList.add("hidden");
  stateDone.classList.add("hidden");
  state.classList.remove("hidden");
}

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.remove("hidden");
  toast.classList.add("visible");
  setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => toast.classList.add("hidden"), 200);
  }, 1500);
}

// --- Capture ---

btnCapture.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  currentTabId = tab.id;
  showState(stateCapturing);
  progressText.textContent = "Preparing...";

  chrome.runtime.sendMessage({
    action: "start-capture-from-popup",
    tabId: tab.id,
    hideFixed: toggleHideFixed.checked,
  });
});

// Listen for progress and completion from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === "capture-progress" && msg.tabId === currentTabId) {
    progressText.textContent = `Capturing ${msg.index + 1} of ${msg.total}...`;
  }
  if (msg.action === "capture-finished" && msg.tabId === currentTabId) {
    loadScreenshots();
  }
});

async function loadScreenshots() {
  const response = await chrome.runtime.sendMessage({
    action: "get-screenshots",
    tabId: currentTabId,
  });

  screenshots = response.screenshots || [];

  if (screenshots.length === 0) {
    showState(stateIdle);
    return;
  }

  renderThumbnails();
  await renderCopyButtons();
  showState(stateDone);
}

function renderThumbnails() {
  thumbnailGrid.innerHTML = "";

  screenshots.forEach((dataUrl, i) => {
    const wrapper = document.createElement("div");
    wrapper.className = "thumbnail";

    const img = document.createElement("img");
    img.src = dataUrl;
    img.alt = `Screenshot ${i + 1}`;

    const index = document.createElement("span");
    index.className = "thumbnail-index";
    index.textContent = i + 1;

    wrapper.appendChild(img);
    wrapper.appendChild(index);

    wrapper.addEventListener("click", () => copySingleImage(dataUrl, i));

    thumbnailGrid.appendChild(wrapper);
  });
}

// --- Chunked lossless copy ---

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function renderCopyButtons() {
  copyButtonsContainer.innerHTML = "";

  // Load all images to read their pixel heights
  const images = await Promise.all(screenshots.map(loadImage));

  // Group into chunks that fit within the safe canvas max height
  const chunks = [];
  let currentChunk = [];
  let currentHeight = 0;

  for (let i = 0; i < images.length; i++) {
    const h = images[i].naturalHeight;

    if (currentHeight + h > MAX_CANVAS_HEIGHT && currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentHeight = 0;
    }
    currentChunk.push(i);
    currentHeight += h;
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const totalChunks = chunks.length;

  chunks.forEach((chunkIndices, chunkIdx) => {
    const btn = document.createElement("button");
    btn.className = "btn btn-copy";

    if (totalChunks === 1) {
      btn.textContent = "Copy Image";
    } else {
      btn.textContent = `Copy ${chunkIdx + 1}/${totalChunks}`;
    }

    btn.addEventListener("click", () =>
      handleCopyChunk(btn, chunkIndices, images, chunkIdx, totalChunks)
    );

    copyButtonsContainer.appendChild(btn);
  });
}

async function handleCopyChunk(btn, chunkIndices, images, chunkIdx, totalChunks) {
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Stitching...";

  try {
    const chunkImages = chunkIndices.map((i) => images[i]);
    const totalWidth = chunkImages[0].naturalWidth;
    const totalHeight = chunkImages.reduce((sum, img) => sum + img.naturalHeight, 0);

    const canvas = document.createElement("canvas");
    canvas.width = totalWidth;
    canvas.height = totalHeight;
    const ctx = canvas.getContext("2d");

    let y = 0;
    for (const img of chunkImages) {
      ctx.drawImage(img, 0, y);
      y += img.naturalHeight;
    }

    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png")
    );

    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": blob }),
    ]);

    // Show "Copied" state
    btn.textContent = "Copied";
    btn.classList.add("copied");

    setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove("copied");
      btn.disabled = false;
    }, 2000);
  } catch (err) {
    console.error("Copy chunk error:", err);
    showToast("Copy failed — try Download ZIP");
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

// --- Download ZIP ---

btnDownloadZip.addEventListener("click", async () => {
  const zip = new JSZip();

  for (let i = 0; i < screenshots.length; i++) {
    const dataUrl = screenshots[i];
    const base64 = dataUrl.split(",")[1];
    const paddedIndex = String(i + 1).padStart(3, "0");
    zip.file(`screenshot-${paddedIndex}.png`, base64, { base64: true });
  }

  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = "page-screenshots.zip";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showToast("ZIP download started");
});

// --- Copy single image ---

async function copySingleImage(dataUrl, index) {
  const response = await fetch(dataUrl);
  const blob = await response.blob();

  await navigator.clipboard.write([
    new ClipboardItem({ "image/png": blob }),
  ]);

  showToast(`Copied screenshot ${index + 1}`);
}

// --- New capture ---

btnNewCapture.addEventListener("click", () => {
  if (currentTabId !== null) {
    chrome.runtime.sendMessage({
      action: "clear-screenshots",
      tabId: currentTabId,
    });
  }
  screenshots = [];
  thumbnailGrid.innerHTML = "";
  copyButtonsContainer.innerHTML = "";
  showState(stateIdle);
});

// --- On popup open, check if we already have screenshots ---

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  currentTabId = tab.id;

  const response = await chrome.runtime.sendMessage({
    action: "get-screenshots",
    tabId: tab.id,
  });

  if (response.screenshots && response.screenshots.length > 0) {
    screenshots = response.screenshots;
    renderThumbnails();
    await renderCopyButtons();
    showState(stateDone);
  }
})();
