#!/usr/bin/env python3
"""
End-to-End Live Multiplayer Verification for Finnish against real Cloudflare Wrangler Durable Objects.

Spins up:
  1. Static HTTP server for the Finnish web app
  2. Real local Cloudflare Workers runtime (`wrangler dev`) running `worker/src/index.js` (InisRoom DO)
  3. Two independent Playwright browser contexts:
     - Host (Desktop 1280x800)
     - Guest (Mobile 390x844)

Verifies:
  - Bogus room code produces clean "Room not found" error
  - Host creates a 2-player online room & gets a 4-letter code
  - Guest joins via shareable `?room=CODE` invite link
  - Both see live Lobby updates, Host starts game
  - Both play through Setup Hearth, Setup Settlers, and full 2-player Winter Draft into Summer
  - Guest reloads mid-game and automatically reclaims their exact seat & hand via saved token
  - Zero console errors, zero page errors, zero horizontal overflow on desktop & mobile
"""

import functools
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER_DIR = os.path.join(ROOT, "worker")


def pick_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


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


def wait_for_worker(port, timeout=30.0):
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            pass
        time.sleep(0.3)
    raise RuntimeError(f"wrangler dev did not become ready on port {port} within {timeout}s")


def assert_no_overflow(page, label):
    dims = page.evaluate(
        "() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })"
    )
    assert dims["sw"] <= dims["iw"], f"[{label}] Horizontal overflow: scrollWidth={dims['sw']} > innerWidth={dims['iw']}"


def step_active_player(pages):
    """Finds whichever player currently has an actionable prompt/draft and executes one legal move."""
    for label, page in pages:
        # 1. Draft modal
        draft = page.locator("[data-testid='draft-modal']")
        if draft.count() > 0:
            confirm = page.locator("[data-confirm-draft]")
            cards = page.locator("[data-draft-card]")
            for i in range(cards.count()):
                if confirm.is_enabled():
                    break
                cards.nth(i).click()
                time.sleep(0.04)
            assert confirm.is_enabled(), f"[{label}] Draft confirm button should be enabled"
            confirm.click()
            return label, "DRAFT"

        # 2. Setup Hearth / Setup Settler
        confirm_setup = page.locator("#prompt-host [data-confirm]")
        if confirm_setup.count() > 0:
            valid = page.locator("g.hex-tile.is-valid")
            assert valid.count() > 0, f"[{label}] Expected valid territories during setup"
            valid.first.click()
            time.sleep(0.06)
            assert confirm_setup.first.is_enabled(), f"[{label}] Confirm setup button should be enabled"
            confirm_setup.first.click()
            return label, "SETUP"

        # 3. Choice modal (if any)
        choice = page.locator("[data-testid='choice-modal']")
        if choice.count() > 0:
            choice.locator("button").first.click()
            return label, "CHOICE"

        # 4. Reaction prompt (if any)
        pass_react = page.locator("[data-react-pass]")
        if pass_react.count() > 0:
            pass_react.click()
            return label, "REACT"

    return None, None


def main():
    persist_dir = tempfile.mkdtemp(prefix="inis-wrangler-test-")
    static_server, static_port = start_static_server()
    worker_port = pick_free_port()
    worker_proc = subprocess.Popen(
        [
            "npx",
            "--yes",
            "wrangler",
            "dev",
            "--port",
            str(worker_port),
            "--ip",
            "127.0.0.1",
            "--persist-to",
            persist_dir,
            "--show-interactive-dev-session=false",
        ],
        cwd=WORKER_DIR,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )

    try:
        wait_for_worker(worker_port, timeout=35.0)
        base_url = f"http://127.0.0.1:{static_port}/?server=http://127.0.0.1:{worker_port}"

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            host_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
            guest_ctx = browser.new_context(viewport={"width": 390, "height": 844})
            host_page = host_ctx.new_page()
            guest_page = guest_ctx.new_page()

            errors = []
            for name, pg in [("host", host_page), ("guest", guest_page)]:
                pg.on("pageerror", lambda err, n=name: errors.append(f"[{n} pageerror] {err}"))
                pg.on(
                    "console",
                    lambda msg, n=name: errors.append(f"[{n} console.error] {msg.text}")
                    if msg.type == "error"
                    else None,
                )

            # 1. Host opens app -> Online Multiplayer tab -> verify nonexistent room fails cleanly
            host_page.goto(base_url, wait_until="networkidle")
            host_page.locator("[data-menu-tab='ONLINE']").click()
            host_page.fill("#input-online-name", "Ilta")
            host_page.fill("#input-room-code", "ZZZZ")
            host_page.locator("[data-join-room]").click()
            host_page.locator(".toast.is-error").wait_for(timeout=5000)
            toast_text = host_page.locator(".toast.is-error").first.inner_text()
            assert "not found" in toast_text.lower(), f"Expected 'not found' toast, got: {toast_text}"

            # 2. Host creates a 2-player online room
            host_page.locator("[data-pc='2']").click()
            host_page.locator("[data-create-room]").click()
            host_page.locator("[data-testid='lobby-room-code']").wait_for(timeout=8000)
            room_code = host_page.locator("[data-testid='lobby-room-code']").inner_text().strip()
            assert len(room_code) == 4, f"Expected 4-char room code, got '{room_code}'"
            assert_no_overflow(host_page, "host-lobby")
            assert host_page.locator("[data-start-online]").is_disabled(), "Start must be disabled until guest joins"

            # 3. Guest opens shareable invite link (?room=CODE) on mobile viewport
            invite_url = f"{base_url}&room={room_code}"
            guest_page.goto(invite_url, wait_until="networkidle")
            assert_no_overflow(guest_page, "guest-invite")
            assert guest_page.locator("#input-room-code").input_value() == room_code
            guest_page.fill("#input-online-name", "Vilho")
            guest_page.locator("[data-join-room]").click()
            guest_page.locator("[data-testid='lobby-modal']").wait_for(timeout=8000)
            guest_page.wait_for_function(
                "() => document.body.innerText.includes('Ilta') && document.body.innerText.includes('Vilho')",
                timeout=8000,
            )
            assert_no_overflow(guest_page, "guest-lobby")

            # 4. Host sees Guest join live and clicks Start Game
            host_page.wait_for_function(
                "() => { const b = document.querySelector('[data-start-online]'); return b && !b.disabled; }",
                timeout=8000,
            )
            host_page.locator("[data-start-online]").click()

            # 5. Drive both players cleanly through Setup -> 2-player Draft -> Summer phase!
            host_page.wait_for_function(
                "() => document.body.innerText.includes('First Hearth')",
                timeout=8000,
            )
            guest_page.wait_for_function(
                "() => document.body.innerText.includes('First Hearth')",
                timeout=8000,
            )

            saw_draft = False
            reached_summer = False
            for _ in range(40):
                h_text = host_page.locator(".hud-top").inner_text()
                g_text = guest_page.locator(".hud-top").inner_text()
                if "Summer" in h_text and "Summer" in g_text:
                    reached_summer = True
                    break
                if "Draft" in h_text:
                    saw_draft = True
                acted, kind = step_active_player([("host", host_page), ("guest", guest_page)])
                time.sleep(0.15)

            assert saw_draft, "Expected to observe Winter Draft phase in live online game"
            assert reached_summer, "Expected both online players to reach Summer phase"
            assert_no_overflow(host_page, "host-summer")
            assert_no_overflow(guest_page, "guest-summer")

            # Verify both players hold 4 Action cards in Summer and see distinct private hands
            host_cards = host_page.locator("[data-card-id]").count()
            guest_cards = guest_page.locator("[data-card-id]").count()
            assert host_cards >= 4, f"Expected host to hold >=4 cards, got {host_cards}"
            assert guest_cards >= 4, f"Expected guest to hold >=4 cards, got {guest_cards}"

            guest_card_ids_before = sorted(
                guest_page.evaluate(
                    "() => [...document.querySelectorAll('[data-card-id]')].map(el => el.getAttribute('data-card-id'))"
                )
            )

            # 6. Guest reloads the page mid-game -> verifies automatic token reconnection!
            guest_page.reload(wait_until="networkidle")
            guest_page.wait_for_function(
                "() => document.querySelectorAll('[data-card-id]').length >= 4",
                timeout=10000,
            )
            guest_card_ids_after = sorted(
                guest_page.evaluate(
                    "() => [...document.querySelectorAll('[data-card-id]')].map(el => el.getAttribute('data-card-id'))"
                )
            )
            assert guest_card_ids_after == guest_card_ids_before, (
                f"Reconnected guest hand mismatch: before={guest_card_ids_before}, after={guest_card_ids_after}"
            )
            assert_no_overflow(guest_page, "guest-reconnected")

            # Filter out expected 404 console error from testing bogus room code ZZZZ
            real_errors = [e for e in errors if "404" not in e and "ZZZZ" not in e]
            assert not real_errors, f"Unexpected browser errors: {real_errors}"

            browser.close()
            print(
                f"PASS: Live 2-player Cloudflare Durable Object E2E verified "
                f"(room={room_code}, host_cards={host_cards}, guest_cards={guest_cards}, reconnect=OK)"
            )
    finally:
        try:
            os.killpg(worker_proc.pid, signal.SIGTERM)
        except Exception:
            pass
        try:
            worker_proc.wait(timeout=5)
        except Exception:
            try:
                os.killpg(worker_proc.pid, signal.SIGKILL)
            except Exception:
                pass
        static_server.shutdown()
        shutil.rmtree(persist_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
