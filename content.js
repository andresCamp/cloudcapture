(() => {
  if (window.__cloudcaptureRunning) return;
  window.__cloudcaptureRunning = true;

  let overlay = null;
  let statusText = null;

  function createOverlay() {
    overlay = document.createElement("div");
    overlay.className = "cloudcapture-overlay";
    statusText = document.createElement("div");
    statusText.className = "cloudcapture-overlay-text";
    statusText.textContent = "Preparing capture...";
    overlay.appendChild(statusText);
    document.documentElement.appendChild(overlay);
  }

  function updateStatus(current, total) {
    if (statusText) {
      statusText.textContent = `Capturing... (${current}/${total})`;
    }
  }

  function removeOverlay() {
    if (overlay && overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
    overlay = null;
    statusText = null;
  }

  function waitForFrame() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function sendMessageAsync(msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  }

  async function startCapture() {
    const docEl = document.documentElement;

    // Force instant scrolling — sites with scroll-behavior: smooth
    // will animate scrollTo calls, making captures fire mid-scroll.
    const savedScrollBehavior = docEl.style.scrollBehavior;
    docEl.style.scrollBehavior = "auto";

    const scrollHeight = docEl.scrollHeight;
    const viewportHeight = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    const totalSlices = Math.ceil(scrollHeight / viewportHeight);

    createOverlay();

    // Scroll to top first
    window.scrollTo({ top: 0, behavior: "instant" });
    await waitForFrame();

    // Pre-scroll the entire page so lazy-loaded content triggers.
    // Many sites use IntersectionObserver to load content only when
    // it enters the viewport — we need to visit every slice first.
    for (let i = 1; i < totalSlices; i++) {
      window.scrollTo({ top: i * viewportHeight, behavior: "instant" });
      await waitForFrame();
    }
    // Return to top and give lazy content time to load
    window.scrollTo({ top: 0, behavior: "instant" });
    await delay(500);

    let prevScrollY = 0;

    for (let i = 0; i < totalSlices; i++) {
      const targetScrollY = i * viewportHeight;
      window.scrollTo({ top: targetScrollY, behavior: "instant" });
      await waitForFrame();

      // Let lazy images and animations settle after scroll
      await delay(250);

      // Read actual scroll position (browser clamps to max scrollable)
      const actualScrollY = Math.round(window.scrollY);

      // Calculate how many CSS pixels overlap with the previous capture
      let cropTop = 0;
      if (i > 0) {
        const prevBottom = prevScrollY + viewportHeight;
        cropTop = Math.max(0, prevBottom - actualScrollY);
      }

      updateStatus(i + 1, totalSlices);

      // Hide overlay so captureVisibleTab gets clean page content
      if (overlay) overlay.style.display = "none";
      await waitForFrame();

      await sendMessageAsync({
        action: "ready-for-capture",
        index: i,
        total: totalSlices,
        cropTop,
        dpr,
      });

      // Show overlay again
      if (overlay) overlay.style.display = "";

      prevScrollY = actualScrollY;
    }

    // Restore scroll behavior and position
    docEl.style.scrollBehavior = savedScrollBehavior;
    window.scrollTo({ top: 0, behavior: "instant" });
    removeOverlay();
    window.__cloudcaptureRunning = false;

    await sendMessageAsync({
      action: "capture-complete",
      total: totalSlices,
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === "start-capture") {
      startCapture().catch((err) => {
        console.error("CloudCapture error:", err);
        removeOverlay();
        window.__cloudcaptureRunning = false;
      });
      sendResponse({ ok: true });
    }
    return false;
  });

  // Auto-start when injected
  startCapture().catch((err) => {
    console.error("CloudCapture error:", err);
    removeOverlay();
    window.__cloudcaptureRunning = false;
  });
})();
