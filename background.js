// Screenshot storage keyed by tab ID
const screenshotsByTab = new Map();

// Crop the top `cropTopPx` CSS pixels from a captured data URL.
// The actual image is scaled by devicePixelRatio, so we multiply accordingly.
async function cropImage(dataUrl, cropTopPx, dpr) {
  const cropTopActual = Math.round(cropTopPx * dpr);

  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);

  const newHeight = bitmap.height - cropTopActual;
  if (newHeight <= 0) {
    bitmap.close();
    return dataUrl; // edge case — nothing to crop
  }

  const canvas = new OffscreenCanvas(bitmap.width, newHeight);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(
    bitmap,
    0, cropTopActual, bitmap.width, newHeight, // source rect
    0, 0, bitmap.width, newHeight              // dest rect
  );
  bitmap.close();

  const newBlob = await canvas.convertToBlob({ type: "image/png" });
  return blobToDataUrl(newBlob);
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "start-capture-from-popup") {
    handleStartCapture(msg.tabId, msg.hideFixed).catch((err) => {
      console.error("CloudCapture: start error", err);
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "ready-for-capture") {
    const tabId = sender.tab.id;
    const { cropTop, dpr, index, total } = msg;

    // Relay progress to popup
    chrome.runtime.sendMessage({
      action: "capture-progress",
      tabId,
      index,
      total,
    }).catch(() => {});

    chrome.tabs.captureVisibleTab(null, { format: "png" }, async (dataUrl) => {
      if (chrome.runtime.lastError) {
        console.error("captureVisibleTab error:", chrome.runtime.lastError.message);
        sendResponse({ ok: false });
        return;
      }

      // Crop overlapping region from top if needed
      let finalDataUrl = dataUrl;
      if (cropTop > 0) {
        try {
          finalDataUrl = await cropImage(dataUrl, cropTop, dpr);
        } catch (err) {
          console.error("CloudCapture: crop error", err);
          // Fall back to uncropped image
        }
      }

      if (!screenshotsByTab.has(tabId)) {
        screenshotsByTab.set(tabId, []);
      }
      screenshotsByTab.get(tabId).push(finalDataUrl);
      sendResponse({ ok: true });
    });
    return true; // keep channel open for async response
  }

  if (msg.action === "capture-complete") {
    const tabId = sender.tab.id;
    // Notify popup that capture is done
    chrome.runtime.sendMessage({
      action: "capture-finished",
      tabId: tabId,
      total: msg.total,
    }).catch(() => {
      // Popup may not be open, that's fine
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "get-screenshots") {
    const screenshots = screenshotsByTab.get(msg.tabId) || [];
    sendResponse({ screenshots });
    return false;
  }

  if (msg.action === "clear-screenshots") {
    screenshotsByTab.delete(msg.tabId);
    sendResponse({ ok: true });
    return false;
  }
});

async function handleStartCapture(tabId, hideFixed) {
  // Clear any previous screenshots for this tab
  screenshotsByTab.set(tabId, []);

  // Pass options to content script via a global before injecting it
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (opts) => {
      window.__cloudcaptureOptions = opts;
    },
    args: [{ hideFixed: !!hideFixed }],
  });

  // Inject content CSS and JS
  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ["content.css"],
  });

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}
