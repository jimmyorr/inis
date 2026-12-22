/**
 * Context-Aware Prompt Bar, Card Targeting Controller, Feud HUD, & Knot Reaction Banner (`src/ui/prompts.js`).
 */

import { CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { COLOR_META } from '../engine/gameState.js';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tName(view, tid) {
  const t = view.territories[tid];
  return t ? getTerritoryDef(t.defId)?.name || tid : tid;
}

function pName(view, pid) {
  return view.players.find((p) => p.id === pid)?.name || pid;
}

function settlersOf(t, color) {
  return (t?.settlers && t.settlers[color]) || 0;
}

function oppSettlersIn(t, color) {
  let s = 0;
  for (const [c, cnt] of Object.entries(t?.settlers || {})) {
    if (c !== color && cnt > 0) s += cnt;
  }
  return s;
}

/**
 * Returns valid map highlight targets for the current prompt or active card targeting state.
 */
export function computeBoardHighlights(view, uiState) {
  const out = {
    validTerritoryIds: [],
    selectedTerritoryIds: [],
    showExploreHexes: false,
    selectedExploreHex: null,
  };
  if (!view || !view.legal?.isMyTurn) return out;

  const me = view.players.find((p) => p.id === view.viewerId);
  const all = Object.values(view.territories);
  const kind = view.pending?.kind;

  if (kind === 'SETUP_HEARTH') {
    out.validTerritoryIds = view.legal.validTerritories || [];
    if (uiState.setupTerritoryId) out.selectedTerritoryIds = [uiState.setupTerritoryId];
    return out;
  }

  if (kind === 'SETUP_SETTLER') {
    out.validTerritoryIds = Object.keys(view.territories);
    if (uiState.setupTerritoryId) out.selectedTerritoryIds = [uiState.setupTerritoryId];
    return out;
  }

  if (kind === 'CHOICE' && view.pendingChoice?.kind === 'ZERO_SETTLERS_RECOVERY') {
    out.validTerritoryIds = Object.keys(view.territories);
    if (uiState.setupTerritoryId) out.selectedTerritoryIds = [uiState.setupTerritoryId];
    return out;
  }

  if (kind === 'FEUD_MANEUVER' && uiState.retreatMode) {
    out.validTerritoryIds = view.legal.retreatTargets || [];
    if (uiState.retreatToId) out.selectedTerritoryIds = [uiState.retreatToId];
    return out;
  }

  if (kind === 'SUMMER_TURN' && uiState.targeting) {
    const tg = uiState.targeting;
    const cid = tg.cardId;
    const myColor = me.color;

    if (cid === 'action.into_the_wild' || cid === 'song.the_world_egg') {
      out.showExploreHexes = true;
      out.selectedExploreHex = tg.exploreHex || null;
      return out;
    }
    if (cid === 'action.build_hillfort') {
      out.validTerritoryIds = all
        .filter((t) => settlersOf(t, myColor) > 0 && getTerritoryDef(t.defId)?.canBuildHillfort)
        .map((t) => t.id);
    } else if (cid === 'action.hallow_grove' || cid === 'action.wedding_guests' || cid === 'song.maiden_of_pohjola' || cid === 'song.vainamoinens_kantele') {
      out.validTerritoryIds = all.filter((t) => settlersOf(t, myColor) > 0).map((t) => t.id);
    } else if (cid === 'action.new_settlers') {
      out.validTerritoryIds = all.filter((t) => settlersOf(t, myColor) > 0).map((t) => t.id);
      out.selectedTerritoryIds = [...(tg.territoryIds || [])];
      return out;
    } else if (cid === 'action.juhannus' || cid === 'song.the_magic_mill') {
      out.validTerritoryIds = all
        .filter((t) => settlersOf(t, myColor) > 0 && t.groves > 0)
        .map((t) => t.id);
    } else if (cid === 'song.tapios_grove') {
      out.validTerritoryIds = all
        .filter((t) => settlersOf(t, myColor) > 0 && t.groves === 0)
        .map((t) => t.id);
    } else if (cid === 'action.sword_bearer') {
      out.validTerritoryIds = all
        .filter((t) => settlersOf(t, myColor) > 0 && oppSettlersIn(t, myColor) > 0)
        .map((t) => t.id);
    } else if (cid === 'song.louhis_plague') {
      out.validTerritoryIds = all
        .filter((t) => Object.keys(t.settlers || {}).length > 0)
        .map((t) => t.id);
    } else if (cid === 'song.sampsa_sows_the_land') {
      out.validTerritoryIds = all.map((t) => t.id);
    } else if (cid === 'song.louhi_of_the_north') {
      out.validTerritoryIds = all
        .filter((t) => Object.keys(t.settlers || {}).length >= 2)
        .map((t) => t.id);
    } else if (cid === 'action.muster') {
      out.validTerritoryIds = all
        .filter((t) =>
          t.adjacent.some((aid) => settlersOf(view.territories[aid], myColor) > 0)
        )
        .map((t) => t.id);
    } else if (cid === 'action.slash_and_burn' || cid === 'action.ski_runner' || cid === 'action.trackers') {
      if (!tg.fromTerritoryId) {
        out.validTerritoryIds = all
          .filter((t) => settlersOf(t, myColor) > 0 && t.adjacent.length > 0)
          .map((t) => t.id);
      } else {
        out.validTerritoryIds = [...(view.territories[tg.fromTerritoryId]?.adjacent || [])];
        out.selectedTerritoryIds = [tg.fromTerritoryId];
        if (tg.toTerritoryId) out.selectedTerritoryIds.push(tg.toTerritoryId);
        return out;
      }
    } else if (cid === 'homestead.open_fields') {
      const fields = all.find((t) => t.defId === 'territory.open_fields');
      if (fields) {
        out.validTerritoryIds = [...fields.adjacent];
        out.selectedTerritoryIds = [fields.id];
        if (tg.toTerritoryId) out.selectedTerritoryIds.push(tg.toTerritoryId);
        return out;
      }
    } else if (cid === 'song.the_copper_boat') {
      if (!tg.fromTerritoryId) {
        out.validTerritoryIds = all.filter((t) => settlersOf(t, myColor) > 0).map((t) => t.id);
      } else {
        out.validTerritoryIds = all.filter((t) => t.id !== tg.fromTerritoryId).map((t) => t.id);
        out.selectedTerritoryIds = [tg.fromTerritoryId];
        if (tg.toTerritoryId) out.selectedTerritoryIds.push(tg.toTerritoryId);
        return out;
      }
    } else if (cid === 'song.hiisis_elk') {
      if (!tg.fromTerritoryId) {
        out.validTerritoryIds = all
          .filter((t) => settlersOf(t, myColor) > 0 && oppSettlersIn(t, myColor) > 0 && t.adjacent.length > 0)
          .map((t) => t.id);
      } else {
        out.validTerritoryIds = [...(view.territories[tg.fromTerritoryId]?.adjacent || [])];
        out.selectedTerritoryIds = [tg.fromTerritoryId];
        if (tg.toTerritoryId) out.selectedTerritoryIds.push(tg.toTerritoryId);
        return out;
      }
    }

    if (tg.territoryId) out.selectedTerritoryIds = [tg.territoryId];
    if (tg.toTerritoryId && !out.selectedTerritoryIds.includes(tg.toTerritoryId)) {
      out.selectedTerritoryIds.push(tg.toTerritoryId);
    }
  }

  return out;
}

/**
 * Cards that require zero targeting and can be executed immediately once Play is tapped in the Card Inspector.
 */
export function isImmediateSummerCard(cardId) {
  return [
    'action.kantele_player',
    'action.talkoot',
    'homestead.mire',
    'song.mielikkis_blessing',
    'song.antero_vipunen',
    'song.wedding_at_pohjola',
    'song.the_great_oak',
    'song.the_golden_bride',
    'song.vainamoinens_return',
  ].includes(cardId);
}

/**
 * Renders the prompt host overlay.
 */
/**
 * Online only: disconnected human seats the game is waiting on right now (the current actor, or
 * anyone still to draft), so the prompt can say why nothing is happening.
 */
function awaySeatsHoldingUp(view, uiState) {
  const room = uiState?.mode === 'ONLINE' ? uiState.onlineRoom : null;
  if (!room || !view?.pending) return [];
  const waitingIds =
    view.pending.kind === 'DRAFT' ? view.draft?.waitingIds || [view.pending.playerId] : [view.pending.playerId];
  return (room.seats || []).filter(
    (s) => waitingIds.includes(s.playerId) && s.kind === 'human' && !s.connected && s.index !== room.mySeat
  );
}

export function renderPrompt(promptEl, view, uiState, callbacks) {
  if (!view || view.phase === 'GAME_OVER') {
    promptEl.innerHTML = '';
    return;
  }

  const pending = view.pending;
  if (!pending) {
    promptEl.innerHTML = '';
    return;
  }

  // If Draft modal is open and user clicked "Peek Map", show a compact Return-to-Draft button
  if (pending.kind === 'DRAFT' && view.legal?.isMyTurn) {
    if (uiState.peekMapDuringDraft) {
      promptEl.innerHTML = `
        <div class="prompt-card">
          <div class="prompt-header">
            <h3 class="prompt-title">Peeking at the map</h3>
            <button type="button" class="btn btn-primary" data-resume-draft>Resume draft</button>
          </div>
        </div>`;
      promptEl.querySelector('[data-resume-draft]')?.addEventListener('click', callbacks.onResumeDraft);
    } else {
      promptEl.innerHTML = '';
    }
    return;
  }

  // Waiting on a bot
  if (pending.playerId !== view.viewerId) {
    const actor = pName(view, pending.playerId);
    const labelMap = {
      SETUP_HEARTH: `${actor} is choosing the First Hearth…`,
      SETUP_SETTLER: `${actor} is placing a starting settler…`,
      DRAFT: `Waiting for ${(view.draft?.waitingIds || [pending.playerId]).map((pid) => pName(view, pid)).join(', ')} to draft…`,
      SUMMER_TURN: `${actor}'s turn…`,
      FEUD_SHELTER: `${actor} is choosing Hillfort shelter…`,
      FEUD_MANEUVER: `${actor} is choosing a feud maneuver…`,
      STRIKE_RESPONSE: `${actor} is answering a strike…`,
      REACTION: `${actor} is considering a Knot reaction…`,
      CHOICE: `${actor} is making a choice…`,
    };
    const away = awaySeatsHoldingUp(view, uiState);
    const room = uiState.onlineRoom;
    const awayHtml = away.length
      ? `<div class="away-note" data-testid="away-note">
          <span>${esc(away.map((s) => s.name).join(', '))} ${away.length === 1 ? 'is' : 'are'} disconnected.
          ${room?.isHost ? '' : 'The host can let the AI play for them.'}</span>
          ${
            room?.isHost
              ? away
                  .map(
                    (s) =>
                      `<button type="button" class="btn btn-teal btn-compact" data-botify-away="${s.index}">Let AI play for ${esc(s.name)}</button>`
                  )
                  .join('')
              : ''
          }
        </div>`
      : '';
    promptEl.innerHTML = `
      <div class="prompt-card is-waiting">
        <p class="prompt-body">${esc(labelMap[pending.kind] || `${actor} is acting…`)}</p>
        ${awayHtml}
      </div>`;
    promptEl.querySelectorAll('[data-botify-away]').forEach((btn) => {
      btn.addEventListener('click', () => callbacks.onHandSeatToBot?.(Number(btn.getAttribute('data-botify-away'))));
    });
    return;
  }

  const me = view.players.find((p) => p.id === view.viewerId);

  switch (pending.kind) {
    case 'SETUP_HEARTH':
      renderSetupHearthPrompt(promptEl, view, uiState, callbacks);
      return;
    case 'SETUP_SETTLER':
      renderSetupSettlerPrompt(promptEl, view, uiState, callbacks);
      return;
    case 'CHOICE':
      if (view.pendingChoice?.kind === 'ZERO_SETTLERS_RECOVERY') {
        renderZeroSettlersPrompt(promptEl, view, uiState, callbacks);
      } else {
        // Other choices render in modal sheet
        promptEl.innerHTML = '';
      }
      return;
    case 'REACTION':
      renderReactionPrompt(promptEl, view, uiState, callbacks);
      return;
    case 'FEUD_SHELTER':
      renderFeudShelterPrompt(promptEl, view, callbacks);
      return;
    case 'FEUD_MANEUVER':
      renderFeudManeuverPrompt(promptEl, view, uiState, callbacks);
      return;
    case 'STRIKE_RESPONSE':
      renderStrikeResponsePrompt(promptEl, view, me, callbacks);
      return;
    case 'SUMMER_TURN':
      if (uiState.targeting) {
        renderCardTargetingPrompt(promptEl, view, me, uiState.targeting, callbacks);
      } else {
        renderSummerIdlePrompt(promptEl, view, me, callbacks);
      }
      return;
    default:
      promptEl.innerHTML = '';
  }
}

function renderSetupHearthPrompt(promptEl, view, uiState, callbacks) {
  const sel = uiState.setupTerritoryId;
  promptEl.innerHTML = `
    <div class="prompt-card is-compact">
      <div class="prompt-compact-main">
        <div class="prompt-header">
          <h3 class="prompt-title">Choose First Hearth (Elder)</h3>
        </div>
        <p class="prompt-body">
          ${sel ? `First Hearth in <strong>${esc(tName(view, sel))}</strong> (+1 Sacred Grove).` : 'Tap a highlighted territory (+1 Sacred Grove).'}
        </p>
      </div>
      <div class="prompt-actions">
        <button type="button" class="btn btn-primary btn-compact-h" data-confirm ${sel ? '' : 'disabled'}>Confirm</button>
      </div>
    </div>`;
  promptEl.querySelector('[data-confirm]')?.addEventListener('click', () => {
    if (sel) callbacks.onSubmitAction({ type: 'SETUP_HEARTH', payload: { territoryId: sel } });
  });
}

function renderSetupSettlerPrompt(promptEl, view, uiState, callbacks) {
  const me = view.players.find((p) => p.id === view.viewerId);
  const placed = 12 - me.settlerReserve;
  const sel = uiState.setupTerritoryId;
  promptEl.innerHTML = `
    <div class="prompt-card is-compact">
      <div class="prompt-compact-main">
        <div class="prompt-header">
          <h3 class="prompt-title">Place starting settler (${placed + 1}/2)</h3>
        </div>
        <p class="prompt-body">
          ${sel ? `Deploy 1 settler to <strong>${esc(tName(view, sel))}</strong>.` : 'Tap any territory to deploy 1 settler.'}
        </p>
      </div>
      <div class="prompt-actions">
        <button type="button" class="btn btn-primary btn-compact-h" data-confirm ${sel ? '' : 'disabled'}>Confirm</button>
      </div>
    </div>`;
  promptEl.querySelector('[data-confirm]')?.addEventListener('click', () => {
    if (sel) callbacks.onSubmitAction({ type: 'SETUP_SETTLER', payload: { territoryId: sel } });
  });
}

function renderZeroSettlersPrompt(promptEl, view, uiState, callbacks) {
  const rem = view.pendingChoice?.remaining || 1;
  const sel = uiState.setupTerritoryId;
  promptEl.innerHTML = `
    <div class="prompt-card is-compact">
      <div class="prompt-compact-main">
        <div class="prompt-header">
          <h3 class="prompt-title">Recovery (${rem} settler${rem > 1 ? 's' : ''} left)</h3>
        </div>
        <p class="prompt-body">
          ${sel ? `Place 1 settler in <strong>${esc(tName(view, sel))}</strong> (no feud).` : '0 settlers on board — tap a territory (no feud).'}
        </p>
      </div>
      <div class="prompt-actions">
        <button type="button" class="btn btn-primary btn-compact-h" data-confirm ${sel ? '' : 'disabled'}>Place settler</button>
      </div>
    </div>`;
  promptEl.querySelector('[data-confirm]')?.addEventListener('click', () => {
    if (sel) callbacks.onSubmitAction({ type: 'RESOLVE_CHOICE', payload: { territoryId: sel } });
  });
}

function renderSummerIdlePrompt(promptEl, view, me, callbacks) {
  const legal = view.legal;
  const hint = legal.mustPlaySummerCard
    ? 'As Elder, play a Summer card to open.'
    : legal.canClaimSeeker
      ? 'Play a card, claim Foxfire Seeker, or Pass.'
      : 'Tap a card below to play, or Pass.';

  promptEl.innerHTML = `
    <div class="prompt-card is-compact">
      <div class="prompt-compact-main">
        <div class="prompt-header">
          <h3 class="prompt-title">Your turn</h3>
          ${me.progress.metCount > 0 ? `<span class="badge" data-help="verses">★ ${me.progress.metCount} Met</span>` : ''}
        </div>
        <p class="prompt-body">${esc(hint)}</p>
      </div>
      <div class="prompt-actions">
        ${
          legal.canClaimSeeker
            ? `<button type="button" class="btn btn-primary btn-compact-h" data-seeker data-help="seeker">⚜ Foxfire Seeker</button>`
            : ''
        }
        ${
          legal.canPass
            ? `<button type="button" class="btn btn-ghost btn-compact-h" data-pass data-help="pass">Pass turn</button>`
            : ''
        }
      </div>
    </div>`;

  promptEl.querySelector('[data-seeker]')?.addEventListener('click', callbacks.onClaimSeeker);
  promptEl.querySelector('[data-pass]')?.addEventListener('click', callbacks.onPassTurn);
}

function renderReactionPrompt(promptEl, view, uiState, callbacks) {
  const r = view.reaction;
  const legalCards = r.legalCardIds || [];

  const titleMap = {
    COUNTER_PLAY: 'Knot Interrupt — Cancel Card?',
    TURN_END: 'Knot Window — End of Turn',
    AFTER_STRIKE: 'Knot Window — After Strike',
    AFTER_DUEL: 'Knot Window — After Maneuver',
    HILLFORTS_END: 'Hillforts Step Over — Break the Shelter?',
    RESOLUTION_START: 'Esker Homestead — Feud Order',
    DRAFT_END: "Draft Complete — The Bleeding Brush",
    FELLS_ENTRY: 'Fells Entry — Ignore Penalty?',
    SONG_DRAW_MODIFIER: 'Rune Song Draw — Draw Extra?',
  };

  let contextLine = r.declaredSummary || '';
  if (!contextLine && r.subjectCardId) {
    contextLine = `${pName(view, r.subjectPlayerId)} played ${getCardDef(r.subjectCardId)?.name || r.subjectCardId}.`;
  } else if (!contextLine && r.trigger === 'AFTER_STRIKE') {
    contextLine = `Your strike against ${pName(view, r.targetPlayerId)} resolved.`;
  } else if (!contextLine && r.trigger === 'FELLS_ENTRY') {
    contextLine = 'Your settlers entered the Fells. Play Fells Homestead to ignore the toll?';
  } else if (!contextLine && r.trigger === 'SONG_DRAW_MODIFIER') {
    contextLine = 'You are drawing a Rune Song card. Play your Knot to draw 1 extra and pick 1?';
  } else if (!contextLine && r.trigger === 'DRAFT_END') {
    contextLine = "Swap 1 of your Village cards with the set-aside Village card?";
  }

  const cardsHtml = legalCards
    .map((cid) => {
      const def = getCardDef(cid);
      return `<button type="button" class="btn btn-primary" data-react-card="${esc(cid)}" data-help-card="${esc(cid)}">⌘ Play ${esc(def.name)}</button>`;
    })
    .join('');

  const descriptions = legalCards
    .map((cid) => {
      const def = getCardDef(cid);
      return `<div style="font-size:12px;color:var(--parchment-dim)"><strong>${esc(def.name)}:</strong> ${esc(def.knotText || def.text)}</div>`;
    })
    .join('');

  promptEl.innerHTML = `
    <div class="prompt-card is-reaction" data-testid="reaction-banner">
      <div class="prompt-header">
        <h3 class="prompt-title">${esc(titleMap[r.trigger] || 'Knot reaction')}</h3>
      </div>
      ${contextLine ? `<p class="prompt-body"><strong>${esc(contextLine)}</strong></p>` : ''}
      ${descriptions}
      <div class="prompt-actions">
        ${cardsHtml}
        <button type="button" class="btn btn-ghost" data-react-pass>Decline / pass</button>
      </div>
    </div>`;

  promptEl.querySelectorAll('[data-react-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.getAttribute('data-react-card');
      const payload = { cardId: cid };
      if (cid === 'homestead.esker') {
        payload.targetPlayerId = view.viewerId;
      }
      callbacks.onSubmitAction({ type: 'REACT', payload });
    });
  });

  promptEl.querySelector('[data-react-pass]')?.addEventListener('click', () => {
    callbacks.onSubmitAction({ type: 'REACT', payload: { pass: true } });
  });
}

function renderFeudFightersHtml(view) {
  const feud = view.feud;
  const t = view.territories[feud.territoryId];
  return view.players
    .filter((p) => settlersOf(t, p.color) > 0)
    .map((p) => {
      const total = settlersOf(t, p.color);
      const shelt = feud.sheltered[p.color] || 0;
      const exp = total - shelt;
      const meta = COLOR_META[p.color];
      const peace = feud.agreedToEnd.includes(p.id) ? ' 🕊' : '';
      return `<span class="fighter-chip">
        <span class="color-dot" style="background:${meta.hex}"></span>
        <strong>${esc(p.name)}</strong>: ${exp} exp${shelt > 0 ? ` / ${shelt} Fort` : ''}${peace}
      </span>`;
    })
    .join('');
}

function renderFeudShelterPrompt(promptEl, view, callbacks) {
  const feud = view.feud;
  const max = view.legal.maxShelter || 0;
  promptEl.innerHTML = `
    <div class="prompt-card is-feud" data-testid="feud-panel">
      <div class="prompt-header">
        <h3 class="prompt-title" data-help="feud_shelter">Feud in ${esc(tName(view, feud.territoryId))} — Hillfort shelter</h3>
      </div>
      <div class="feud-fighters">${renderFeudFightersHtml(view)}</div>
      <p class="prompt-body">You may shelter up to <strong>${max}</strong> exposed settler${max > 1 ? 's' : ''} inside unoccupied Hillforts.</p>
      <div class="prompt-actions">
        ${max >= 1 ? `<button type="button" class="btn btn-teal" data-shelter="1" data-help="feud_shelter">Shelter 1 settler</button>` : ''}
        ${max >= 2 ? `<button type="button" class="btn btn-primary" data-shelter="${max}" data-help="feud_shelter">Shelter all (${max})</button>` : ''}
        <button type="button" class="btn btn-ghost" data-shelter="0" data-help="feud_shelter">Do not shelter</button>
      </div>
    </div>`;

  promptEl.querySelectorAll('[data-shelter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const count = Number(btn.getAttribute('data-shelter'));
      callbacks.onSubmitAction({
        type: 'FEUD_SHELTER',
        payload: count > 0 ? { shelter: true, count } : { shelter: false },
      });
    });
  });
}

function renderFeudManeuverPrompt(promptEl, view, uiState, callbacks) {
  const feud = view.feud;
  const legal = view.legal;

  if (uiState.retreatMode) {
    const sel = uiState.retreatToId;
    promptEl.innerHTML = `
      <div class="prompt-card is-feud" data-testid="feud-panel">
        <div class="prompt-header">
          <h3 class="prompt-title" data-help="feud_retreat">Retreat from ${esc(tName(view, feud.territoryId))}</h3>
        </div>
        <p class="prompt-body">
          Tap a highlighted adjacent territory where you are <strong>Leader</strong>.
          ${sel ? `Destination: <strong>${esc(tName(view, sel))}</strong> (${legal.myExposed} exposed settlers).` : ''}
        </p>
        <div class="prompt-actions">
          <button type="button" class="btn btn-teal" data-confirm-retreat data-help="feud_retreat" ${sel ? '' : 'disabled'}>Confirm retreat</button>
          <button type="button" class="btn btn-ghost" data-cancel-retreat>Back</button>
        </div>
      </div>`;
    promptEl.querySelector('[data-confirm-retreat]')?.addEventListener('click', () => {
      if (sel) {
        callbacks.onExitRetreatMode();
        callbacks.onSubmitAction({
          type: 'FEUD_RETREAT',
          payload: { toTerritoryId: sel, amount: legal.myExposed },
        });
      }
    });
    promptEl.querySelector('[data-cancel-retreat]')?.addEventListener('click', callbacks.onExitRetreatMode);
    return;
  }

  const strikeBtns = (legal.strikeTargets || [])
    .map((pid) => {
      let html = `<button type="button" class="btn btn-danger" data-strike="${esc(pid)}" data-help="feud_strike">⚔ Strike ${esc(pName(view, pid))}</button>`;
      if (legal.canUseBogIron) {
        html += `<button type="button" class="btn btn-danger" data-strike-iron="${esc(pid)}" data-help="feud_bog_iron">⚔+Bog Iron Works ${esc(pName(view, pid))}</button>`;
      }
      return html;
    })
    .join('');

  const knotBtns = (legal.knotCards || [])
    .map((cid) => `<button type="button" class="btn btn-primary" data-feud-knot="${esc(cid)}" data-help-card="${esc(cid)}">⌘ ${esc(getCardDef(cid).name)}</button>`)
    .join('');

  const peaceNote = feud.agreedToEnd.length > 0
    ? `<p class="prompt-body" style="color:var(--teal)">Peace proposed by: ${feud.agreedToEnd.map((id) => esc(pName(view, id))).join(', ')}</p>`
    : '';

  promptEl.innerHTML = `
    <div class="prompt-card is-feud" data-testid="feud-panel">
      <div class="prompt-header">
        <h3 class="prompt-title">Feud in ${esc(tName(view, feud.territoryId))} — Your maneuver</h3>
        ${feud.noKnots ? '<span class="badge feud-badge" data-help-card="song.sung_into_the_swamp">No Knots</span>' : ''}
      </div>
      <div class="feud-fighters">${renderFeudFightersHtml(view)}</div>
      ${peaceNote}
      <div class="prompt-actions">
        ${strikeBtns}
        ${
          (legal.retreatTargets || []).length > 0
            ? `<button type="button" class="btn btn-teal" data-start-retreat data-help="feud_retreat">↩ Retreat</button>`
            : ''
        }
        ${knotBtns}
        <button type="button" class="btn btn-ghost" data-peace data-help="feud_peace">🕊 Propose peace</button>
      </div>
    </div>`;

  promptEl.querySelectorAll('[data-strike]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onSubmitAction({
        type: 'FEUD_STRIKE',
        payload: { targetPlayerId: btn.getAttribute('data-strike'), useBogIron: false },
      });
    });
  });
  promptEl.querySelectorAll('[data-strike-iron]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onSubmitAction({
        type: 'FEUD_STRIKE',
        payload: { targetPlayerId: btn.getAttribute('data-strike-iron'), useBogIron: true },
      });
    });
  });
  promptEl.querySelector('[data-start-retreat]')?.addEventListener('click', () => {
    callbacks.onStartRetreatMode(legal.retreatTargets[0]);
  });
  promptEl.querySelectorAll('[data-feud-knot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onSubmitAction({
        type: 'FEUD_KNOT',
        payload: { cardId: btn.getAttribute('data-feud-knot') },
      });
    });
  });
  promptEl.querySelector('[data-peace]')?.addEventListener('click', () => {
    callbacks.onSubmitAction({ type: 'FEUD_PEACE', payload: {} });
  });
}

function renderStrikeResponsePrompt(promptEl, view, me, callbacks) {
  const feud = view.feud;
  const legal = view.legal;
  const strikerName = pName(view, feud.pendingStrike?.strikerId);

  const defBtns = (legal.defenceKnots || [])
    .map((cid) => `<button type="button" class="btn btn-primary" data-def-knot="${esc(cid)}" data-help-card="${esc(cid)}">⌘ ${esc(getCardDef(cid).name)}</button>`)
    .join('');

  const discardBtns = legal.canDiscardAction
    ? (legal.actionCards || [])
        .map((cid) => `<button type="button" class="btn btn-teal" data-def-discard="${esc(cid)}" data-help="strike_discard">Discard ${esc(getCardDef(cid).name)}</button>`)
        .join('')
    : '';

  promptEl.innerHTML = `
    <div class="prompt-card is-reaction" data-testid="feud-panel">
      <div class="prompt-header">
        <h3 class="prompt-title">${esc(strikerName)} strikes!</h3>
      </div>
      <p class="prompt-body">
        ${
          legal.bogIron
            ? 'Bog Iron Works active! You must remove 1 exposed settler AND discard 1 Village card (unless you play a defensive Knot).'
            : 'Choose to remove 1 exposed settler, discard 1 Village card, or play a defensive Knot.'
        }
      </p>
      <div class="prompt-actions">
        <button type="button" class="btn btn-danger" data-def-remove data-help="strike_remove">Remove 1 exposed settler</button>
        ${discardBtns}
        ${defBtns}
      </div>
    </div>`;

  promptEl.querySelector('[data-def-remove]')?.addEventListener('click', () => {
    callbacks.onSubmitAction({ type: 'STRIKE_RESPONSE', payload: { choice: 'REMOVE_SETTLER' } });
  });
  promptEl.querySelectorAll('[data-def-discard]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onSubmitAction({
        type: 'STRIKE_RESPONSE',
        payload: { choice: 'DISCARD_ACTION', cardId: btn.getAttribute('data-def-discard') },
      });
    });
  });
  promptEl.querySelectorAll('[data-def-knot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onSubmitAction({
        type: 'STRIKE_RESPONSE',
        payload: { choice: 'PLAY_KNOT', cardId: btn.getAttribute('data-def-knot') },
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Summer Card Targeting Prompt
// ---------------------------------------------------------------------------

function renderCardTargetingPrompt(promptEl, view, me, tg, callbacks) {
  const def = getCardDef(tg.cardId);
  const cid = tg.cardId;
  let body = def.summerText || def.text;
  let extraControls = '';
  let canConfirm = true;

  if (cid === 'action.into_the_wild' || cid === 'song.the_world_egg') {
    body = tg.exploreHex
      ? `Selected empty slot (${tg.exploreHex.q}, ${tg.exploreHex.r}). Tap Confirm to discover a new territory.`
      : 'Tap any glowing "+ Explore" hex slot adjacent to 2+ territories.';
    canConfirm = Boolean(tg.exploreHex || (view.validExploreHexes || []).length === 0);
  } else if (cid === 'action.new_settlers') {
    const ids = tg.territoryIds || [];
    body =
      ids.length === 0
        ? 'Tap 1 or 2 highlighted territories where you are present (tap 1 to place 2 there, or 2 to split 1+1).'
        : `Placing settlers in: ${ids.map((id) => `<strong>${esc(tName(view, id))}</strong>`).join(' & ')}.`;
    canConfirm = ids.length > 0;
  } else if (cid === 'action.muster') {
    const dest = tg.territoryId;
    if (!dest) {
      body = 'Tap a highlighted destination territory to move your adjacent settlers into it.';
      canConfirm = false;
    } else {
      const destT = view.territories[dest];
      const feeders = destT.adjacent
        .map((id) => view.territories[id])
        .filter((a) => a && settlersOf(a, me.color) > 0);
      body = `Move in to <strong>${esc(tName(view, dest))}</strong>. Adjust settlers moving from adjacent territories:`;
      extraControls = `<div class="prompt-actions">${feeders
        .map((f) => {
          const max = settlersOf(f, me.color);
          const cur = tg.conquestMoves?.[f.id] ?? max;
          return `<span class="target-stepper">
            <span>${esc(tName(view, f.id))}:</span>
            <button type="button" class="icon-btn compact" data-conq-dec="${esc(f.id)}">−</button>
            <strong>${cur}/${max}</strong>
            <button type="button" class="icon-btn compact" data-conq-inc="${esc(f.id)}">+</button>
          </span>`;
        })
        .join('')}</div>`;
      const totalMoving = feeders.reduce((acc, f) => acc + (tg.conquestMoves?.[f.id] ?? settlersOf(f, me.color)), 0);
      canConfirm = totalMoving > 0;
    }
  } else if (
    cid === 'action.slash_and_burn' ||
    cid === 'homestead.open_fields' ||
    cid === 'song.the_copper_boat' ||
    cid === 'action.ski_runner' ||
    cid === 'song.hiisis_elk'
  ) {
    if (!tg.fromTerritoryId) {
      body = 'Step 1: Tap the source territory to move from.';
      canConfirm = false;
    } else if (!tg.toTerritoryId) {
      body = `From <strong>${esc(tName(view, tg.fromTerritoryId))}</strong>. Step 2: Tap a highlighted destination territory.`;
      canConfirm = false;
    } else {
      const fromT = view.territories[tg.fromTerritoryId];
      const maxRaw = settlersOf(fromT, me.color);
      const maxMove =
        cid === 'action.ski_runner' || cid === 'song.hiisis_elk'
          ? 1
          : cid === 'song.the_copper_boat'
          ? Math.min(3, maxRaw)
          : maxRaw;
      const cur = Math.min(maxMove, Math.max(1, tg.amount || maxMove));
      body = `Move from <strong>${esc(tName(view, tg.fromTerritoryId))}</strong> → <strong>${esc(tName(view, tg.toTerritoryId))}</strong>.`;
      if (maxMove > 1) {
        extraControls = `<div class="prompt-actions">
          <span class="target-stepper">
            <span>Settlers:</span>
            <button type="button" class="icon-btn compact" data-amt-dec>−</button>
            <strong>${cur} / ${maxMove}</strong>
            <button type="button" class="icon-btn compact" data-amt-inc>+</button>
          </span>
        </div>`;
      }
      canConfirm = true;
    }
  } else if (cid === 'action.sage') {
    const disc = (view.actionDiscard || []).filter((c) => c !== 'action.sage');
    if (disc.length === 0) {
      body = 'Village discard pile is empty (playing Salvage will have no effect).';
    } else {
      body = 'Choose a Village card from the discard pile to reclaim:';
      extraControls = `<div class="prompt-actions">${disc
        .map((c) => {
          const active = tg.pickCardId === c;
          return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'}" data-pick-card="${esc(c)}">${esc(getCardDef(c).name)}</button>`;
        })
        .join('')}</div>`;
      canConfirm = Boolean(tg.pickCardId);
    }
  } else if (cid === 'action.forge_hand') {
    const others = me.hand.filter((c) => c !== cid);
    if (others.length === 0) {
      body = 'No other card to discard — you will simply draw 1 Rune Song.';
    } else {
      body = 'Choose 1 card to discard, then draw 1 Rune Song:';
      extraControls = `<div class="prompt-actions">${others
        .map((c) => {
          const active = tg.discardCardId === c;
          return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'}" data-discard-card="${esc(c)}">${esc(getCardDef(c).name)}</button>`;
        })
        .join('')}</div>`;
      canConfirm = Boolean(tg.discardCardId);
    }
  } else if (cid === 'homestead.foggy_lake') {
    const acts = me.hand.filter((c) => getCardDef(c)?.type === CARD_TYPE.ACTION);
    if (acts.length === 0) {
      body = 'You have no Village cards to discard.';
    } else {
      const sel = tg.cardIds || [];
      body = `Select 1+ Village cards to discard (${sel.length} selected):`;
      extraControls = `<div class="prompt-actions">${acts
        .map((c) => {
          const active = sel.includes(c);
          return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'}" data-toggle-card="${esc(c)}">${esc(getCardDef(c).name)}</button>`;
        })
        .join('')}</div>`;
      canConfirm = sel.length > 0;
    }
  } else if (cid === 'action.trackers' || cid === 'homestead.pine_heath') {
    const opps = view.players.filter((p) => p.id !== me.id);
    body =
      cid === 'homestead.pine_heath'
        ? 'Choose an opponent to inspect their Rune Song cards (free action):'
        : 'Choose an opponent to inspect their Village cards (optionally tap source → destination on map to move):';
    extraControls = `<div class="prompt-actions">${opps
      .map((o) => {
        const active = tg.targetPlayerId === o.id;
        return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'}" data-target-player="${esc(o.id)}">${esc(o.name)}</button>`;
      })
      .join('')}</div>`;
    canConfirm = Boolean(tg.targetPlayerId);
  } else if (cid === 'action.wedding_guests') {
    body = tg.territoryId
      ? `Target: <strong>${esc(tName(view, tg.territoryId))}</strong>. Choose Place or Replace:`
      : 'Tap a highlighted territory where you are present.';
    if (tg.territoryId) {
      const t = view.territories[tg.territoryId];
      const canReplace = Object.entries(t.settlers || {}).some(([c, cnt]) => c !== me.color && cnt >= 2);
      extraControls = `<div class="prompt-actions">
        <button type="button" class="btn ${tg.mode === 'PLACE' ? 'btn-primary' : 'btn-ghost'}" data-guests-mode="PLACE">Place +1 settler</button>
        ${canReplace ? `<button type="button" class="btn ${tg.mode !== 'PLACE' ? 'btn-primary' : 'btn-ghost'}" data-guests-mode="REPLACE">Replace opponent settler</button>` : ''}
      </div>`;
    }
    canConfirm = Boolean(tg.territoryId);
  } else if (cid === 'song.louhi_of_the_north') {
    body = `Optional: reverse turn order and/or tap a contested territory to start a feud.${
      tg.territoryId ? ` Feud in: <strong>${esc(tName(view, tg.territoryId))}</strong>.` : ''
    }`;
    extraControls = `<div class="prompt-actions">
      <button type="button" class="btn ${tg.reverseOrder ? 'btn-primary' : 'btn-ghost'}" data-toggle-reverse>${tg.reverseOrder ? '✓ Reverse turn order' : 'Reverse turn order'}</button>
    </div>`;
    canConfirm = true;
  } else {
    // Standard single territory target
    body = tg.territoryId
      ? `Target: <strong>${esc(tName(view, tg.territoryId))}</strong>.`
      : `Tap a highlighted territory on the map for ${esc(def.name)}.`;
    const highlights = computeBoardHighlights(view, { targeting: tg });
    canConfirm = Boolean(tg.territoryId || highlights.validTerritoryIds.length === 0);
  }

  promptEl.innerHTML = `
    <div class="prompt-card" data-testid="targeting-prompt">
      <div class="prompt-header">
        <h3 class="prompt-title">${esc(def.name)}</h3>
        <button type="button" class="btn btn-ghost btn-compact-h" data-cancel-target>Cancel</button>
      </div>
      <p class="prompt-body">${body}</p>
      ${extraControls}
      <div class="prompt-actions">
        <button type="button" class="btn btn-primary" data-confirm-play ${canConfirm ? '' : 'disabled'}>Confirm ${esc(def.name)}</button>
      </div>
    </div>`;

  promptEl.querySelector('[data-cancel-target]')?.addEventListener('click', callbacks.onCancelTargeting);
  promptEl.querySelector('[data-confirm-play]')?.addEventListener('click', callbacks.onConfirmTargeting);

  promptEl.querySelectorAll('[data-conq-dec]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onAdjustConquest(btn.getAttribute('data-conq-dec'), -1));
  });
  promptEl.querySelectorAll('[data-conq-inc]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onAdjustConquest(btn.getAttribute('data-conq-inc'), +1));
  });
  promptEl.querySelector('[data-amt-dec]')?.addEventListener('click', () => callbacks.onAdjustMoveAmount(-1));
  promptEl.querySelector('[data-amt-inc]')?.addEventListener('click', () => callbacks.onAdjustMoveAmount(+1));
  promptEl.querySelectorAll('[data-pick-card]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onUpdateTargeting({ pickCardId: btn.getAttribute('data-pick-card') }));
  });
  promptEl.querySelectorAll('[data-discard-card]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onUpdateTargeting({ discardCardId: btn.getAttribute('data-discard-card') }));
  });
  promptEl.querySelectorAll('[data-toggle-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = btn.getAttribute('data-toggle-card');
      const cur = new Set(tg.cardIds || []);
      if (cur.has(c)) cur.delete(c);
      else cur.add(c);
      callbacks.onUpdateTargeting({ cardIds: [...cur] });
    });
  });
  promptEl.querySelectorAll('[data-target-player]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onUpdateTargeting({ targetPlayerId: btn.getAttribute('data-target-player') }));
  });
  promptEl.querySelectorAll('[data-guests-mode]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onUpdateTargeting({ mode: btn.getAttribute('data-guests-mode') }));
  });
  promptEl.querySelector('[data-toggle-reverse]')?.addEventListener('click', () => {
    callbacks.onUpdateTargeting({ reverseOrder: !tg.reverseOrder });
  });
}
