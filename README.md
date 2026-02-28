# Full Page Screenshot

A Chrome extension that captures full-page screenshots of any webpage and saves them directly to your Downloads folder — with a single click.

## What it does

- Captures the **entire page**, not just the visible viewport
- Handles pages with **fixed and sticky elements** (navbars, banners, cookie notices) — they appear once at the top, not duplicated across every scrolled segment
- Respects **device pixel ratio** so screenshots are sharp on HiDPI/Retina displays
- Saves as a timestamped PNG: `screen_shot_example_com_2026-02-28_14-30-00.png`
- Shows a badge on the icon: `...` while capturing, `OK` on success, `ERR` on failure

## Setup

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top-right corner)
3. Click **Load unpacked** and select the folder containing this extension
4. The camera icon will appear in your toolbar

To capture a page, navigate to it and click the extension icon. The screenshot is saved automatically to your Downloads folder.

> The extension does not work on `chrome://`, `chrome-extension://`, or `about:` pages.

## How it works

The extension is a Manifest V3 Chrome extension with a single service worker (`background.js`). No popup, no content script file — all logic runs in the background when the toolbar icon is clicked.

### Capture flow

1. **Read page dimensions** — a content script reads `scrollWidth`, `scrollHeight`, `innerWidth`, `innerHeight`, and `devicePixelRatio` from the active tab.

2. **Hide fixed/sticky elements** — every element with `position: fixed` or `position: sticky` is found, its bounding rect is recorded, and its visibility is set to `hidden`. Smooth scrolling is also disabled so `window.scrollTo()` settles instantly.

3. **Tile the page** — the page is scrolled in a grid of viewport-sized tiles (left-to-right, top-to-bottom). For each tile:
   - The tab is scrolled to the tile's position.
   - `chrome.tabs.captureVisibleTab()` takes a PNG of the visible area.
   - The PNG is decoded into an `ImageBitmap` and drawn onto an `OffscreenCanvas` at the correct document coordinates, accounting for DPR.
   - Chrome enforces ~2 captures per second, so a 550 ms interval is maintained between captures.

4. **Overlay fixed elements** — if the page had any fixed/sticky elements, they are made visible again, the page is scrolled back to the top, and one additional capture is taken. The recorded bounding rects are used to copy just those pixel regions onto the canvas, placing each element exactly once at its natural position.

5. **Restore state** — scroll behavior and scroll position are restored to what they were before the capture started.

6. **Save the file** — the `OffscreenCanvas` is serialised to a PNG blob, converted to a base64 data URL, and passed to `chrome.downloads.download()` with an auto-generated filename.

### Permissions used

| Permission | Reason |
|---|---|
| `activeTab` | Access the currently active tab's URL and window |
| `scripting` | Inject scripts to read dimensions, scroll the page, and toggle element visibility |
| `downloads` | Save the final PNG to the Downloads folder |
