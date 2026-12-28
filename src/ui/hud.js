/**
 * Responsive Top HUD & Collapsible Chronicle (Game Log) Renderer (`src/ui/hud.js`).
 */

import { COLOR_META } from '../engine/gameState.js';
import { EMOTES } from '../mp/protocol.js';
import { icon } from './icons.js';

const PHASE_LABELS = {
  SETUP_HEARTH: 'First Hearth',
  SETUP_SETTLERS: 'Settlers',
  WINTER_DRAFT: 'Draft',
  SUMMER: 'Summer',
  FEUD: 'Feud!',
  GAME_OVER: 'Victory',
};

const SPEED_CYCLE = ['1x', '2x', 'instant'];
const SPEED_LABELS = { '1x': '1x', '2x': '2x', instant: 'Max' };

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const GOAL_LABELS = { reach: 'Reach', rule: 'Rule', grove: 'Reverence' };

/** One victory condition: icon, count, and a bar that fills up toward the goal. */
function goalStat(name, value, met, progress, playerId) {
  const { threshold, verses } = progress;
  const isClose = !met && threshold - value - verses <= 1;
  const state = met ? ' is-met' : isClose ? ' is-close' : '';
  const label = `${GOAL_LABELS[name]} ${value} of ${threshold}${met ? ', met' : isClose ? ', one away' : ''}`;
  const pct = met ? 100 : Math.min(100, Math.round((value / threshold) * 100));
  return `<span class="goal-stat${state}" role="img" aria-label="${label}" data-tip-goal="${name}" data-tip-player="${esc(playerId)}">
    <span class="goal-count">${icon(name)}${value}</span>
    <span class="goal-bar"><span style="width:${pct}%"></span></span>
  </span>`;
}

export function renderHud(hudEl, view, uiState, callbacks) {
  const isOnline = uiState.mode === 'ONLINE' && Boolean(uiState.onlineRoom || uiState.onlineCode);
  const roomCode = uiState.onlineRoom?.code || uiState.onlineCode || '';
  const connStatus = uiState.onlineStatus || 'closed';
  const watchers = isOnline ? uiState.onlineRoom?.spectators || [] : [];
  const watchersTitle = watchers.length ? ` · watching: ${watchers.join(', ')}` : '';
  const roomBadgeHtml = isOnline
    ? `<button type="button" class="badge room-badge is-${esc(connStatus)}" data-action="copy-room" aria-label="Online room ${esc(roomCode)} (${esc(connStatus)})${esc(watchersTitle)} — copy invite link"><span class="conn-dot"></span>${esc(roomCode)}${watchers.length ? ` <span class="watch-count" data-testid="watch-count">👁${watchers.length}</span>` : ''}</button>`
    : '';

  if (!view) {
    hudEl.innerHTML = `
      <div class="hud-row">
        <div class="hud-status-group">
          <span class="badge phase-badge">FINNISH</span>
          ${roomBadgeHtml}
        </div>
        <div class="hud-actions">
          <button class="icon-btn compact" type="button" data-action="rules" data-help="rules">Rules</button>
          <button class="icon-btn compact" type="button" data-action="menu" data-help="menu">New</button>
        </div>
      </div>`;
    bindHudEvents(hudEl, callbacks);
    return;
  }

  const phaseLabel = PHASE_LABELS[view.phase] || view.phase;
  const isClockwise = view.direction === 1;
  const dirTitle = `Cranes turn order (${isClockwise ? 'Clockwise / North' : 'Counterclockwise / South'})`;
  const elder = view.players[view.elderIndex];
  const speedLabel = SPEED_LABELS[uiState.botSpeed] || '1x';
  const isFeud = view.phase === 'FEUD';
  const showSpeedBtn = !isOnline || (Boolean(uiState.onlineRoom?.hasBots) && Boolean(uiState.onlineRoom?.isHost));
  const seatsByPlayerId = new Map(
    (uiState.onlineRoom?.seats || []).map((s) => [s.playerId, s])
  );

  const playerPills = view.players
    .map((p) => {
      const meta = COLOR_META[p.color] || { hex: '#ccc' };
      const isPendingActor = view.pending && view.pending.playerId === p.id;
      const pr = p.progress;
      const seat = seatsByPlayerId.get(p.id);
      const isDisconnected = Boolean(isOnline && seat && seat.kind === 'human' && !seat.connected);
      const classes = ['player-pill'];
      if (isPendingActor) classes.push('is-active');
      if (p.hasSeeker) classes.push('has-seeker');
      if (isDisconnected) classes.push('is-offline');

      const icons = [];
      if (pr.verses > 0) icons.push(`<span class="verse-tag" data-tip-icon="verses" data-tip-player="${esc(p.id)}" aria-label="${pr.verses} Verses">★${pr.verses}</span>`);
      if (p.isElder) icons.push(`<span data-tip-icon="elder" data-tip-player="${esc(p.id)}" aria-label="Elder">♛</span>`);
      if (p.hasSeeker) icons.push(`<span data-tip-icon="seeker" data-tip-player="${esc(p.id)}" aria-label="Foxfire Seeker">⚜</span>`);
      if (p.hasPassed && view.phase === 'SUMMER') icons.push(`<span data-tip-icon="passed" data-tip-player="${esc(p.id)}" aria-label="Passed">⏸</span>`);
      if (isDisconnected) icons.push(`<span class="offline-flag" data-tip-icon="offline" data-tip-player="${esc(p.id)}" aria-label="Disconnected">○</span>`);
      if (isOnline && seat?.coveredByBot) icons.push(`<span class="offline-flag" data-tip-icon="bot_cover" data-tip-player="${esc(p.id)}" aria-label="AI playing">🤖</span>`);
      const bubble = isOnline ? uiState.emoteBubbles?.[p.id] : null;
      const bubbleHtml = bubble
        ? `<span class="emote-bubble" data-testid="emote-bubble" aria-label="${esc(p.name)} reacted ${esc(bubble.emote)}">${esc(bubble.emote)}</span>`
        : '';

      const botTag =
        p.isBot && !seat?.coveredByBot
          ? `<span class="bot-tag" data-tip-icon="bot" data-tip-player="${esc(p.id)}" aria-label="AI bot"><span class="bot-paren">(</span>🤖<span class="bot-paren">)</span></span>`
          : '';

      return `<button type="button" class="${classes.join(' ')}" data-inspect-player="${esc(p.id)}" aria-label="Inspect ${esc(p.name)}">
        ${bubbleHtml}
        <div class="player-pill-top">
          <span class="player-pill-name">
            <span class="color-dot" style="background:${meta.hex}"></span>
            <span class="player-pill-label">${esc(p.name)}</span>${botTag}
          </span>
          <span class="player-pill-icons">${icons.join('')}</span>
        </div>
        <div class="player-pill-stats">
          ${goalStat('reach', pr.reach, pr.reachMet, pr, p.id)}
          ${goalStat('rule', pr.rule, pr.ruleMet, pr, p.id)}
          ${goalStat('grove', pr.reverence, pr.reverenceMet, pr, p.id)}
        </div>
      </button>`;
    })
    .join('');

  hudEl.innerHTML = `
    <div class="hud-row">
      <div class="hud-status-group">
        ${roomBadgeHtml}
        <span class="badge ${isFeud ? 'feud-badge' : 'phase-badge'}" data-help="phase">R${view.round}·${esc(phaseLabel)}</span>
        <span class="badge dir-badge" data-help="cranes" role="img" aria-label="${dirTitle}" title="${dirTitle}">${isClockwise ? '↻' : '↺'}<span class="dir-text">${isClockwise ? 'CW' : 'CCW'}</span></span>
        ${elder ? `<span class="badge elder-badge" data-help="elder" title="Current Elder">♛ ${esc(elder.name)}${elder.isBot ? ' (🤖)' : ''}</span>` : ''}
      </div>
      <div class="hud-actions">
        ${showSpeedBtn ? `<button class="icon-btn compact" type="button" data-action="speed" data-help="speed" title="Bot speed: ${speedLabel}">⚡${speedLabel}</button>` : ''}
        <button class="icon-btn compact" type="button" data-action="table" data-help="table" title="Discards & Table" aria-label="Discards and table">${icon('table', 16)}</button>
        <button class="icon-btn compact ${uiState.logOpen ? 'active' : ''}" type="button" data-action="log" data-help="log" title="Game Log">Log</button>
        <button class="icon-btn compact" type="button" data-action="rules" data-help="rules" title="Rules Reference">?</button>
        <button class="icon-btn compact" type="button" data-action="menu" data-help="menu" title="Game Menu">☰</button>
      </div>
    </div>
    <div class="player-strip">${playerPills}</div>
  `;

  bindHudEvents(hudEl, callbacks);
}

function bindHudEvents(hudEl, callbacks) {
  hudEl.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.getAttribute('data-action');
      if (act === 'speed') {
        const cur = callbacks.getBotSpeed();
        const next = SPEED_CYCLE[(SPEED_CYCLE.indexOf(cur) + 1) % SPEED_CYCLE.length];
        callbacks.onChangeSpeed(next);
      } else if (act === 'copy-room') {
        callbacks.onCopyInvite?.();
      } else if (act === 'table') {
        callbacks.onOpenTable();
      } else if (act === 'log') {
        callbacks.onToggleLog();
      } else if (act === 'rules') {
        callbacks.onOpenRules();
      } else if (act === 'menu') {
        callbacks.onOpenMenu();
      }
    });
  });

  hudEl.querySelectorAll('[data-inspect-player]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onInspectPlayer(btn.getAttribute('data-inspect-player'));
    });
  });
}

const YOU_VERBS = {
  declares: 'declare',
  has: 'have',
  is: 'are',
  removes: 'remove',
  loses: 'lose',
  makes: 'make',
  opens: 'open',
  remains: 'remain',
  becomes: 'become',
  holds: 'hold',
  wins: 'win',
};

/**
 * The local human is named "You", so engine log lines like "You declares" need second-person verbs.
 */
export function fixYouGrammar(text) {
  return String(text)
    .replace(/\bYou (declares|has|is|removes|loses|makes|opens|remains|becomes|holds|wins)\b/g, (_, v) => `You ${YOU_VERBS[v]}`)
    .replace(/\bYou's\b/g, 'Your');
}

export function renderLogDrawer(logContentEl, view) {
  if (!view || !view.log) {
    logContentEl.innerHTML = '<div class="log-entry">No events yet.</div>';
    return;
  }
  const entries = view.log.slice(-120);
  logContentEl.innerHTML = entries
    .map(
      (entry) =>
        `<div class="log-entry type-${esc(entry.type)}"><span style="opacity:0.6">R${entry.round}</span> ${esc(fixYouGrammar(entry.text))}</div>`
    )
    .join('');
  logContentEl.scrollTop = logContentEl.scrollHeight;
}

/**
 * Online only: the quick-reaction button that sits under the map zoom controls, and its picker.
 */
export function renderEmoteHost(hostEl, view, uiState, callbacks) {
  if (!hostEl) return;
  const room = uiState.mode === 'ONLINE' ? uiState.onlineRoom : null;
  const canEmote = Boolean(view && room && room.mySeat !== null && room.mySeat !== undefined);
  if (!canEmote) {
    hostEl.innerHTML = '';
    return;
  }
  const open = Boolean(uiState.emoteMenuOpen);
  hostEl.innerHTML = `
    <button class="icon-btn ${open ? 'active' : ''}" type="button" data-emote-toggle title="Send a quick reaction" aria-label="Send a quick reaction" aria-expanded="${open}">🙂</button>
    ${
      open
        ? `<div class="emote-picker" role="menu" data-testid="emote-picker">${EMOTES.map(
            (e) => `<button type="button" role="menuitem" class="emote-choice" data-emote="${esc(e)}">${esc(e)}</button>`
          ).join('')}</div>`
        : ''
    }`;
  hostEl.querySelector('[data-emote-toggle]')?.addEventListener('click', () => callbacks.onToggleEmoteMenu?.());
  hostEl.querySelectorAll('[data-emote]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onSendEmote?.(btn.getAttribute('data-emote')));
  });
}
