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
  'action.sage': [
    'Cannot be played as your last Village card — you must hold at least 1 other Village card.',
    'You can inspect the Village discard pile while holding Salvage, and reclaim any Village card except Salvage itself.',
  ],
  'action.binding_spell': [
    'Triggers ONLY after an opponent has fully declared their Village card and targets.',
    'Cancels only Village cards (green) — never Homestead (gold) or Rune Song (red) cards.',
    'The canceled card is discarded and triggers no "After you play a Summer card..." effects.',
  ],
  'action.build_hillfort': [
    'Cannot build a Hillfort in the Mire.',
    'If that territory’s Homestead card has not been played this round, you immediately claim it (even from another player’s hand).',
  ],
  'action.into_the_wild': [
    'The new tile must touch at least 2 existing territories.',
    'Placing your 1 settler on the newly discovered tile never triggers a feud.',
  ],
  'action.juhannus': [
    'The aggressor of the first feud in the Grove truce territory this Summer loses 1 settler before Hillfort shelter.',
    'The Grove truce marker is cleared from the board at the end of the Summer.',
  ],
  'action.ski_runner': [
    '4-player card. Moves 1 settler to an adjacent territory and NEVER initiates a feud.',
    'Fells entry penalty still applies if moving into the Fells.',
  ],
  'action.sword_bearer': [
    'Summer half starts a feud where you are present (you are the aggressor).',
    'Knot half triggers during any feud you are in: place 1 exposed settler and choose who makes the next maneuver.',
  ],
  'action.kantele_player': [
    'Summer half draws 1 Rune Song card.',
    'Knot half triggers after your Strike or Lemminkäinen’s Duel removes at least 1 opposing settler, granting 1 Verse.',
  ],
  'action.new_settlers': [
    'Placing settlers NEVER starts a feud, even in enemy-occupied territories.',
  ],
  'action.wedding_guests': [
    'To replace an opponent’s settler, that opponent must have at least 2 settlers in that territory.',
  ],
  'song.ukko_the_thunderer': [
    'Cancels an opponent’s Rune Song (red) or Homestead (gold) card — never Village (green) cards.',
  ],
  'song.vainamoinens_word': [
    'Played as your maneuver during a feud: ends the feud immediately without needing anyone else’s agreement.',
  ],
  'song.lemminkainens_skis': [
    'Unlike Retreat, you do NOT need to be Leader of the adjacent destination territory, and it never starts a new feud.',
  ],
  'song.sung_into_the_swamp': [
    'Blocks ALL Knot cards (maneuver, defensive, and after-strike) for every player for the rest of this feud.',
  ],
  'song.lemminkainens_mother': [
    'Played when you lose a settler in a feud. Up to 3 settlers you lose in this feud return to the territory when the feud ends.',
  ],
  'homestead.fells': [
    'Ignoring the Fells toll lets all your moving settlers enter safely without removing a settler or discarding a Village card.',
  ],
  'homestead.river_of_tuonela': [
    'Triggers when River of Tuonela makes you draw a Rune Song (whenever turn order changes direction, e.g. the cranes turn back).',
  ],
  'homestead.pine_heath': [
    'Free Knot action on your own Summer turn — does NOT consume your turn or count as playing a Summer card.',
  ],
};

/**
 * Returns structured help content `{ title, subtitle, paragraphs, bullets }` for a named UI help topic.
 */
export function getHelpTopic(topic, view) {
  switch (topic) {
    case 'phase': {
      const phaseNotes = {
        SETUP_HEARTH: 'The Elder chooses one starting territory (not Mire) for the First Hearth and places 1 Sacred Grove there.',
        SETUP_SETTLERS: 'In turn order (set by the Cranes), each player deploys 1 starting settler at a time until everyone has 2 settlers on the map.',
        WINTER_DRAFT: 'Winter Step 6: Pick cards to Hold and pass the rest the way the Cranes fly. In 3–4p: Hold 1 → 2 → 3. In 2p: two 3-card drafts (Hold 1 → 2 each).',
        SUMMER: 'Players take turns playing a Summer card, claiming a Foxfire Seeker token, or passing. Passing does not eliminate you; the Summer ends only when everyone passes consecutively.',
        FEUD: 'Combat! Defenders may shelter 1 settler per Hillfort first. Then players with exposed settlers take turns performing maneuvers until ≤ 1 player has exposed settlers or all agree to Peace.',
        GAME_OVER: 'A Foxfire Seeker satisfied the most Victory Conditions (or broke a tie as Elder) at Winter Step 2.',
      };
      return {
        title: `Round ${view?.round || 1} — Current Phase`,
        subtitle: view?.phase || 'Game Phase',
        paragraphs: [phaseNotes[view?.phase] || 'Each round consists of a Winter Phase followed by a Summer Phase.'],
        bullets: [
          'Winter runs in 6 steps: Assign Elder → Check Victory → Take Homesteads → Turn the Cranes → Deal Village Cards → Draft.',
          'Victory is checked ONLY at Step 2 of Winter, and ONLY for players holding a Foxfire Seeker token.',
        ],
      };
    }

    case 'cranes':
      return {
        title: 'Cranes (Turn Order)',
        subtitle: view?.direction === -1 ? '↺ South (Counterclockwise)' : '↻ North (Clockwise)',
        paragraphs: [
          'Set at random in Winter Step 4 to set the direction of card drafting, Summer turns, and Feud turn order for the round.',
        ],
        bullets: [
          '↻ CW (North): Turn order moves forward through the player strip.',
          '↺ CCW (South): Turn order reverses.',
          'Whenever the direction changes from the last round (or Louhi of the North reverses it), every player present in River of Tuonela removes 1 settler there and draws 1 Rune Song.',
        ],
      };

    case 'elder':
      return {
        title: 'The Elder (♛)',
        subtitle: 'First Hearth Leader & Tiebreaker',
        paragraphs: [
          'At Winter Step 1, whoever is strictly Leader of the First Hearth becomes the Elder. If the First Hearth is tied or empty, the Elder does not change.',
        ],
        bullets: [
          'Opens the Summer Phase (must play a Summer card on turn 1 if able).',
          'Wins ties during Victory Check if tied for the most satisfied conditions among Foxfire Seekers!',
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
          'Tap to inspect remaining Hillforts (10 max), Sacred Groves (10 max), Verses (8 max), unexplored tiles, unclaimed Homestead cards, and the face-up Rune Song discard pile.',
        ],
        bullets: ['If the Rune Song deck runs out, the face-up Rune Song discard pile is reshuffled.'],
      };

    case 'log':
      return {
        title: 'Chronicle (Game Log)',
        subtitle: 'Chronological Action History',
        paragraphs: ['Shows every public move, feud maneuver, Knot reaction, and private card reveal (from Spy and move or Pine Heath).'],
      };

    case 'rules':
      return {
        title: 'Rules & Victory Reference',
        subtitle: 'Tap for Full Guide',
        paragraphs: ['Opens the quick reference covering all 3 Victory Conditions, Verses, 6-step Winter, Feuds, and special terrain rules.'],
        bullets: ['Tip: Long-press (hold) any territory, card, badge, or feud button anywhere in the game for instant help!'],
      };

    case 'menu':
      return {
        title: 'Game Menu',
        subtitle: 'New Game & Save/Resume',
        paragraphs: ['Start a new 2, 3, or 4-player game, choose a deterministic seed, or return to your current match. Progress is saved automatically in your browser.'],
      };

    case 'seeker':
      return {
        title: 'Claim Foxfire Seeker Token (⚜)',
        subtitle: 'Costs Your Entire Turn',
        paragraphs: [
          'Available on your Summer turn whenever you currently meet at least 1 Victory Condition (Reach, Rule, or Reverence, adjusted by your Verses).',
        ],
        bullets: [
          'You CANNOT win at Winter unless you hold a Foxfire Seeker token.',
          'Once claimed, you keep your Foxfire Seeker token until the next Winter even if you temporarily lose your victory condition later in the Summer.',
          'Claiming a Foxfire Seeker token resets consecutive passes.',
        ],
      };

    case 'pass':
      return {
        title: 'Pass Turn',
        subtitle: 'Stay Flexible — Not Eliminated!',
        paragraphs: [
          'Passing lets you save your cards and react later. You are NOT out of the round if anyone else plays a card or claims a Foxfire Seeker afterward.',
        ],
        bullets: [
          'The Summer ends only when ALL players pass consecutively.',
          'At Summer end, all unplayed Village cards are discarded (Rune Songs are kept).',
          'The Elder cannot pass on the opening turn of the Summer.',
        ],
      };

    case 'reserve':
      return {
        title: 'Settler Reserve',
        subtitle: '12 Settlers Total per Leader',
        paragraphs: [
          'Each player has 12 settlers total. Placing cards take settlers from your reserve; removed settlers return here.',
        ],
        bullets: [
          'Zero-Settlers Recovery: If you ever start your Summer turn with 0 settlers on the board, you discard 1 Verse (if you have one), place 2 settlers anywhere (no feud), and then take your turn.',
        ],
      };

    case 'verses':
      return {
        title: 'Verse Tokens (★)',
        subtitle: 'Wild +1 Toward One Condition',
        paragraphs: [
          'Each Verse is a wild that adds 1 toward a single victory condition. A Verse can only be counted once, so it never helps two conditions at the same time.',
        ],
        bullets: [
          '0 Verses → need 6 Reach, 6 Rule, or 6 Reverence.',
          '1 Verse → 5 Reach + 1 Verse meets Reach, but 5 Reach and 5 Reverence still meet only one condition.',
          '2 Verses → split them (5 Reach + 5 Reverence) or stack them (4 Reach) as needed.',
          'Earned via Song & Verse (Knot), Lemminkäinen’s Boast, or Trade for Song (Knot).',
        ],
      };

    case 'feud_shelter':
      return {
        title: 'Hillfort Shelter',
        subtitle: 'Pre-Feud Protection',
        paragraphs: [
          'Before maneuvers begin, defenders (everyone except the aggressor) may shelter 1 settler per unoccupied Hillfort in the territory.',
        ],
        bullets: [
          'Sheltered settlers cannot be targeted by Strike and do not count as exposed.',
          'The feud ends IMMEDIATELY as soon as ≤ 1 player has exposed settlers remaining (even if others have sheltered settlers!).',
          'Sheltered settlers emerge safely once the feud ends.',
        ],
      };

    case 'feud_strike':
      return {
        title: 'Strike Maneuver (⚔)',
        subtitle: 'Feud Maneuver',
        paragraphs: [
          'Choose an opponent with exposed settlers in the feuding territory. That player must choose to either remove 1 exposed settler OR discard 1 Village card from hand.',
        ],
        bullets: [
          'If they have no Village cards, they must remove 1 exposed settler.',
          'Striking resets any active Peace proposals.',
          'Defensive Knots (Birch Hill, Ilmarinen’s Armour, Lemminkäinen’s Escape, Lemminkäinen’s Mother) can answer a Strike.',
        ],
      };

    case 'feud_bog_iron':
      return {
        title: 'Strike + Bog Iron Works Homestead',
        subtitle: 'Knot Strike Boost',
        paragraphs: [
          'Plays your Bog Iron Works Homestead card alongside your Strike: the target must BOTH remove 1 exposed settler AND discard 1 Village card (if able).',
        ],
      };

    case 'feud_retreat':
      return {
        title: 'Retreat Maneuver (↩)',
        subtitle: 'Tactical Retreat',
        paragraphs: [
          'Move your exposed settlers out of the feud into an adjacent territory where you are strictly the Leader (more settlers than any other single player).',
        ],
        bullets: [
          'Cannot Retreat into a tied or enemy-controlled territory.',
          'Never starts a new feud (though Fells toll still applies if retreating into Fells).',
        ],
      };

    case 'feud_peace':
      return {
        title: 'Propose Peace (🕊)',
        subtitle: 'Mutual Ceasefire',
        paragraphs: [
          'Offers to end the feud peacefully. The feud ends only if EVERY player currently holding exposed settlers agrees to Peace.',
        ],
        bullets: ['If anyone performs a Strike or offensive maneuver before everyone agrees, Peace proposals reset.'],
      };

    case 'strike_remove':
      return {
        title: 'Remove 1 Exposed Settler',
        subtitle: 'Strike Response',
        paragraphs: ['Returns 1 of your exposed settlers in the feuding territory to your reserve. If only 1 player still has exposed settlers afterward, the feud ends immediately.'],
      };

    case 'strike_discard':
      return {
        title: 'Discard 1 Village Card',
        subtitle: 'Strike Response',
        paragraphs: ['Discards 1 Village card from your hand (with no effect) to absorb the Strike and keep your exposed settler on the board.'],
      };

    case 'zoom':
      return {
        title: 'Map Pan & Zoom',
        subtitle: 'Touch & Mouse Controls',
        paragraphs: ['Drag anywhere on the map to pan, pinch with two fingers (or scroll mouse wheel) to zoom, or tap Fit to center the entire map.'],
        bullets: ['Long-press any territory hex to inspect its terrain effect, buildings, and Homestead card — even during targeting!'],
      };

    default:
      return {
        title: 'Finnish Help',
        subtitle: 'Quick Tip',
        paragraphs: ['Long-press any territory, card, badge, or feud button for instant rules help.'],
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
      ? 'Village Card (Green — drafted each round, discarded at Summer end)'
      : def.type === CARD_TYPE.HOMESTEAD
      ? 'Territory Homestead Card (Gold — held by territory Leader)'
      : 'Rune Song Card (Red — kept across rounds until played)';

  const timingExplain =
    def.timing === CARD_TIMING.SUMMER
      ? '☀ Summer: Played as your main action on your Summer turn.'
      : def.timing === CARD_TIMING.KNOT
      ? '⌘ Knot: Reactive card — prompts automatically when its trigger occurs.'
      : '☀/⌘ Dual Timing: Play on your turn for its Summer effect, OR react with its Knot effect when triggered.';

  const paragraphs = [];
  if (def.summerText && def.knotText) {
    paragraphs.push(`Summer: ${def.summerText}`);
    paragraphs.push(`Knot: ${def.knotText}`);
  } else {
    paragraphs.push(def.text);
  }

  const bullets = [timingExplain];
  if (def.canStartFeud) {
    bullets.push('⚔ Moving settlers into opposing settlers with this card initiates a Feud.');
  }
  if (def.fourPlayerOnly) {
    bullets.push('4-Player Deck: Included in 4-player games (17 Village cards).');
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
