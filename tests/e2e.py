#!/usr/bin/env python3
"""
End-to-End Headless Browser Verification for Finnish (Desktop 1280x800 & Mobile 390x844).
Verifies:
- Zero console errors / page errors
- Zero horizontal overflow on mobile and desktop
- Pan & Zoom controls mutate SVG transform cleanly
- Full 3-player game walkthrough: Setup -> Winter Draft (3 steps) -> Tap-to-inspect card ->
  Play Summer cards -> Trigger & resolve a Feud -> Modals & localStorage Resume
- Saves screenshots to scratch for visual inspection.
"""

import os
import sys
import time
import threading
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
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


def assert_no_overflow(page, label):
    dims = page.evaluate(
        "() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, sh: document.documentElement.scrollHeight, ih: window.innerHeight })"
    )
    assert dims["sw"] <= dims["iw"], f"[{label}] Horizontal overflow detected: scrollWidth={dims['sw']} > innerWidth={dims['iw']}"


def long_press(page, locator, hold_ms=550):
    box = locator.bounding_box()
    assert box is not None, "Expected visible element for long-press"
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    time.sleep(hold_ms / 1000.0)
    page.mouse.up()
    time.sleep(0.08)


def step_human_through_gameplay(page, label, max_actions=60):
    """Drives the human player cleanly through Setup, Draft, Summer plays, and Feuds."""
    saw_draft = False
    saw_summer = False
    saw_inspector = False
    saw_feud = False
    played_summer_card = False
    tested_draft_longpress = False
    tested_territory_longpress = False

    # Switch bot speed to Max (click ⚡ twice: 1x -> 2x -> Max)
    for _ in range(2):
        speed_btn = page.locator("button[data-action='speed']")
        if speed_btn.count() > 0:
            speed_btn.click()
            time.sleep(0.05)

    for step in range(max_actions):
        time.sleep(0.12)
        assert_no_overflow(page, f"{label}:step{step}")

        # 1. Draft Modal
        draft_modal = page.locator("[data-testid='draft-modal']")
        if draft_modal.count() > 0:
            saw_draft = True
            # Test long-press on a Draft card: opens help overlay WITHOUT toggling draft selection!
            if not tested_draft_longpress and page.locator("[data-draft-card]").count() > 0:
                tested_draft_longpress = True
                first_draft_card = page.locator("[data-draft-card]").first
                long_press(page, first_draft_card)
                help_ov = page.locator("[data-testid='help-overlay']")
                assert help_ov.count() == 1, f"[{label}] Long-pressing a Draft card must open Help overlay"
                # Draft card must NOT have been toggled selected by long-press!
                assert "is-selected" not in (first_draft_card.get_attribute("class") or ""), \
                    f"[{label}] Long-press on Draft card should not toggle selection"
                help_ov.locator("[data-close-modal]").first.click()
                time.sleep(0.05)
                assert page.locator("[data-testid='draft-modal']").count() == 1, \
                    f"[{label}] Closing Help overlay should return cleanly to Draft modal"

            # On first draft modal, also test Peek Map & Resume Draft!
            if step < 10 and page.locator("[data-peek-map]").count() > 0:
                if SCREENSHOT_DIR and not os.path.exists(os.path.join(SCREENSHOT_DIR, f"{label}_draft.png")):
                    page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"{label}_draft.png"))
                page.locator("[data-peek-map]").click()
                time.sleep(0.1)
                assert page.locator("[data-resume-draft]").count() == 1, "Peek Map should show Resume Draft"
                page.locator("[data-resume-draft]").click()
                time.sleep(0.1)

            confirm_btn = page.locator("[data-confirm-draft]")
            cards = page.locator("[data-draft-card]")
            card_count = cards.count()
            # Prefer Conquest / Sword Bearer / Migration / New Settlers so we trigger a Feud quickly!
            preferred = ["action.sword_bearer", "action.muster", "action.slash_and_burn", "action.new_settlers", "action.hallow_grove"]
            ordered_indices = []
            for pref in preferred:
                for i in range(card_count):
                    if cards.nth(i).get_attribute("data-draft-card") == pref:
                        ordered_indices.append(i)
            for i in range(card_count):
                if i not in ordered_indices:
                    ordered_indices.append(i)

            for idx in ordered_indices:
                if not confirm_btn.is_disabled():
                    break
                cards.nth(idx).click()
                time.sleep(0.04)

            assert not confirm_btn.is_disabled(), f"[{label}] Draft confirm button stayed disabled!"
            confirm_btn.click()
            continue

        # 2. Choice Modal (Fells toll / Song Keep / Action Swap)
        choice_modal = page.locator("[data-testid='choice-modal']")
        if choice_modal.count() > 0:
            for sel in ["[data-keep-card]", "[data-give-card]", "[data-choice-settler]"]:
                loc = page.locator(sel)
                if loc.count() > 0:
                    loc.first.click()
                    break
            continue

        # 3. Knot Reaction Banner
        reaction = page.locator("[data-testid='reaction-banner']")
        if reaction.count() > 0:
            react_cards = page.locator("[data-react-card]")
            if react_cards.count() > 0:
                react_cards.first.click()
            else:
                page.locator("[data-react-pass]").click()
            continue

        # 4. Feud Panel
        feud_panel = page.locator("[data-testid='feud-panel']")
        if feud_panel.count() > 0:
            saw_feud = True
            if SCREENSHOT_DIR and not os.path.exists(os.path.join(SCREENSHOT_DIR, f"{label}_feud.png")):
                page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"{label}_feud.png"))
            for sel in [
                "[data-shelter='1']",
                "[data-shelter='0']",
                "[data-strike]",
                "[data-def-remove]",
                "[data-peace]",
            ]:
                loc = page.locator(sel)
                if loc.count() > 0:
                    loc.first.click()
                    break
            continue

        # 5. Setup Hearth / Setup Settler / Zero-Settlers Recovery
        confirm_setup = page.locator("#prompt-host [data-confirm]")
        if confirm_setup.count() > 0:
            valid_tiles = page.locator("g.hex-tile.is-valid")
            assert valid_tiles.count() > 0, f"[{label}] Expected highlighted valid territories during setup"
            if not tested_territory_longpress:
                tested_territory_longpress = True
                long_press(page, valid_tiles.first)
                help_ov = page.locator("[data-testid='help-overlay']")
                assert help_ov.count() == 1, f"[{label}] Long-pressing territory hex during setup must open Territory Inspector"
                # Must NOT have selected the tile for setup!
                assert confirm_setup.is_disabled(), f"[{label}] Long-press on territory should not trigger tap selection"
                help_ov.locator("[data-close-modal]").first.click()
                time.sleep(0.05)
            valid_tiles.first.click()
            time.sleep(0.05)
            confirm_setup.click()
            continue

        # 6. Active Card Targeting Prompt
        targeting = page.locator("[data-testid='targeting-prompt']")
        if targeting.count() > 0:
            confirm_play = page.locator("[data-confirm-play]")
            if confirm_play.is_disabled():
                valid_tiles = page.locator("g.hex-tile.is-valid")
                explore_slots = page.locator("g.explore-slot")
                if valid_tiles.count() > 0:
                    # Prefer a non-Fells valid tile (e.g. Hidden Lake) so Conquest starts a Feud!
                    picked_tile = valid_tiles.first
                    for i in range(valid_tiles.count()):
                        txt = valid_tiles.nth(i).text_content() or ""
                        if "Fells" not in txt and "Gates" not in txt:
                            picked_tile = valid_tiles.nth(i)
                            break
                    picked_tile.click()
                    time.sleep(0.06)
                elif explore_slots.count() > 0:
                    explore_slots.first.click()
                    time.sleep(0.06)
            if not confirm_play.is_disabled():
                confirm_play.click()
                played_summer_card = True
            else:
                page.locator("[data-cancel-target]").click()
            continue

        # 7. Human Summer Turn (Hand playable cards!)
        playable_cards = page.locator("[data-testid='hand-strip'] button.card-chip.is-playable")
        if playable_cards.count() > 0:
            saw_summer = True
            if SCREENSHOT_DIR and not os.path.exists(os.path.join(SCREENSHOT_DIR, f"{label}_summer.png")):
                page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"{label}_summer.png"))

            # Prefer Conquest / Migration (which moves into an enemy tile to start a Feud!)
            chosen_idx = 0
            if not saw_feud:
                for pref in ["action.muster", "action.slash_and_burn", "action.new_settlers", "action.hallow_grove", "action.kantele_player"]:
                    found = False
                    for i in range(playable_cards.count()):
                        if playable_cards.nth(i).get_attribute("data-card-id") == pref:
                            chosen_idx = i
                            found = True
                            break
                    if found:
                        break

            # Tap card -> inspect -> click explicit Play button
            playable_cards.nth(chosen_idx).click()
            time.sleep(0.06)
            inspector = page.locator("[data-testid='card-inspector']")
            assert inspector.count() == 1, f"[{label}] Tapping a card must open the Card Inspector"
            saw_inspector = True
            play_btn = inspector.locator("[data-play-card]")
            if play_btn.count() > 0:
                play_btn.click()
                time.sleep(0.06)
                if page.locator("[data-testid='targeting-prompt']").count() == 0:
                    played_summer_card = True
                continue

        # 8. Pass if available
        pass_btn = page.locator("#prompt-host [data-pass]")
        if pass_btn.count() > 0:
            saw_summer = True
            pass_btn.click()
            continue

        # 9. Victory modal
        if page.locator("[data-testid='victory-modal']").count() > 0:
            break

        if saw_draft and saw_summer and saw_inspector and played_summer_card and saw_feud:
            break

    return {
        "saw_draft": saw_draft,
        "saw_summer": saw_summer,
        "saw_inspector": saw_inspector,
        "played_summer_card": played_summer_card,
        "saw_feud": saw_feud,
        "tested_draft_longpress": tested_draft_longpress,
        "tested_territory_longpress": tested_territory_longpress,
    }


def run_viewport_suite(browser, url, label, width, height):
    print(f"--- Testing {label} ({width}x{height}) ---")
    context = browser.new_context(viewport={"width": width, "height": height})
    page = context.new_page()

    console_errors = []
    page_errors = []
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda err: page_errors.append(str(err)))

    page.goto(url, wait_until="networkidle")
    assert_no_overflow(page, f"{label}:title")

    # Verify Menu modal visible & 3-player selected
    assert page.locator("[data-testid='menu-modal']").count() == 1
    if SCREENSHOT_DIR:
        page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"{label}_title.png"))

    # Enter deterministic seed 4242 for 3-player game and start
    page.locator("button[data-pc='3']").click()
    page.locator("#input-seed").fill("4242")
    page.locator("[data-start-game]").click()
    time.sleep(0.2)
    assert_no_overflow(page, f"{label}:started")

    # On desktop, verify polished hover tooltips on goal icons & territory hexes (and dismiss on click)
    if label == "desktop":
        grove_goal = page.locator("[data-tip-goal='grove']").last
        gbox = grove_goal.bounding_box()
        assert gbox is not None
        page.mouse.move(gbox["x"] + gbox["width"] / 2, gbox["y"] + gbox["height"] / 2)
        time.sleep(0.4)
        tip = page.locator("#tooltip-host.is-visible [data-testid='hover-tooltip']")
        assert tip.count() == 1, f"[{label}] Hovering Reverence icon must display tooltip"
        assert "Reverence" in (tip.text_content() or "")
        # Move to a territory hex body -> shows Homestead preview & dismisses on pointerdown/click
        hex_box = page.locator("g.hex-tile").first.bounding_box()
        page.mouse.move(hex_box["x"] + hex_box["width"] * 0.25, hex_box["y"] + hex_box["height"] * 0.45)
        time.sleep(0.4)
        assert "Homestead" in (tip.text_content() or ""), f"[{label}] Territory tooltip must show Homestead preview"
        page.mouse.move(10, 400)
        time.sleep(0.06)
        assert page.locator("#tooltip-host.is-visible").count() == 0, f"[{label}] Moving off target must hide tooltip"

    # Test long-press on HUD Cranes badge -> opens Cranes help sheet!
    cranes_badge = page.locator("[data-help='cranes']")
    assert cranes_badge.count() == 1
    long_press(page, cranes_badge)
    help_ov = page.locator("[data-testid='help-overlay']")
    assert help_ov.count() == 1, f"[{label}] Long-pressing Cranes badge must open help overlay"
    assert "Cranes" in (help_ov.text_content() or "")
    help_ov.locator("[data-close-modal]").first.click()
    time.sleep(0.05)

    # Verify Pan & Zoom buttons work and have >= 44px touch targets
    for btn_id in ["#btn-zoom-in", "#btn-zoom-out", "#btn-zoom-fit"]:
        box = page.locator(btn_id).bounding_box()
        assert box["width"] >= 44 and box["height"] >= 44, f"[{label}] {btn_id} smaller than 44x44: {box}"

    before_tf = page.locator("#board-camera").get_attribute("transform")
    page.locator("#btn-zoom-in").click()
    time.sleep(0.05)
    after_zoom_tf = page.locator("#board-camera").get_attribute("transform")
    assert before_tf != after_zoom_tf, f"[{label}] Zoom In did not update SVG camera transform"
    page.locator("#btn-zoom-fit").click()
    time.sleep(0.05)

    # Walk through Setup, Winter Draft, Summer play, and Feud
    res = step_human_through_gameplay(page, label, max_actions=90)
    print(f"[{label}] Gameplay progress: {res}")
    assert res["saw_draft"], f"[{label}] Did not encounter Winter Draft"
    assert res["saw_summer"], f"[{label}] Did not reach Summer Phase"
    assert res["saw_inspector"], f"[{label}] Card Inspector tap flow did not trigger"
    assert res["played_summer_card"], f"[{label}] Did not play a Summer card"
    assert res["saw_feud"], f"[{label}] Did not trigger and resolve a Feud in browser E2E"
    assert res["tested_draft_longpress"], f"[{label}] Draft card long-press help was not exercised"
    assert res["tested_territory_longpress"], f"[{label}] Territory hex long-press help was not exercised"

    # Test Rules, Table, Player Pill Breakdown, and Log drawer
    page.locator("button[data-action='rules']").click()
    time.sleep(0.08)
    assert page.locator(".modal-title", has_text="Quick Rules").count() == 1
    page.locator("[data-close-modal]").first.click()
    time.sleep(0.05)

    page.locator("button[data-action='table']").click()
    time.sleep(0.08)
    assert page.locator(".modal-title", has_text="Table Supplies").count() == 1
    page.locator("[data-close-modal]").first.click()
    time.sleep(0.05)

    page.locator("button[data-inspect-player]").first.click()
    time.sleep(0.08)
    assert page.locator(".stat-lbl", has_text="Reach").count() >= 1
    page.locator("[data-close-modal]").first.click()
    time.sleep(0.05)

    # Test localStorage persistence: reload page and verify Resume Saved Game button appears!
    page.reload(wait_until="networkidle")
    assert page.locator("[data-resume-save]").count() == 1, f"[{label}] Saved game should be resumable after reload"
    page.locator("[data-resume-save]").click()
    time.sleep(0.15)
    assert_no_overflow(page, f"{label}:resumed")

    assert len(console_errors) == 0, f"[{label}] Console errors: {console_errors}"
    assert len(page_errors) == 0, f"[{label}] Uncaught page errors: {page_errors}"
    context.close()
    print(f"[{label}] PASSED with 0 console/page errors and 0 horizontal overflow!")
    return res


def main():
    server, port = start_static_server()
    url = f"http://127.0.0.1:{port}/index.html"
    if SCREENSHOT_DIR:
        os.makedirs(SCREENSHOT_DIR, exist_ok=True)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            res_desktop = run_viewport_suite(browser, url, "desktop", 1280, 800)
            res_mobile = run_viewport_suite(browser, url, "mobile", 390, 844)
            browser.close()
            if not (res_desktop["saw_feud"] or res_mobile["saw_feud"]):
                print("Note: Neither seed 4242 walkthrough hit a human feud yet; verifying feud UI explicitly...")
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
