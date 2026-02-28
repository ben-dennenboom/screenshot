let isCapturing = false;
let lastCaptureTime = 0;
const CAPTURE_INTERVAL_MS = 550; // Chrome enforces ~2 captures/sec; 550 ms is a safe margin

chrome.action.onClicked.addListener(async (tab) => {
  if (isCapturing) return;

  if (!tab.url || /^(chrome|chrome-extension|about):/.test(tab.url)) {
    return;
  }

  isCapturing = true;
  await setBadge('...', '#888888', tab.id);

  try {
    // Save original scroll and get page dimensions.
    const [{ result: pageInfo }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        fullWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        fullHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        origScrollX: window.scrollX,
        origScrollY: window.scrollY,
      }),
    });

    const { fullWidth, fullHeight, viewportWidth, viewportHeight, dpr, origScrollX, origScrollY } = pageInfo;

    // Scroll to top, then find every fixed/sticky element.
    // Hide each one and record its bounding rect (viewport-relative coords at scroll=0,
    // which equals its document position for sticky and its permanent spot for fixed).
    const [{ result: fixedRects }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        // Clean up any leftovers from a previous interrupted capture.
        document.querySelectorAll('[data-ss-orig-vis]').forEach(el => {
          el.style.visibility = el.getAttribute('data-ss-orig-vis');
          el.removeAttribute('data-ss-orig-vis');
        });

        // Disable smooth scrolling for the duration of the capture so every
        // window.scrollTo() lands instantly and window.scrollY is reliable.
        document.documentElement.style.scrollBehavior = 'auto';
        document.body.style.scrollBehavior = 'auto';

        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

        const rects = [];
        document.querySelectorAll('*').forEach(el => {
          const pos = getComputedStyle(el).position;
          if (pos !== 'fixed' && pos !== 'sticky') return;

          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return; // skip invisible/zero-size elements

          rects.push({ left: r.left, top: r.top, width: r.width, height: r.height });
          el.setAttribute('data-ss-orig-vis', el.style.visibility);
          el.style.visibility = 'hidden';
        });

        return rects;
      },
    });

    // Stitch the full page with fixed/sticky elements hidden.
    const canvas = new OffscreenCanvas(fullWidth * dpr, fullHeight * dpr);
    const ctx = canvas.getContext('2d');

    for (let y = 0; y < fullHeight; y += viewportHeight) {
      for (let x = 0; x < fullWidth; x += viewportWidth) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (sx, sy) => window.scrollTo({ left: sx, top: sy, behavior: 'instant' }),
          args: [x, y],
        });

        const elapsed = Date.now() - lastCaptureTime;
        const waitMs = Math.max(150, CAPTURE_INTERVAL_MS - elapsed);
        await new Promise(r => setTimeout(r, waitMs));

        const [{ result: pos }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({ x: window.scrollX, y: window.scrollY }),
        });

        lastCaptureTime = Date.now();
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
        const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());

        const srcW = Math.min(viewportWidth, fullWidth - pos.x) * dpr;
        const srcH = Math.min(viewportHeight, fullHeight - pos.y) * dpr;

        ctx.drawImage(bitmap, 0, 0, srcW, srcH, pos.x * dpr, pos.y * dpr, srcW, srcH);
        bitmap.close();
      }
    }

    // Restore fixed/sticky elements.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        document.querySelectorAll('[data-ss-orig-vis]').forEach(el => {
          el.style.visibility = el.getAttribute('data-ss-orig-vis');
          el.removeAttribute('data-ss-orig-vis');
        });
      },
    });

    // If the page had fixed/sticky elements, take one overlay capture at scroll=0
    // with them visible, then crop just their regions onto the stitched canvas.
    // This ensures each element appears exactly once at its natural position.
    if (fixedRects.length > 0) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }),
      });

      const elapsed = Date.now() - lastCaptureTime;
      const waitMs = Math.max(150, CAPTURE_INTERVAL_MS - elapsed);
      await new Promise(r => setTimeout(r, waitMs));

      lastCaptureTime = Date.now();
      const overlayDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const overlayBitmap = await createImageBitmap(await (await fetch(overlayDataUrl)).blob());

      for (const rect of fixedRects) {
        const sx = Math.round(rect.left * dpr);
        const sy = Math.round(rect.top * dpr);
        const sw = Math.round(rect.width * dpr);
        const sh = Math.round(rect.height * dpr);
        // Copy this element's pixel region from the overlay onto the canvas.
        // Source and destination coords are the same because both the overlay
        // and the canvas top-left correspond to the page at scroll (0, 0).
        ctx.drawImage(overlayBitmap, sx, sy, sw, sh, sx, sy, sw, sh);
      }

      overlayBitmap.close();
    }

    // Restore the user's original scroll position and scroll-behavior.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (x, y) => {
        document.documentElement.style.scrollBehavior = '';
        document.body.style.scrollBehavior = '';
        window.scrollTo({ left: x, top: y, behavior: 'instant' });
      },
      args: [origScrollX, origScrollY],
    });

    const url = new URL(tab.url);
    const domain = url.hostname.replace(/[^a-zA-Z0-9]/g, '_') || 'screenshot';
    const timestamp = buildTimestamp();
    const filename = `screen_shot_${domain}_${timestamp}.png`;

    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    const base64 = await blobToBase64(pngBlob);

    await chrome.downloads.download({
      url: `data:image/png;base64,${base64}`,
      filename,
      saveAs: false,
    });

    await setBadge('OK', '#4CAF50', tab.id);
    setTimeout(() => chrome.action.setBadgeText({ text: '', tabId: tab.id }), 2000);
  } catch (err) {
    console.error('Screenshot failed:', err);
    await setBadge('ERR', '#f44336', tab.id);
    setTimeout(() => chrome.action.setBadgeText({ text: '', tabId: tab.id }), 3000);
  } finally {
    isCapturing = false;
  }
});

function buildTimestamp() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
  ].join('-') + '_' + [
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('-');
}

async function blobToBase64(blob) {
  const buffer = await blob.arrayBuffer();
  const uint8 = new Uint8Array(buffer);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < uint8.length; i += chunk) {
    binary += String.fromCharCode(...uint8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function setBadge(text, color, tabId) {
  await chrome.action.setBadgeBackgroundColor({ color, tabId });
  await chrome.action.setBadgeText({ text, tabId });
}
