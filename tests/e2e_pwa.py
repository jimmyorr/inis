#!/usr/bin/env python3
"""
PWA & Mobile App-Feel Verification (`tests/e2e_pwa.py`).

Verifies:
- Web App Manifest loads with valid standalone config and all referenced icons return 200.
- Service Worker (`sw.js`) registers, activates, and precaches the full app shell & ES module graph.
- Complete offline reload works (including `?room=ABCD` query-string navigation) with zero errors.
- Mobile shell hardening: fixed viewport, zero overflow, `>=16px` input fonts (no iOS auto-zoom),
  standalone meta tags, and `beforeinstallprompt` surfaces the Install App button cleanly.
"""

import functools
import json
import os
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urljoin
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCREENSHOT_DIR = os.environ.get("SCREENSHOT_DIR", "")


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_static_server():
    handler = functools.partial(QuietHandler, directory=ROOT)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def main():
    server, port = start_static_server()
    base_url = f"http://127.0.0.1:{port}/"
    if SCREENSHOT_DIR:
        os.makedirs(SCREENSHOT_DIR, exist_ok=True)

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 390, "height": 844},
                is_mobile=True,
                has_touch=True,
            )
            page = context.new_page()

            console_errors = []
            page_errors = []
            page.on(
                "console",
                lambda msg: console_errors.append(msg.text)
                if msg.type == "error" and "googletagmanager" not in msg.text
                else None,
            )
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # Stub cross-origin analytics so offline check isn't polluted by external network
            page.route(
                "**/*googletagmanager.com/**",
                lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
            )

            page.goto(base_url, wait_until="networkidle")

            # 1. Verify PWA meta tags & manifest link
            meta = page.evaluate("""() => ({
              manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
              themeColor: document.querySelector('meta[name="theme-color"]')?.content,
              colorScheme: document.querySelector('meta[name="color-scheme"]')?.content,
              appleCapable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content,
              mobileCapable: document.querySelector('meta[name="mobile-web-app-capable"]')?.content,
              statusBar: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content,
              appleTouchIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
              bodyPosition: getComputedStyle(document.body).position,
              bodyOverscroll: getComputedStyle(document.body).overscrollBehavior,
            })""")
            assert meta["manifest"] == "./manifest.webmanifest", meta
            assert meta["themeColor"] == "#181f2a", meta
            assert meta["colorScheme"] == "dark", meta
            assert meta["appleCapable"] == "yes", meta
            assert meta["mobileCapable"] == "yes", meta
            assert meta["statusBar"] == "default", meta
            assert meta["appleTouchIcon"] == "./icons/apple-touch-icon.png", meta
            assert meta["bodyPosition"] == "fixed", meta
            assert meta["bodyOverscroll"] == "none", meta
            print("[PWA] Meta tags & fixed app shell OK:", meta)

            # 2. Verify manifest JSON & all icon URLs return 200
            manifest_resp = page.request.get(urljoin(base_url, meta["manifest"]))
            assert manifest_resp.status == 200
            manifest = json.loads(manifest_resp.text())
            assert manifest["display"] == "standalone"
            assert manifest["start_url"] == "./"
            assert manifest["scope"] == "./"
            assert len(manifest["icons"]) >= 3
            for icon in manifest["icons"]:
                ir = page.request.get(urljoin(base_url, icon["src"]))
                assert ir.status == 200, f"Missing icon {icon['src']}"
                assert len(ir.body()) > 200, f"Icon too small {icon['src']}"
            ati_resp = page.request.get(urljoin(base_url, meta["appleTouchIcon"]))
            assert ati_resp.status == 200
            print(f"[PWA] Manifest & all {len(manifest['icons'])} icons + apple-touch-icon OK")

            # 3. Verify Service Worker registers, activates, and precaches everything
            sw_info = page.evaluate("""async () => {
              const reg = await navigator.serviceWorker.ready;
              const keys = await caches.keys();
              const cache = await caches.open(keys[0]);
              const cachedUrls = (await cache.keys()).map(r => new URL(r.url).pathname);
              return {
                active: Boolean(reg.active),
                state: reg.active?.state,
                scope: reg.scope,
                cacheKeys: keys,
                cachedCount: cachedUrls.length,
              };
            }""")
            assert sw_info["active"] and sw_info["state"] == "activated", sw_info
            assert sw_info["cachedCount"] >= 30, sw_info
            print("[PWA] Service Worker activated & precached:", sw_info)

            # 4. Verify >=16px font-size on all inputs (prevents iOS auto-zoom)
            solo_input_sizes = page.evaluate(
                "() => [...document.querySelectorAll('input')].map(el => ({ id: el.id, fontSize: parseFloat(getComputedStyle(el).fontSize) }))"
            )
            assert solo_input_sizes and all(x["fontSize"] >= 16 for x in solo_input_sizes), solo_input_sizes

            page.locator("button[data-menu-tab='ONLINE']").click()
            time.sleep(0.05)
            online_input_sizes = page.evaluate(
                "() => [...document.querySelectorAll('input')].map(el => ({ id: el.id, fontSize: parseFloat(getComputedStyle(el).fontSize) }))"
            )
            assert online_input_sizes and all(x["fontSize"] >= 16 for x in online_input_sizes), online_input_sizes
            print("[PWA] All inputs >= 16px (no iOS focus zoom):", solo_input_sizes + online_input_sizes)

            # 5. Verify beforeinstallprompt shows Install App button
            page.evaluate("""() => {
              const ev = new Event('beforeinstallprompt', { cancelable: true });
              ev.prompt = async () => {};
              ev.userChoice = Promise.resolve({ outcome: 'dismissed' });
              window.dispatchEvent(ev);
            }""")
            time.sleep(0.05)
            assert page.locator("[data-testid='pwa-install-bar']").count() == 1, "Install App bar should appear"
            page.locator("button[data-menu-tab='SOLO']").click()
            time.sleep(0.05)
            assert page.locator("[data-testid='pwa-install-bar']").count() == 1
            if SCREENSHOT_DIR:
                page.screenshot(path=os.path.join(SCREENSHOT_DIR, "mobile_pwa_menu.png"))
            print("[PWA] Install App prompt CTA OK")

            # 6. Verify legacy inis-pwa-* caches are cleaned up and SW updates do not leave a stuck banner
            page.evaluate("""async () => {
              const legacy = await caches.open('inis-pwa-v3');
              await legacy.put('./index.html', new Response('stale inis'));
            }""")
            # Reload online: confirm update banner is NOT stuck on normal loads
            page.reload(wait_until="networkidle")
            assert not page.locator("#update-banner").is_visible(), "Update banner must not appear on normal reload"

            # 7. Verify FULL OFFLINE reload (both root and ?room=ABCD)
            context.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("[data-testid='menu-modal']", timeout=5000)
            # Confirm offline reload served Finnish (not the stale inis-pwa-v3 cache!)
            assert "Finnish" in page.title(), f"Expected Finnish title offline, got {page.title()}"
            # Play a Solo game completely offline!
            page.locator("[data-start-game]").click()
            page.wait_for_selector("g.hex-tile", timeout=5000)
            assert page.locator("g.hex-tile").count() >= 3

            # Also test deep-link reload offline (`/?room=ABCD`)
            page.goto(f"{base_url}?room=ABCD", wait_until="domcontentloaded")
            page.wait_for_selector("[data-testid='menu-modal']", timeout=5000)
            assert page.locator("button[data-menu-tab='ONLINE'].is-selected").count() == 1

            # Check zero horizontal overflow offline too
            dims = page.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
            assert dims["sw"] <= dims["iw"], f"Horizontal overflow: {dims}"
            print("[PWA] Offline reload + legacy cache isolation + offline solo game start + ?room=ABCD OK")

            assert len(console_errors) == 0, f"Console errors: {console_errors}"
            assert len(page_errors) == 0, f"Page errors: {page_errors}"
            context.close()
            browser.close()
            print("[PWA] ALL CHECKS PASSED!")
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
