/**
 * The 10 quests, the 11 NPCs, and the dialogue graph that connects them.
 *
 * Objectives are the `Objective` union, whose last member is
 * `{ o: 'stat', key, n }` over any `StatCounterId`. That one member is why a new
 * quest needs no new tracking code: every counter the simulation already keeps
 * is a ready-made objective.
 *
 * The dialogue graph is flat `Record<string, DialogueNode>` keyed by node id.
 * Every `goto` and every `next` either names a node in this table or is `null`
 * (which closes the conversation) — `content.test.ts` walks the whole graph and
 * fails on a dangling reference, so a typo in a node id is a test failure
 * rather than a player stuck in a conversation with no exit.
 */

import type { NpcId, QuestId } from './ids/content';
import type { DialogueNode, NpcDef, QuestDef } from './schema/content';
import { t } from '../core/types';
import { BALANCE } from './balance';

// ---------------------------------------------------------------------------
// Quests
// ---------------------------------------------------------------------------

export const QUESTS: Record<QuestId, QuestDef> = {
  golden_egg_hunt: {
    id: 'golden_egg_hunt',
    name: t('quest.golden_egg_hunt.name'),
    desc: t('quest.golden_egg_hunt.desc'),
    npc: 'old_man',
    objectives: [
      { o: 'stat', key: 'nodesHarvested', n: 100 },
      { o: 'collect', item: 'golden_egg', n: 1, consume: true },
    ],
    rewards: [
      { r: 'coins', n: 1200 },
      { r: 'xp', n: 400 },
      { r: 'item', item: 'backpack_cloth', n: 1 },
    ],
    dialogueStart: 'old_man_greet',
    dialogueActive: 'old_man_active',
    dialogueDone: 'old_man_done',
  },

  druids_fiber: {
    id: 'druids_fiber',
    name: t('quest.druids_fiber.name'),
    desc: t('quest.druids_fiber.desc'),
    npc: 'druid',
    objectives: [
      { o: 'collect', item: 'fiber', n: 50, consume: true },
      { o: 'craft', recipe: 'craft_thread', n: 5 },
    ],
    rewards: [
      { r: 'item', item: 'sword_druid', n: 1 },
      { r: 'xp', n: 350 },
      { r: 'unlockRecipe', recipe: 'craft_druid_scroll' },
    ],
    dialogueStart: 'druid_greet',
    dialogueActive: 'druid_active',
    dialogueDone: 'druid_done',
  },

  fairy_flowers: {
    id: 'fairy_flowers',
    name: t('quest.fairy_flowers.name'),
    desc: t('quest.fairy_flowers.desc'),
    npc: 'fairy',
    objectives: [
      { o: 'collect', item: 'flowers', n: 30, consume: true },
      { o: 'talk', npc: 'druid' },
    ],
    rewards: [
      { r: 'item', item: 'vampyr_wings', n: 1 },
      { r: 'xp', n: 300 },
      { r: 'coins', n: 500 },
    ],
    dialogueStart: 'fairy_greet',
    dialogueActive: 'fairy_active',
    dialogueDone: 'fairy_done',
  },

  sands_of_time: {
    id: 'sands_of_time',
    name: t('quest.sands_of_time.name'),
    desc: t('quest.sands_of_time.desc'),
    npc: 'archaeologist',
    objectives: [
      { o: 'stat', key: 'digsPerformed', n: 40 },
      { o: 'collect', item: 'sphinx', n: 1, consume: true },
    ],
    rewards: [
      { r: 'item', item: 'shovel_steel', n: 1 },
      { r: 'xp', n: 450 },
      { r: 'coins', n: 900 },
    ],
    prereq: [{ c: 'landsOwned', min: 4 }],
    dialogueStart: 'archaeologist_greet',
    dialogueActive: 'archaeologist_active',
    dialogueDone: 'archaeologist_done',
  },

  nomads_water: {
    id: 'nomads_water',
    name: t('quest.nomads_water.name'),
    desc: t('quest.nomads_water.desc'),
    npc: 'desert_nomad',
    objectives: [
      { o: 'collect', item: 'cactus_fruit', n: 15, consume: true },
      { o: 'kill', enemy: 'sand_snake', n: 10 },
    ],
    rewards: [
      { r: 'item', item: 'boots_leather', n: 1 },
      { r: 'xp', n: 320 },
      { r: 'coins', n: 600 },
    ],
    dialogueStart: 'desert_nomad_greet',
    dialogueActive: 'desert_nomad_active',
    dialogueDone: 'desert_nomad_done',
  },

  frozen_heart: {
    id: 'frozen_heart',
    name: t('quest.frozen_heart.name'),
    desc: t('quest.frozen_heart.desc'),
    npc: 'ice_maiden',
    objectives: [
      { o: 'clear', dungeon: 'crystal_cave' },
      { o: 'collect', item: 'crystal', n: 20, consume: true },
    ],
    rewards: [
      { r: 'item', item: 'amulet_gold', n: 1 },
      { r: 'maxHealth', n: 10 },
      { r: 'xp', n: 700 },
    ],
    prereq: [{ c: 'landsOwned', min: 8 }],
    dialogueStart: 'ice_maiden_greet',
    dialogueActive: 'ice_maiden_active',
    dialogueDone: 'ice_maiden_done',
  },

  snowmans_nose: {
    id: 'snowmans_nose',
    name: t('quest.snowmans_nose.name'),
    desc: t('quest.snowmans_nose.desc'),
    npc: 'snowman',
    objectives: [
      { o: 'collect', item: 'beet', n: 5, consume: true },
      { o: 'build', structure: 'brazier', n: 1 },
    ],
    rewards: [
      { r: 'item', item: 'gloves_steel', n: 1 },
      { r: 'xp', n: 380 },
      { r: 'coins', n: 550 },
    ],
    dialogueStart: 'snowman_greet',
    dialogueActive: 'snowman_active',
    dialogueDone: 'snowman_done',
  },

  restless_dead: {
    id: 'restless_dead',
    name: t('quest.restless_dead.name'),
    desc: t('quest.restless_dead.desc'),
    npc: 'gravedigger',
    objectives: [
      { o: 'kill', enemy: 'skeleton', n: 20 },
      { o: 'solve', puzzle: 'skull_braziers' },
    ],
    rewards: [
      { r: 'item', item: 'bow_skull', n: 1 },
      { r: 'xp', n: 600 },
      { r: 'coins', n: 800 },
    ],
    dialogueStart: 'gravedigger_greet',
    dialogueActive: 'gravedigger_active',
    dialogueDone: 'gravedigger_done',
  },

  eternal_flame: {
    id: 'eternal_flame',
    name: t('quest.eternal_flame.name'),
    desc: t('quest.eternal_flame.desc'),
    npc: 'fire_priest',
    objectives: [
      { o: 'collect', item: 'cinderbloom', n: 10, consume: true },
      { o: 'solve', puzzle: 'fire_chests' },
    ],
    rewards: [
      { r: 'item', item: 'sword_demon', n: 1 },
      { r: 'skillPoint', n: 1 },
      { r: 'xp', n: 900 },
    ],
    prereq: [{ c: 'dungeonCleared', dungeon: 'skull_maze' }],
    dialogueStart: 'fire_priest_greet',
    dialogueActive: 'fire_priest_active',
    dialogueDone: 'fire_priest_done',
  },

  curators_request: {
    id: 'curators_request',
    name: t('quest.curators_request.name'),
    desc: t('quest.curators_request.desc'),
    npc: 'museum_curator',
    objectives: [
      { o: 'build', structure: 'museum', n: 1 },
      { o: 'stat', key: 'itemsDonated', n: 20 },
    ],
    rewards: [
      { r: 'item', item: 'museum_seal', n: 1 },
      { r: 'coins', n: 1500 },
      { r: 'xp', n: 800 },
    ],
    dialogueStart: 'museum_curator_greet',
    dialogueActive: 'museum_curator_active',
    dialogueDone: 'museum_curator_done',
  },
};

// ---------------------------------------------------------------------------
// NPCs
// ---------------------------------------------------------------------------

export const NPCS: Record<NpcId, NpcDef> = {
  old_man: {
    id: 'old_man',
    name: t('npc.old_man.name'),
    desc: t('npc.old_man.desc'),
    sprite: 'npc_old_man',
    biome: 'grass',
    quests: ['golden_egg_hunt'],
  },
  druid: {
    id: 'druid',
    name: t('npc.druid.name'),
    desc: t('npc.druid.desc'),
    sprite: 'npc_druid',
    biome: 'grass',
    quests: ['druids_fiber'],
  },
  fairy: {
    id: 'fairy',
    name: t('npc.fairy.name'),
    desc: t('npc.fairy.desc'),
    sprite: 'npc_fairy',
    biome: 'grass',
    quests: ['fairy_flowers'],
  },
  archaeologist: {
    id: 'archaeologist',
    name: t('npc.archaeologist.name'),
    desc: t('npc.archaeologist.desc'),
    sprite: 'npc_archaeologist',
    biome: 'desert',
    quests: ['sands_of_time'],
  },
  desert_nomad: {
    id: 'desert_nomad',
    name: t('npc.desert_nomad.name'),
    desc: t('npc.desert_nomad.desc'),
    sprite: 'npc_desert_nomad',
    biome: 'desert',
    quests: ['nomads_water'],
    shop: [
      { item: 'cactus_fruit', price: 30, stock: 8 },
      { item: 'sand', price: 6, stock: 40 },
      { item: 'shovel_iron', price: 900, stock: 1 },
    ],
  },
  ice_maiden: {
    id: 'ice_maiden',
    name: t('npc.ice_maiden.name'),
    desc: t('npc.ice_maiden.desc'),
    sprite: 'npc_ice_maiden',
    biome: 'winter',
    quests: ['frozen_heart'],
  },
  snowman: {
    id: 'snowman',
    name: t('npc.snowman.name'),
    desc: t('npc.snowman.desc'),
    sprite: 'npc_snowman',
    biome: 'winter',
    quests: ['snowmans_nose'],
  },
  gravedigger: {
    id: 'gravedigger',
    name: t('npc.gravedigger.name'),
    desc: t('npc.gravedigger.desc'),
    sprite: 'npc_gravedigger',
    biome: 'graveyard',
    quests: ['restless_dead'],
    shop: [
      { item: 'bone', price: 18, stock: 25 },
      { item: 'ectoplasm', price: 90, stock: 6 },
    ],
  },
  fire_priest: {
    id: 'fire_priest',
    name: t('npc.fire_priest.name'),
    desc: t('npc.fire_priest.desc'),
    sprite: 'npc_fire_priest',
    biome: 'fire',
    quests: ['eternal_flame'],
  },
  museum_curator: {
    id: 'museum_curator',
    name: t('npc.museum_curator.name'),
    desc: t('npc.museum_curator.desc'),
    sprite: 'npc_museum_curator',
    biome: 'grass',
    quests: ['curators_request'],
  },

  /**
   * The Secret Merchant.
   *
   * Night-only and only present on some nights. That combination is the entire
   * design: a merchant you can visit whenever you like is a menu, whereas one
   * you have to catch is an event, and the stock below is priced on the
   * assumption that finding them is itself part of the cost.
   */
  secret_merchant: {
    id: 'secret_merchant',
    name: t('npc.secret_merchant.name'),
    desc: t('npc.secret_merchant.desc'),
    sprite: 'npc_secret_merchant',
    biome: 'graveyard',
    quests: [],
    // Fractions of the day, matching `BALANCE.world.nightFraction`: the window
    // opens at dusk and closes at dawn.
    activeWindow: [1 - BALANCE.world.nightFraction, 1],
    appearChance: 0.25,
    shop: [
      { item: 'liquid_luck', price: 2200, stock: 2 },
      { item: 'legendary_gem', price: 9000, stock: 1 },
      { item: 'nerdy_glasses', price: 6500, stock: 1 },
      { item: 'star_scroll', price: 3000, stock: 3 },
      { item: 'nuclear_fuel_cell', price: 4800, stock: 2 },
    ],
  },
};

// ---------------------------------------------------------------------------
// Dialogue
// ---------------------------------------------------------------------------

/**
 * The standard five-node arc every quest-giver uses.
 *
 * Written as a builder rather than 50 hand-copied literals: the shape is
 * identical for every quest-giver, and hand-copying it ten times is ten
 * chances to leave a `goto` pointing at the previous NPC's node. The i18n keys
 * are derived mechanically, so the translation table can be generated from the
 * same convention.
 */
function questArc(npc: NpcId, quest: QuestId): DialogueNode[] {
  return [
    {
      id: `${npc}_greet`,
      speaker: npc,
      text: t(`dialogue.${npc}.greet`),
      portrait: NPCS[npc].sprite,
      choices: [
        { text: t(`dialogue.${npc}.ask`), goto: `${npc}_offer` },
        { text: t('dialogue.common.leave'), goto: null },
      ],
    },
    {
      id: `${npc}_offer`,
      speaker: npc,
      text: t(`dialogue.${npc}.offer`),
      portrait: NPCS[npc].sprite,
      choices: [
        { text: t('dialogue.common.accept'), goto: `${npc}_accepted`, offers: quest },
        { text: t('dialogue.common.decline'), goto: null },
      ],
    },
    {
      id: `${npc}_accepted`,
      speaker: npc,
      text: t(`dialogue.${npc}.accepted`),
      portrait: NPCS[npc].sprite,
      choices: [{ text: t('dialogue.common.ok'), goto: null }],
    },
    {
      id: `${npc}_active`,
      speaker: npc,
      text: t(`dialogue.${npc}.active`),
      portrait: NPCS[npc].sprite,
      choices: [{ text: t('dialogue.common.ok'), goto: null }],
    },
    {
      id: `${npc}_done`,
      speaker: npc,
      text: t(`dialogue.${npc}.done`),
      portrait: NPCS[npc].sprite,
      choices: [{ text: t('dialogue.common.thanks'), goto: null }],
    },
  ];
}

const MERCHANT_NODES: readonly DialogueNode[] = [
  {
    id: 'secret_merchant_greet',
    speaker: 'secret_merchant',
    text: t('dialogue.secret_merchant.greet'),
    portrait: 'npc_secret_merchant',
    choices: [
      { text: t('dialogue.secret_merchant.browse'), goto: 'secret_merchant_shop' },
      {
        text: t('dialogue.secret_merchant.haggle'),
        goto: 'secret_merchant_haggle',
        requires: [{ c: 'hasSkill', skill: 'bargain' }],
      },
      { text: t('dialogue.common.leave'), goto: null },
    ],
  },
  {
    id: 'secret_merchant_shop',
    speaker: 'secret_merchant',
    text: t('dialogue.secret_merchant.shop'),
    portrait: 'npc_secret_merchant',
    choices: [{ text: t('dialogue.common.ok'), goto: null }],
  },
  {
    id: 'secret_merchant_haggle',
    speaker: 'secret_merchant',
    text: t('dialogue.secret_merchant.haggle_reply'),
    portrait: 'npc_secret_merchant',
    choices: [
      { text: t('dialogue.secret_merchant.browse'), goto: 'secret_merchant_shop' },
      { text: t('dialogue.common.leave'), goto: null },
    ],
  },
];

function buildDialogue(): Record<string, DialogueNode> {
  const out: Record<string, DialogueNode> = {};
  for (const node of MERCHANT_NODES) out[node.id] = node;
  for (const quest of Object.values(QUESTS)) {
    for (const node of questArc(quest.npc, quest.id)) out[node.id] = node;
  }
  return out;
}

export const DIALOGUE: Record<string, DialogueNode> = buildDialogue();
