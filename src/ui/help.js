/**
 * Universal Long-Press Gesture & Contextual Rules Help System (`src/ui/help.js`).
 *
 * Works seamlessly on touch (mobile) and mouse (desktop):
 * - Hold (~450ms) any territory, card, HUD badge, or action button for instant rules help.
 * - Cancels automatically if the pointer moves > 10px (panning/scrolling).
 * - Suppresses the trailing click & native mobile contextmenu so holding never triggers a tap.
 */

import { CARD_TIMING, CARD_TYPE, getCardDef } from '../data/cards.js';

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 10;

const CARD_EXTRA_NOTES = {
  'action.druid': [
    'Cannot be played as your last Action card — you must hold at least 1 other Action card.',
    'You can inspect the Action discard pile while holding Druid, and reclaim any Action card except Druid itself.',
  ],
  'action.geis': [
    'Triggers ONLY after an opponent has fully declared their Action card and targets.',
    'Cancels only Action cards (green) — never Advantage (gold) or Epic Tale (red) cards.',
    'The canceled card is discarded and triggers no "After you play a Season card..." effects.',
  ],
  'action.citadel': [
    'Cannot build a Citadel in the Swamp.',
    'If that territory’s Advantage card has not been played this round, you immediately claim it (even from another player’s hand).',
  ],
  'action.exploration': [
    'The new tile must touch at least 2 existing territories.',
    'Placing your 1 clan on the newly discovered tile never triggers a clash.',
  ],
  'action.festival': [
    'The instigator of the first clash in the Festival territory this Season loses 1 clan before Citadel shelter.',
    'The Festival marker is cleared from the board at the end of the Season.',
  ],
  'action.emissaries': [
    '4-player card. Moves 1 clan to an adjacent territory and NEVER initiates a clash.',
    'Mountains entry penalty still applies if moving into the Mountains.',
  ],
  'action.warlord': [
    'Season half starts a clash where you are present (you are the instigator).',
    'Triskel half triggers during any clash you are in: place 1 exposed clan and choose who makes the next maneuver.',
  ],
  'action.bard': [
    'Season half draws 1 Epic Tale card.',
    'Triskel half triggers after your Attack or Tale of Cúchulain removes at least 1 opposing clan, granting 1 Deed.',
  ],
  'action.new_clans': [
    'Placing clans NEVER starts a clash, even in enemy-occupied territories.',
  ],
  'action.new_alliance': [
    'To replace an opponent’s clan, that opponent must have at least 2 clans in that territory.',
  ],
  'epic.the_dagda': [
    'Cancels an opponent’s Epic Tale (red) or Advantage (gold) card — never Action (green) cards.',
  ],
  'epic.ogmas_eloquence': [
    'Played as your maneuver during a clash: ends the clash immediately without needing anyone else’s agreement.',
  ],
  'epic.the_fianna': [
    'Unlike Withdraw, you do NOT need to be Chieftain of the adjacent destination territory, and it never starts a new clash.',
  ],
  'epic.lugs_spear': [
    'Blocks ALL Triskel cards (maneuver, defensive, and after-attack) for every player for the rest of this clash.',
  ],
  'epic.dagdas_cauldron': [
    'Played when you lose a clan in a clash. Up to 3 clans you lose in this clash return to the territory when the clash ends.',
  ],
  'advantage.mountains': [
    'Ignoring the Mountains toll lets all your moving clans enter safely without removing a clan or discarding an Action card.',
  ],
  'advantage.tir_na_nog': [
    'Triggers when Gates of Tír na nÓg makes you draw an Epic Tale (whenever turn order changes direction, e.g. the Flock of Crows lands on its other side).',
  ],
  'advantage.moor': [
    'Free Triskel action on your own Season turn — does NOT consume your turn or count as playing a Season card.',
  ],
};

/**
 * Returns structured help content `{ title, subtitle, paragraphs, bullets }` for a named UI help topic.
 */
export function getHelpTopic(topic, view) {
  switch (topic) {
    case 'phase': {
      const phaseNotes = {
        SETUP_CAPITAL: 'The Brenn chooses one starting territory (not Swamp) for the Capital and places 1 Sanctuary there.',
        SETUP_CLANS: 'In Flock of Crows order, each player deploys 1 starting clan at a time until everyone has 2 clans on the island.',
        ASSEMBLY_DRAFT: 'Assembly Step 6: Pick cards to Hold and pass the rest in Flock of Crows direction. In 3–4p: Hold 1 → 2 → 3. In 2p: two 3-card drafts (Hold 1 → 2 each).',
        SEASON: 'Players take turns playing a Season card, claiming a Pretender token, or passing. Passing does not eliminate you; the Season ends only when everyone passes consecutively.',
        CLASH: 'Combat! Defenders may shelter 1 clan per Citadel first. Then players with exposed clans take turns performing maneuvers until ≤ 1 player has exposed clans or all agree to Peace.',
        GAME_OVER: 'A Pretender satisfied the most Victory Conditions (or broke a tie as Brenn) at Assembly Step 2.',
      };
      return {
        title: `Round ${view?.round || 1} — Current Phase`,
        subtitle: view?.phase || 'Game Phase',
        paragraphs: [phaseNotes[view?.phase] || 'Each round consists of an Assembly Phase followed by a Season Phase.'],
        bullets: [
          'Assembly runs in 6 steps: Assign Brenn → Check Victory → Take Advantages → Flip Flock of Crows → Deal Actions → Draft.',
          'Victory is checked ONLY at Step 2 of Assembly, and ONLY for players holding a Pretender token.',
        ],
      };
    }

    case 'flock':
      return {
        title: 'Flock of Crows (Turn Order)',
        subtitle: view?.direction === -1 ? '↺ Night (Counterclockwise)' : '↻ Day (Clockwise)',
        paragraphs: [
          'Flipped randomly at Assembly Step 4 to set the direction of card drafting, Season turns, and Clash turn order for the round.',
        ],
        bullets: [
          '↻ CW (Day): Turn order moves forward through the player strip.',
          '↺ CCW (Night): Turn order reverses.',
          'Whenever the direction changes from the last round (or The Morrigan reverses it), every player present in Gates of Tír na nÓg removes 1 clan there and draws 1 Epic Tale.',
        ],
      };

    case 'brenn':
      return {
        title: 'The Brenn (♛)',
        subtitle: 'Capital Chieftain & Tiebreaker',
        paragraphs: [
          'At Assembly Step 1, whoever is strictly Chieftain of the Capital becomes the Brenn. If the Capital is tied or empty, the Brenn does not change.',
        ],
        bullets: [
          'Opens the Season Phase (must play a Season card on turn 1 if able).',
          'Wins ties during Victory Check if tied for the most satisfied conditions among Pretenders!',
        ],
      };

    case 'speed':
      return {
        title: 'AI Bot Speed',
        subtitle: 'Tap to cycle: 1x → 2x → Max',
        paragraphs: ['Controls how quickly AI opponents take their turns.'],
        bullets: [
          '1x (~600ms): Relaxed pace so you can follow each bot move.',
          '2x (~220ms): Brisk pace for experienced players.',
          'Max (Instant): Near-instant AI turns.',
        ],
      };

    case 'table':
      return {
        title: 'Table Supplies & Discards',
        subtitle: 'Public Components & Face-Up Discard',
        paragraphs: [
          'Tap to inspect remaining Citadels (10 max), Sanctuaries (10 max), Deeds (8 max), unexplored tiles, unclaimed Advantage cards, and the face-up Epic Tale discard pile.',
        ],
        bullets: ['If the Epic Tale deck runs out, the face-up Epic Tale discard pile is reshuffled.'],
      };

    case 'log':
      return {
        title: 'Chronicle (Game Log)',
        subtitle: 'Chronological Action History',
        paragraphs: ['Shows every public move, clash maneuver, Triskel reaction, and private card reveal (from Scouts & Spies or Moor).'],
      };

    case 'rules':
      return {
        title: 'Rules & Victory Reference',
        subtitle: 'Tap for Full Guide',
        paragraphs: ['Opens the quick reference covering all 3 Victory Conditions, Deeds, 6-step Assembly, Clashes, and special terrain rules.'],
        bullets: ['Tip: Long-press (hold) any territory, card, badge, or clash button anywhere in the game for instant help!'],
      };

    case 'menu':
      return {
        title: 'Game Menu',
        subtitle: 'New Game & Save/Resume',
        paragraphs: ['Start a new 2, 3, or 4-player game, choose a deterministic seed, or return to your current match. Progress is saved automatically in your browser.'],
      };

    case 'pretender':
      return {
        title: 'Claim Pretender Token (⚜)',
        subtitle: 'Costs Your Entire Turn',
        paragraphs: [
          'Available on your Season turn whenever you currently meet at least 1 Victory Condition (Land, Leadership, or Religion, adjusted by your Deeds).',
        ],
        bullets: [
          'You CANNOT win at Assembly unless you hold a Pretender token.',
          'Once claimed, you keep your Pretender token until the next Assembly even if you temporarily lose your victory condition later in the Season.',
          'Claiming a Pretender token resets consecutive passes.',
        ],
      };

    case 'pass':
      return {
        title: 'Pass Turn',
        subtitle: 'Stay Flexible — Not Eliminated!',
        paragraphs: [
          'Passing lets you save your cards and react later. You are NOT out of the round if anyone else plays a card or claims a Pretender afterward.',
        ],
        bullets: [
          'The Season ends only when ALL players pass consecutively.',
          'At Season end, all unplayed Action cards are discarded (Epic Tales are kept).',
          'The Brenn cannot pass on the opening turn of the Season.',
        ],
      };

    case 'reserve':
      return {
        title: 'Clan Reserve',
        subtitle: '12 Clans Total per Chieftain',
        paragraphs: [
          'Each player has 12 clans total. Placing cards take clans from your reserve; removed clans return here.',
        ],
        bullets: [
          'Zero-Clans Recovery: If you ever start your Season turn with 0 clans on the board, you discard 1 Deed (if you have one), place 2 clans anywhere (no clash), and then take your turn.',
        ],
      };

    case 'deeds':
      return {
        title: 'Deed Tokens (★)',
        subtitle: 'Wild +1 Toward One Condition',
        paragraphs: [
          'Each Deed is a wild that adds 1 toward a single victory condition. A Deed can only be counted once, so it never helps two conditions at the same time.',
        ],
        bullets: [
          '0 Deeds → need 6 Land, 6 Leadership, or 6 Religion.',
          '1 Deed → 5 Land + 1 Deed meets Land, but 5 Land and 5 Religion still meet only one condition.',
          '2 Deeds → split them (5 Land + 5 Religion) or stack them (4 Land) as needed.',
          'Earned via Bard (Triskel), Streng’s Resolve, or Master Craftsman (Triskel).',
        ],
      };

    case 'clash_shelter':
      return {
        title: 'Citadel Shelter',
        subtitle: 'Pre-Clash Protection',
        paragraphs: [
          'Before maneuvers begin, defenders (everyone except the instigator) may shelter 1 clan per unoccupied Citadel in the territory.',
        ],
        bullets: [
          'Sheltered clans cannot be targeted by Attack and do not count as exposed.',
          'The clash ends IMMEDIATELY as soon as ≤ 1 player has exposed clans remaining (even if others have sheltered clans!).',
          'Sheltered clans emerge safely once the clash ends.',
        ],
      };

    case 'clash_attack':
      return {
        title: 'Attack Maneuver (⚔)',
        subtitle: 'Clash Maneuver',
        paragraphs: [
          'Choose an opponent with exposed clans in the clashing territory. That player must choose to either remove 1 exposed clan OR discard 1 Action card from hand.',
        ],
        bullets: [
          'If they have no Action cards, they must remove 1 exposed clan.',
          'Attacking resets any active Peace proposals.',
          'Defensive Triskels (Hills, Dagda’s Club, Diarmuid & Gráinne, Dagda’s Cauldron) can answer an Attack.',
        ],
      };

    case 'clash_iron_mine':
      return {
        title: 'Attack + Iron Mine Advantage',
        subtitle: 'Triskel Attack Boost',
        paragraphs: [
          'Plays your Iron Mine Advantage card alongside your Attack: the target must BOTH remove 1 exposed clan AND discard 1 Action card (if able).',
        ],
      };

    case 'clash_withdraw':
      return {
        title: 'Withdraw Maneuver (↩)',
        subtitle: 'Tactical Retreat',
        paragraphs: [
          'Move your exposed clans out of the clash into an adjacent territory where you are strictly the Chieftain (more clans than any other single player).',
        ],
        bullets: [
          'Cannot Withdraw into a tied or enemy-controlled territory.',
          'Never starts a new clash (though Mountains toll still applies if withdrawing into Mountains).',
        ],
      };

    case 'clash_peace':
      return {
        title: 'Propose Peace (🕊)',
        subtitle: 'Mutual Ceasefire',
        paragraphs: [
          'Offers to end the clash peacefully. The clash ends only if EVERY player currently holding exposed clans agrees to Peace.',
        ],
        bullets: ['If anyone performs an Attack or offensive maneuver before everyone agrees, Peace proposals reset.'],
      };

    case 'attack_remove':
      return {
        title: 'Remove 1 Exposed Clan',
        subtitle: 'Attack Response',
        paragraphs: ['Returns 1 of your exposed clans in the clashing territory to your reserve. If only 1 player still has exposed clans afterward, the clash ends immediately.'],
      };

    case 'attack_discard':
      return {
        title: 'Discard 1 Action Card',
        subtitle: 'Attack Response',
        paragraphs: ['Discards 1 Action card from your hand (with no effect) to absorb the Attack and keep your exposed clan on the board.'],
      };

    case 'zoom':
      return {
        title: 'Map Pan & Zoom',
        subtitle: 'Touch & Mouse Controls',
        paragraphs: ['Drag anywhere on the map to pan, pinch with two fingers (or scroll mouse wheel) to zoom, or tap Fit to center the entire island.'],
        bullets: ['Long-press any territory hex to inspect its terrain effect, buildings, and Advantage card — even during targeting!'],
      };

    default:
      return {
        title: 'Inis Help',
        subtitle: 'Quick Tip',
        paragraphs: ['Long-press any territory, card, badge, or clash button for instant rules help.'],
      };
  }
}

/**
 * Returns rich structured help details for any of the 63 cards.
 */
export function getCardHelpTopic(cardId) {
  const def = getCardDef(cardId);
  if (!def) return null;

  const typeLabel =
    def.type === CARD_TYPE.ACTION
      ? 'Action Card (Green — drafted each round, discarded at Season end)'
      : def.type === CARD_TYPE.ADVANTAGE
      ? 'Territory Advantage Card (Gold — held by territory Chieftain)'
      : 'Epic Tale Card (Red — kept across rounds until played)';

  const timingExplain =
    def.timing === CARD_TIMING.SEASON
      ? '☀ Season: Played as your main action on your Season turn.'
      : def.timing === CARD_TIMING.TRISKEL
      ? '☸ Triskel: Reactive card — prompts automatically when its trigger occurs.'
      : '☀/☸ Dual Timing: Play on your turn for its Season effect, OR react with its Triskel effect when triggered.';

  const paragraphs = [];
  if (def.seasonText && def.triskelText) {
    paragraphs.push(`Season: ${def.seasonText}`);
    paragraphs.push(`Triskel: ${def.triskelText}`);
  } else {
    paragraphs.push(def.text);
  }

  const bullets = [timingExplain];
  if (def.canStartClash) {
    bullets.push('⚔ Moving clans into opposing clans with this card initiates a Clash.');
  }
  if (def.fourPlayerOnly) {
    bullets.push('4-Player Deck: Included in 4-player games (17 Action cards).');
  }
  if (CARD_EXTRA_NOTES[cardId]) {
    bullets.push(...CARD_EXTRA_NOTES[cardId]);
  }

  return {
    title: def.name,
    subtitle: typeLabel,
    cardType: def.type,
    paragraphs,
    bullets,
  };
}

/**
 * Installs a single delegated long-press recognizer on `document` for all non-SVG UI controls.
 * (SVG hex tiles handle long-press inside `BoardController` so pan/pinch gestures stay coordinated.)
 */
export function installGlobalLongPress({ onHelpTopic, onHelpCard, onInspectPlayer }) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let activeEl = null;
  let suppressNextClick = false;
  let suppressResetTimer = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    activeEl = null;
  };

  const clearSuppressSoon = () => {
    if (!suppressNextClick) return;
    if (suppressResetTimer !== null) clearTimeout(suppressResetTimer);
    suppressResetTimer = setTimeout(() => {
      suppressNextClick = false;
      suppressResetTimer = null;
    }, 120);
  };

  const findTarget = (el) => {
    if (!el || !el.closest) return null;
    // Ignore elements inside the help popover itself or inside the SVG board (handled by BoardController)
    if (el.closest('#help-host') || el.closest('#board-viewport')) return null;
    return el.closest('[data-help-card], [data-card-id], [data-draft-card], [data-help], [data-inspect-player]');
  };

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target?.closest?.('#help-host')) {
        suppressNextClick = false;
        return;
      }
      const target = findTarget(e.target);
      if (!target) return;

      clearTimer();
      activeEl = target;
      startX = e.clientX;
      startY = e.clientY;

      timer = setTimeout(() => {
        const el = activeEl;
        clearTimer();
        if (!el) return;

        suppressNextClick = true;
        try {
          navigator.vibrate?.(12);
        } catch {
          // ignore
        }

        const helpCard =
          el.getAttribute('data-help-card') ||
          el.getAttribute('data-card-id') ||
          el.getAttribute('data-draft-card');
        if (helpCard) {
          onHelpCard(helpCard);
          return;
        }

        const helpTopic = el.getAttribute('data-help');
        if (helpTopic) {
          onHelpTopic(helpTopic);
          return;
        }

        const playerId = el.getAttribute('data-inspect-player');
        if (playerId) {
          onInspectPlayer(playerId);
        }
      }, LONG_PRESS_MS);
    },
    { passive: true }
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      if (timer === null) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_TOLERANCE_PX) {
        clearTimer();
      }
    },
    { passive: true }
  );

  document.addEventListener(
    'pointerup',
    () => {
      clearTimer();
      clearSuppressSoon();
    },
    { passive: true }
  );
  document.addEventListener(
    'pointercancel',
    () => {
      clearTimer();
      clearSuppressSoon();
    },
    { passive: true }
  );

  // Suppress ONLY the single trailing click synthesized on the held element (never clicks inside #help-host!)
  document.addEventListener(
    'click',
    (e) => {
      if (!suppressNextClick) return;
      if (e.target?.closest?.('#help-host')) {
        suppressNextClick = false;
        return;
      }
      suppressNextClick = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );

  // Prevent mobile browser native context menu on long-pressable game elements
  document.addEventListener('contextmenu', (e) => {
    if (findTarget(e.target) || e.target?.closest?.('#board-viewport')) {
      e.preventDefault();
    }
  });
}
