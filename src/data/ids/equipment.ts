/**
 * Tool, weapon and accessory ids. FROZEN after Wave 0.
 *
 * Tool chains are ordered arrays rather than bare unions because tool bonuses
 * are CUMULATIVE — upgrading keeps every lower tier's perk (the Golden
 * Pickaxe's coin-drop chance persists on all higher pickaxes). `effectivePerks`
 * walks the chain, so the array order below IS the progression, and a test
 * asserts tier N's perks are a superset of tier N-1's for every chain.
 */

/** 10 tiers. `basic` is the starting tool; the other 9 match the design spec. */
export type PickaxeId =
  | 'pickaxe_basic'
  | 'pickaxe_slimy'
  | 'pickaxe_bone'
  | 'pickaxe_fiery'
  | 'pickaxe_crystal'
  | 'pickaxe_demon'
  | 'pickaxe_nuclear'
  | 'pickaxe_void'
  | 'pickaxe_cosmic'
  | 'pickaxe_obliterator';

export type SwordId =
  | 'sword_basic'
  | 'sword_bone'
  | 'sword_golden'
  | 'sword_druid'
  | 'sword_crystal'
  | 'sword_demon'
  | 'sword_nuclear'
  | 'sword_void'
  | 'sword_cosmic';

export type BowId =
  | 'bow_basic'
  | 'bow_bone'
  | 'bow_skull'
  | 'bow_crystal'
  | 'bow_demon'
  | 'bow_nuclear'
  | 'bow_void'
  | 'bow_cosmic';

export type AxeId = 'axe_basic' | 'axe_iron' | 'axe_steel' | 'axe_mithril';

export type ShovelId = 'shovel_basic' | 'shovel_iron' | 'shovel_steel';

export type FishingRodId = 'fishing_rod_basic' | 'fishing_rod_steel';

/** Elemental rods. Each is a dungeon completion reward, not craftable. */
export type ElementalRodId = 'rod_thunder' | 'rod_fire' | 'rod_necro' | 'rod_ice' | 'rod_death';

export type ToolId = PickaxeId | AxeId | ShovelId | FishingRodId;
export type WeaponId = SwordId | BowId | ElementalRodId;

/** The gear slots. Accessories occupy these, never inventory space. */
export type GearSlot =
  | 'pickaxe'
  | 'axe'
  | 'shovel'
  | 'fishing_rod'
  | 'weapon'
  | 'backpack'
  | 'wallet'
  | 'gloves'
  | 'boots'
  | 'amulet'
  | 'book'
  | 'artifact'
  | 'seal';

export const GEAR_SLOTS = [
  'pickaxe', 'axe', 'shovel', 'fishing_rod', 'weapon',
  'backpack', 'wallet', 'gloves', 'boots', 'amulet', 'book', 'artifact', 'seal',
] as const satisfies readonly GearSlot[];

/** +4 inventory slots per tier. */
export type BackpackId =
  | 'backpack_leather'
  | 'backpack_cloth'
  | 'backpack_steel'
  | 'backpack_royal'
  | 'backpack_robotic';

/** Increases the coin value of everything sold, +25% per tier. */
export type WalletId = 'wallet_leather' | 'wallet_royal' | 'wallet_void';

export type GlovesId = 'gloves_leather' | 'gloves_steel' | 'gloves_void';
export type BootsId = 'boots_leather' | 'boots_steel' | 'boots_void';
export type AmuletId = 'amulet_copper' | 'amulet_gold' | 'amulet_cosmic';
export type BookId = 'book_nature' | 'book_greed' | 'book_war';

/** Permanent passive buffs. Found in big chests and puzzle rewards. */
export type ArtifactId = 'nerdy_glasses' | 'vampyr_wings' | 'aegis_shield' | 'phoenix_feather';

/** Completion rewards. Wearing one proves you finished its content. */
export type SealItemId =
  | 'seal_ancient'
  | 'seal_frozen'
  | 'seal_fire'
  | 'seal_skull'
  | 'seal_galaxy'
  | 'seal_museum';

export type AccessoryId =
  | BackpackId
  | WalletId
  | GlovesId
  | BootsId
  | AmuletId
  | BookId
  | ArtifactId
  | SealItemId;

// ---------------------------------------------------------------------------
// Ordered chains — the source of truth for cumulative perk inheritance
// ---------------------------------------------------------------------------

export const PICKAXE_CHAIN = [
  'pickaxe_basic', 'pickaxe_slimy', 'pickaxe_bone', 'pickaxe_fiery', 'pickaxe_crystal',
  'pickaxe_demon', 'pickaxe_nuclear', 'pickaxe_void', 'pickaxe_cosmic', 'pickaxe_obliterator',
] as const satisfies readonly PickaxeId[];

export const SWORD_CHAIN = [
  'sword_basic', 'sword_bone', 'sword_golden', 'sword_druid', 'sword_crystal',
  'sword_demon', 'sword_nuclear', 'sword_void', 'sword_cosmic',
] as const satisfies readonly SwordId[];

export const BOW_CHAIN = [
  'bow_basic', 'bow_bone', 'bow_skull', 'bow_crystal',
  'bow_demon', 'bow_nuclear', 'bow_void', 'bow_cosmic',
] as const satisfies readonly BowId[];

export const AXE_CHAIN = ['axe_basic', 'axe_iron', 'axe_steel', 'axe_mithril'] as const satisfies readonly AxeId[];
export const SHOVEL_CHAIN = ['shovel_basic', 'shovel_iron', 'shovel_steel'] as const satisfies readonly ShovelId[];
export const FISHING_ROD_CHAIN = ['fishing_rod_basic', 'fishing_rod_steel'] as const satisfies readonly FishingRodId[];

/** Every cumulative-perk chain in the game. Iterated by the superset test. */
export const TOOL_CHAINS = {
  pickaxe: PICKAXE_CHAIN,
  sword: SWORD_CHAIN,
  bow: BOW_CHAIN,
  axe: AXE_CHAIN,
  shovel: SHOVEL_CHAIN,
  fishing_rod: FISHING_ROD_CHAIN,
} as const;

export type ToolChainName = keyof typeof TOOL_CHAINS;

export const ELEMENTAL_ROD_IDS = [
  'rod_thunder', 'rod_fire', 'rod_necro', 'rod_ice', 'rod_death',
] as const satisfies readonly ElementalRodId[];

export const ACCESSORY_IDS = [
  'backpack_leather', 'backpack_cloth', 'backpack_steel', 'backpack_royal', 'backpack_robotic',
  'wallet_leather', 'wallet_royal', 'wallet_void',
  'gloves_leather', 'gloves_steel', 'gloves_void',
  'boots_leather', 'boots_steel', 'boots_void',
  'amulet_copper', 'amulet_gold', 'amulet_cosmic',
  'book_nature', 'book_greed', 'book_war',
  'nerdy_glasses', 'vampyr_wings', 'aegis_shield', 'phoenix_feather',
  'seal_ancient', 'seal_frozen', 'seal_fire', 'seal_skull', 'seal_galaxy', 'seal_museum',
] as const satisfies readonly AccessoryId[];

export const TOOL_IDS = [
  ...PICKAXE_CHAIN, ...AXE_CHAIN, ...SHOVEL_CHAIN, ...FISHING_ROD_CHAIN,
] as const satisfies readonly ToolId[];

export const WEAPON_IDS = [
  ...SWORD_CHAIN, ...BOW_CHAIN, ...ELEMENTAL_ROD_IDS,
] as const satisfies readonly WeaponId[];
