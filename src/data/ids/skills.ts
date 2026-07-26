/**
 * The 64-skill tree. FROZEN after Wave 0.
 *
 * Max level 65 yields exactly 64 skill points, so a fully-levelled player
 * unlocks every node — the tree is a *route* choice, not a budget choice, and
 * two co-op players can specialise in different categories and complement each
 * other. The 4 root skills are the only nodes unlockable from a blank tree;
 * everything else requires an adjacent unlocked neighbour.
 *
 * Layout: each category is a 4x4 grid. `GRID` below assigns (col,row) inside
 * the category, and adjacency is 4-way orthogonal within the category, plus the
 * four roots are mutually adjacent at the hub. That gives a connected graph
 * reachable in 64 unlocks, asserted by a Wave 1 test.
 */

export type SkillCategory = 'industry' | 'economy' | 'foraging' | 'magic';

export const SKILL_CATEGORIES = ['industry', 'economy', 'foraging', 'magic'] as const satisfies readonly SkillCategory[];

export type IndustrySkillId =
  | 'industry'
  | 'sewing'
  | 'textiles'
  | 'jewelry'
  | 'carpentry'
  | 'smelting'
  | 'craftsmanship'
  | 'physics'
  | 'masonry'
  | 'machinery'
  | 'automation'
  | 'engineering'
  | 'ballistics'
  | 'drilling'
  | 'manufacturing'
  | 'lasers';

export type EconomySkillId =
  | 'economy'
  | 'coinage'
  | 'trade'
  | 'commerce'
  | 'storage'
  | 'banking'
  | 'artistry'
  | 'supply'
  | 'optics'
  | 'treasury'
  | 'bargain'
  | 'gambling'
  | 'architecture'
  | 'logistics'
  | 'colonization'
  | 'capitalism';

export type ForagingSkillId =
  | 'foraging'
  | 'gathering'
  | 'farming'
  | 'agriculture'
  | 'woodcutting'
  | 'fishing'
  | 'cooking'
  | 'voracity'
  | 'mining'
  | 'hunting'
  | 'looting'
  | 'gluttony'
  | 'prospecting'
  | 'geology'
  | 'deposit'
  | 'calciverous';

export type MagicSkillId =
  | 'magic'
  | 'alchemy'
  | 'inscription'
  | 'novice_potions'
  | 'expert_potions'
  | 'novice_scrolls'
  | 'expert_scrolls'
  | 'thaumaturgy'
  | 'summoning'
  | 'reagency'
  | 'faith'
  | 'pet'
  | 'combat'
  | 'evasion'
  | 'prowess'
  | 'nuclear';

export type SkillId = IndustrySkillId | EconomySkillId | ForagingSkillId | MagicSkillId;

/** The four roots. The only nodes with no prerequisite. */
export const ROOT_SKILLS = ['industry', 'economy', 'foraging', 'magic'] as const satisfies readonly SkillId[];

export const MAX_LEVEL = 65;
/** One point per level after the first. 65 levels -> 64 points -> 64 skills. */
export const TOTAL_SKILL_POINTS = MAX_LEVEL - 1;

export const SKILLS_BY_CATEGORY = {
  industry: [
    'industry', 'sewing', 'textiles', 'jewelry',
    'carpentry', 'smelting', 'craftsmanship', 'physics',
    'masonry', 'machinery', 'automation', 'engineering',
    'ballistics', 'drilling', 'manufacturing', 'lasers',
  ],
  economy: [
    'economy', 'coinage', 'trade', 'commerce',
    'storage', 'banking', 'artistry', 'supply',
    'optics', 'treasury', 'bargain', 'gambling',
    'architecture', 'logistics', 'colonization', 'capitalism',
  ],
  foraging: [
    'foraging', 'gathering', 'farming', 'agriculture',
    'woodcutting', 'fishing', 'cooking', 'voracity',
    'mining', 'hunting', 'looting', 'gluttony',
    'prospecting', 'geology', 'deposit', 'calciverous',
  ],
  magic: [
    'magic', 'alchemy', 'inscription', 'novice_potions',
    'expert_potions', 'novice_scrolls', 'expert_scrolls', 'thaumaturgy',
    'summoning', 'reagency', 'faith', 'pet',
    'combat', 'evasion', 'prowess', 'nuclear',
  ],
} as const satisfies Record<SkillCategory, readonly SkillId[]>;

export const SKILL_IDS = [
  ...SKILLS_BY_CATEGORY.industry,
  ...SKILLS_BY_CATEGORY.economy,
  ...SKILLS_BY_CATEGORY.foraging,
  ...SKILLS_BY_CATEGORY.magic,
] as const satisfies readonly SkillId[];

/**
 * (col,row) within the 4x4 category grid, derived from array order.
 *
 * Index 0 is the root at the grid corner nearest the hub. Categories are then
 * rotated into the four quadrants by the UI, so the four roots meet in the
 * middle — which is what makes cross-category routing possible.
 */
export function skillGridPos(index: number): { col: number; row: number } {
  return { col: index % 4, row: Math.floor(index / 4) };
}

export function categoryOf(id: SkillId): SkillCategory {
  for (const cat of SKILL_CATEGORIES) {
    if ((SKILLS_BY_CATEGORY[cat] as readonly SkillId[]).includes(id)) return cat;
  }
  throw new Error(`Skill has no category: ${id}`);
}
