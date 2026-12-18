/**
 * Interactive Pan & Zoom SVG Board Renderer (`src/ui/boardSvg.js`).
 *
 * Features:
 * - Axial pointy-top hex grid layout matching the engine's exact hex coordinates.
 * - Celtic-inspired dark parchment/slate aesthetics with inline SVG terrain glyphs.
 * - Clear territory details: name, terrain icon, Capital, Citadels, Sanctuaries,
 *   Festival marker, color-coded Clan badges, and Chieftain crown.
 * - Touch drag pan, pinch-to-zoom, mouse wheel zoom, plus programmatic + / - / Fit.
 * - Clean tap vs. drag detection (8px threshold) for responsive mobile interaction.
 */

import { getTerritoryDef } from '../data/territories.js';
import { COLOR_META } from '../engine/gameState.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const HEX_SIZE = 78;
const SQRT3 = Math.sqrt(3);

export function hexToPixel(q, r) {
  const x = HEX_SIZE * (SQRT3 * q + (SQRT3 / 2) * r);
  const y = HEX_SIZE * (1.5 * r);
  return { x, y };
}

function hexPolygonPoints(cx, cy, radius) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = ((60 * i - 30) * Math.PI) / 180;
    pts.push(`${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`);
  }
  return pts.join(' ');
}

const TERRAIN_FILLS = {
  Plains: ['#2b3d2f', '#1c2a21'],
  Forest: ['#1d3b2c', '#12261c'],
  Mountain: ['#363842', '#21232b'],
  Bog: ['#2a3438', '#192125'],
  Coast: ['#213a46', '#142630'],
};

function terrainGlyphSvg(defId, terrain) {
  if (defId === 'territory.tir_na_nog') {
    return `<g stroke="#f2ca74" stroke-width="1.6" fill="none" opacity="0.9">
      <circle cx="0" cy="-2" r="9"/>
      <path d="M-4,-2 A4,4 0 1,1 4,-2 M0,-8 L0,5"/>
    </g>`;
  }
  if (defId === 'territory.stone_circle') {
    return `<g fill="#c9c2b2" opacity="0.85">
      <rect x="-11" y="-6" width="3.5" height="10" rx="1"/>
      <rect x="-2" y="-9" width="4" height="13" rx="1"/>
      <rect x="7" y="-6" width="3.5" height="10" rx="1"/>
      <rect x="-12" y="-8" width="24" height="2.4" rx="1"/>
    </g>`;
  }
  if (defId === 'territory.swamp') {
    return `<g stroke="#82b3a2" stroke-width="1.5" fill="none" opacity="0.85">
      <path d="M-11,2 Q-5,-2 0,2 T11,2"/>
      <path d="M-8,6 Q-2,3 4,6"/>
      <line x1="-5" y1="2" x2="-5" y2="-7"/>
      <line x1="4" y1="2" x2="4" y2="-8"/>
    </g>`;
  }
  switch (terrain) {
    case 'Mountain':
      return `<g fill="none" stroke="#c8c5be" stroke-width="1.6" opacity="0.85">
        <path d="M-13,5 L-4,-9 L3,5 Z" fill="rgba(200,197,190,0.16)"/>
        <path d="M-1,5 L6,-6 L13,5 Z" fill="rgba(200,197,190,0.12)"/>
      </g>`;
    case 'Forest':
      return `<g fill="rgba(116,198,145,0.28)" stroke="#74c691" stroke-width="1.3">
        <polygon points="-7,-9 -13,2 -1,2"/>
        <polygon points="5,-10 -2,3 12,3"/>
        <line x1="-7" y1="2" x2="-7" y2="6"/>
        <line x1="5" y1="3" x2="5" y2="6"/>
      </g>`;
    case 'Coast':
      return `<g fill="none" stroke="#7ec8e3" stroke-width="1.6" opacity="0.9">
        <path d="M-12,-2 Q-6,-7 0,-2 T12,-2"/>
        <path d="M-10,4 Q-5,0 0,4 T10,4"/>
      </g>`;
    case 'Bog':
      return `<g fill="none" stroke="#99b8b0" stroke-width="1.5" opacity="0.85">
        <path d="M-11,3 Q-4,-1 3,3 T12,2"/>
        <circle cx="-4" cy="-5" r="2.2"/>
        <circle cx="5" cy="-4" r="1.8"/>
      </g>`;
    default:
      return `<g fill="none" stroke="#b9d68e" stroke-width="1.4" opacity="0.85">
        <path d="M-12,4 Q0,-3 12,4"/>
        <path d="M-4,1 L-4,-8 M0,0 L0,-9 M4,1 L4,-8"/>
      </g>`;
  }
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapTerritoryName(name) {
  if (name.length <= 13) return [name];
  const words = name.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > 13 && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 2);
}

export class BoardController {
  constructor(viewportEl, svgEl, { onTerritoryTap, onTerritoryLongPress, onExploreHexTap, getBottomInset }) {
    this.viewportEl = viewportEl;
    // Height (px) of overlays covering the bottom of the map, e.g. the prompt card
    this.getBottomInset = getBottomInset || (() => 0);
    this._userMoved = false;
    this._lastFitInset = 0;
    this.svgEl = svgEl;
    this.onTerritoryTap = onTerritoryTap;
    this.onTerritoryLongPress = onTerritoryLongPress || (() => {});
    this.onExploreHexTap = onExploreHexTap;

    this.transform = { x: 0, y: 0, scale: 1 };
    this._bounds = { minX: -120, maxX: 120, minY: -120, maxY: 120 };
    this._hasFittedOnce = false;
    this._lastTileCount = 0;

    this._pointers = new Map();
    this._dragStart = null;
    this._pinchStart = null;
    this._movedDuringPointer = false;
    this._longPressTimer = null;
    this._longPressFired = false;

    this._bindInteractions();
  }

  _clearLongPress() {
    if (this._longPressTimer !== null) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
  }

  _bindInteractions() {
    const vp = this.viewportEl;

    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      vp.setPointerCapture(e.pointerId);
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this._pointers.size === 1) {
        this._movedDuringPointer = false;
        this._longPressFired = false;
        this._dragStart = {
          clientX: e.clientX,
          clientY: e.clientY,
          tx: this.transform.x,
          ty: this.transform.y,
        };
        this._clearLongPress();
        const hitEl = document.elementFromPoint(e.clientX, e.clientY);
        const tileEl = hitEl?.closest?.('[data-territory-id]');
        if (tileEl) {
          const tid = tileEl.getAttribute('data-territory-id');
          this._longPressTimer = setTimeout(() => {
            this._longPressTimer = null;
            if (!this._movedDuringPointer && this._pointers.size === 1) {
              this._longPressFired = true;
              try {
                navigator.vibrate?.(12);
              } catch {
                // ignore
              }
              this.onTerritoryLongPress(tid);
            }
          }, 450);
        }
      } else if (this._pointers.size === 2) {
        this._clearLongPress();
        const pts = [...this._pointers.values()];
        this._pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          scale: this.transform.scale,
          tx: this.transform.x,
          ty: this.transform.y,
        };
        this._movedDuringPointer = true;
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!this._pointers.has(e.pointerId)) return;
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this._pointers.size === 2 && this._pinchStart) {
        this._clearLongPress();
        const pts = [...this._pointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = vp.getBoundingClientRect();
        const factor = dist / this._pinchStart.dist;
        const newScale = clamp(this._pinchStart.scale * factor, 0.4, 2.4);
        const px = this._pinchStart.midX - rect.left;
        const py = this._pinchStart.midY - rect.top;
        const ratio = newScale / this._pinchStart.scale;
        this.transform.scale = newScale;
        this._userMoved = true;
        this.transform.x = px - (px - this._pinchStart.tx) * ratio + (midX - this._pinchStart.midX);
        this.transform.y = py - (py - this._pinchStart.ty) * ratio + (midY - this._pinchStart.midY);
        this._applyTransform();
        return;
      }

      if (this._pointers.size === 1 && this._dragStart) {
        const dx = e.clientX - this._dragStart.clientX;
        const dy = e.clientY - this._dragStart.clientY;
        if (Math.hypot(dx, dy) > 8) {
          this._movedDuringPointer = true;
          this._clearLongPress();
        }
        if (this._movedDuringPointer) {
          this._userMoved = true;
          this.transform.x = this._dragStart.tx + dx;
          this.transform.y = this._dragStart.ty + dy;
          this._applyTransform();
        }
      }
    });

    const endPointer = (e) => {
      this._clearLongPress();
      const wasTap = !this._movedDuringPointer && !this._longPressFired && this._pointers.size === 1;
      this._pointers.delete(e.pointerId);
      if (this._pointers.size < 2) this._pinchStart = null;
      if (this._pointers.size === 0) {
        this._dragStart = null;
        this._longPressFired = false;
      }

      if (wasTap) {
        const target = document.elementFromPoint(e.clientX, e.clientY);
        const tileEl = target?.closest?.('[data-territory-id]');
        if (tileEl) {
          this.onTerritoryTap(tileEl.getAttribute('data-territory-id'));
          return;
        }
        const slotEl = target?.closest?.('[data-explore-q]');
        if (slotEl) {
          const q = Number(slotEl.getAttribute('data-explore-q'));
          const r = Number(slotEl.getAttribute('data-explore-r'));
          this.onExploreHexTap({ q, r });
        }
      }
    };

    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);

    vp.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = vp.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        this._zoomAt(mx, my, factor);
      },
      { passive: false }
    );
  }

  _zoomAt(px, py, factor) {
    this._userMoved = true;
    const oldScale = this.transform.scale;
    const newScale = clamp(oldScale * factor, 0.4, 2.4);
    const ratio = newScale / oldScale;
    this.transform.scale = newScale;
    this.transform.x = px - (px - this.transform.x) * ratio;
    this.transform.y = py - (py - this.transform.y) * ratio;
    this._applyTransform();
  }

  zoomIn() {
    const rect = this.viewportEl.getBoundingClientRect();
    this._zoomAt(rect.width / 2, rect.height / 2, 1.22);
  }

  zoomOut() {
    const rect = this.viewportEl.getBoundingClientRect();
    this._zoomAt(rect.width / 2, rect.height / 2, 0.82);
  }

  fitToBoard() {
    const rect = this.viewportEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Fit into the part of the map NOT covered by the prompt card at the bottom
    const inset = clamp(Number(this.getBottomInset()) || 0, 0, rect.height * 0.6);
    this._lastFitInset = inset;
    this._lastFitSize = { w: rect.width, h: rect.height };
    this._userMoved = false;
    const padX = 20;
    const padY = 24;
    const visibleH = rect.height - inset;
    const contentW = Math.max(160, this._bounds.maxX - this._bounds.minX);
    const contentH = Math.max(160, this._bounds.maxY - this._bounds.minY);
    const availW = Math.max(100, rect.width - padX * 2);
    const availH = Math.max(100, visibleH - padY * 2);
    const scale = clamp(Math.min(availW / contentW, availH / contentH), 0.4, 1.35);
    const cx = (this._bounds.minX + this._bounds.maxX) / 2;
    const cy = (this._bounds.minY + this._bounds.maxY) / 2;
    this.transform.scale = scale;
    this.transform.x = rect.width / 2 - cx * scale;
    this.transform.y = visibleH / 2 - cy * scale;
    this._applyTransform();
  }

  /**
   * Re-fits when the bottom overlay or the map area changed size, unless the player has panned or
   * zoomed by hand.
   */
  refitIfOverlayChanged() {
    if (this._userMoved || !this._hasFittedOnce) return;
    const inset = Number(this.getBottomInset()) || 0;
    const rect = this.viewportEl.getBoundingClientRect();
    const last = this._lastFitSize || { w: 0, h: 0 };
    if (
      Math.abs(inset - this._lastFitInset) > 24 ||
      Math.abs(rect.width - last.w) > 24 ||
      Math.abs(rect.height - last.h) > 24
    ) {
      this.fitToBoard();
    }
  }

  _applyTransform() {
    const g = this.svgEl.querySelector('#board-camera');
    if (g) {
      g.setAttribute(
        'transform',
        `translate(${this.transform.x.toFixed(1)}, ${this.transform.y.toFixed(1)}) scale(${this.transform.scale.toFixed(3)})`
      );
    }
  }

  /**
   * Renders the full SVG island from redacted `view` + interactive highlight sets.
   */
  render(view, highlights = {}) {
    if (!view) {
      this.svgEl.innerHTML = '';
      return;
    }

    const {
      validTerritoryIds = [],
      selectedTerritoryIds = [],
      showExploreHexes = false,
      selectedExploreHex = null,
    } = highlights;

    const validSet = new Set(validTerritoryIds);
    const selectedSet = new Set(selectedTerritoryIds);
    const clashTid = view.clash?.territoryId || null;

    const territories = Object.values(view.territories);
    const exploreHexes = showExploreHexes ? view.validExploreHexes || [] : [];

    // Compute bounds
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const includePoint = (x, y) => {
      minX = Math.min(minX, x - HEX_SIZE - 8);
      maxX = Math.max(maxX, x + HEX_SIZE + 8);
      minY = Math.min(minY, y - HEX_SIZE - 8);
      maxY = Math.max(maxY, y + HEX_SIZE + 8);
    };
    for (const t of territories) {
      const p = hexToPixel(t.q, t.r);
      includePoint(p.x, p.y);
    }
    for (const h of exploreHexes) {
      const p = hexToPixel(h.q, h.r);
      includePoint(p.x, p.y);
    }
    if (!Number.isFinite(minX)) {
      minX = -120; maxX = 120; minY = -120; maxY = 120;
    }
    this._bounds = { minX, maxX, minY, maxY };

    // Build defs (terrain gradients + glow filter)
    const defsParts = Object.entries(TERRAIN_FILLS).map(
      ([terrain, [c1, c2]]) => `
        <radialGradient id="grad-${terrain}" cx="45%" cy="35%" r="70%">
          <stop offset="0%" stop-color="${c1}" />
          <stop offset="100%" stop-color="${c2}" />
        </radialGradient>`
    );

    // Build Explore hexes
    const exploreMarkup = exploreHexes
      .map((h) => {
        const { x, y } = hexToPixel(h.q, h.r);
        const isSel =
          selectedExploreHex && selectedExploreHex.q === h.q && selectedExploreHex.r === h.r;
        const pts = hexPolygonPoints(0, 0, HEX_SIZE - 4);
        return `<g class="explore-slot${isSel ? ' is-selected' : ''}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" data-explore-q="${h.q}" data-explore-r="${h.r}">
          <polygon class="explore-poly" points="${pts}" />
          <text x="0" y="4" text-anchor="middle" fill="#a5f3e8" font-size="13" font-weight="700">+ Explore</text>
        </g>`;
      })
      .join('');

    // Build Territory hex tiles
    const tilesMarkup = territories
      .map((t) => {
        const def = getTerritoryDef(t.defId);
        const { x, y } = hexToPixel(t.q, t.r);
        const outerPts = hexPolygonPoints(0, 0, HEX_SIZE - 2);
        const innerPts = hexPolygonPoints(0, 0, HEX_SIZE - 7);
        const classes = ['hex-tile'];
        if (validSet.has(t.id)) classes.push('is-valid');
        if (selectedSet.has(t.id)) classes.push('is-selected');
        if (clashTid === t.id) classes.push('is-clash');

        const nameLines = wrapTerritoryName(def ? def.name : t.id);
        const nameMarkup =
          nameLines.length === 1
            ? `<text x="0" y="-23" text-anchor="middle" fill="#f3ebd8" font-family="Georgia,serif" font-size="11.5" font-weight="700">${escapeXml(nameLines[0])}</text>`
            : `<text x="0" y="-29" text-anchor="middle" fill="#f3ebd8" font-family="Georgia,serif" font-size="10.5" font-weight="700">${escapeXml(nameLines[0])}</text>
               <text x="0" y="-18" text-anchor="middle" fill="#f3ebd8" font-family="Georgia,serif" font-size="10.5" font-weight="700">${escapeXml(nameLines[1])}</text>`;

        // Chieftain crown at top vertex
        let chieftainMarkup = '';
        if (t.chieftainColor) {
          const meta = COLOR_META[t.chieftainColor];
          chieftainMarkup = `<g transform="translate(0,-54)">
            <circle cx="0" cy="0" r="10" fill="${meta.hex}" stroke="#f7e5b7" stroke-width="1.5"/>
            <path d="M-5,3 L-4,-4 L0,-1 L4,-4 L5,3 Z" fill="#18130a"/>
          </g>`;
        }

        // Structures row (Capital, Citadels, Sanctuaries, Festival)
        const badges = [];
        if (t.hasCapital) {
          badges.push({ bg: '#735619', stroke: '#f2ca74', text: '★Cap' });
        }
        if (t.citadels > 0) {
          badges.push({ bg: '#3e4756', stroke: '#d4dce8', text: `Cit:${t.citadels}` });
        }
        if (t.sanctuaries > 0) {
          badges.push({ bg: '#1d4d4f', stroke: '#72dfd0', text: `Snc:${t.sanctuaries}` });
        }
        if (t.hasFestival) {
          badges.push({ bg: '#692a1e', stroke: '#ff9d76', text: '✦Fest' });
        }
        if (t.defId === 'territory.mountains') {
          badges.push({ bg: '#472a2a', stroke: '#e89999', text: '▲-1' });
        }
        if (t.defId === 'territory.swamp') {
          badges.push({ bg: '#293933', stroke: '#88b3a2', text: 'NoCit' });
        }

        const badgeWidth = 36;
        const badgeGap = 3;
        const shownBadges = badges.slice(0, 3);
        const totalBadgeW = shownBadges.length * badgeWidth + Math.max(0, shownBadges.length - 1) * badgeGap;
        const badgesMarkup = shownBadges
          .map((b, i) => {
            const bx = -totalBadgeW / 2 + i * (badgeWidth + badgeGap);
            return `<g transform="translate(${bx.toFixed(1)}, 10)">
              <rect x="0" y="0" width="${badgeWidth}" height="16" rx="4" fill="${b.bg}" stroke="${b.stroke}" stroke-width="1"/>
              <text x="${badgeWidth / 2}" y="11.5" text-anchor="middle" fill="#f7f2e7" font-size="9.5" font-weight="700">${escapeXml(b.text)}</text>
            </g>`;
          })
          .join('');

        // Clan tokens row at bottom of hex
        const activeClans = view.players
          .map((p) => ({
            player: p,
            count: (t.clans && t.clans[p.color]) || 0,
            sheltered: clashTid === t.id ? (view.clash.sheltered[p.color] || 0) : 0,
          }))
          .filter((entry) => entry.count > 0);

        const clanSpacing = 26;
        const startCx = -((activeClans.length - 1) * clanSpacing) / 2;
        const clansMarkup = activeClans
          .map((entry, idx) => {
            const cx = startCx + idx * clanSpacing;
            const meta = COLOR_META[entry.player.color];
            const label =
              entry.sheltered > 0 ? `${entry.count - entry.sheltered}+${entry.sheltered}` : `${entry.count}`;
            return `<g transform="translate(${cx.toFixed(1)}, 42)">
              <circle cx="0" cy="0" r="11.5" fill="${meta.hex}" stroke="#f2ead8" stroke-width="1.6"/>
              <text x="0" y="4" text-anchor="middle" fill="#0f1216" font-size="${entry.sheltered > 0 ? '9' : '11.5'}" font-weight="800">${escapeXml(label)}</text>
            </g>`;
          })
          .join('');

        return `<g class="${classes.join(' ')}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" data-territory-id="${t.id}">
          <polygon class="hex-poly" points="${outerPts}" fill="url(#grad-${def ? def.terrain : 'Plains'})" stroke="#0d1117" stroke-width="2.5"/>
          <polygon class="hex-outline" points="${innerPts}" fill="none" stroke="rgba(212,168,83,0.34)" stroke-width="1.3"/>
          ${chieftainMarkup}
          ${nameMarkup}
          <g transform="translate(0,-3)">${terrainGlyphSvg(t.defId, def ? def.terrain : 'Plains')}</g>
          ${badgesMarkup}
          ${clansMarkup}
        </g>`;
      })
      .join('');

    this.svgEl.innerHTML = `
      <defs>${defsParts.join('')}</defs>
      <g id="board-camera">
        ${exploreMarkup}
        ${tilesMarkup}
      </g>
    `;

    // Auto-fit on first render or whenever new territories are added
    if (!this._hasFittedOnce || territories.length !== this._lastTileCount) {
      this._hasFittedOnce = true;
      this._lastTileCount = territories.length;
      this.fitToBoard();
    } else {
      this._applyTransform();
    }
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
