/**
 * Minimal but real world scene. The codebase ships a full headless simulation
 * (systems, state, worldgen) and generated atlases, but no rendering layer —
 * `src/scenes` and `src/view` are empty. This scene is the bridge: it loads the
 * real packed atlases, builds the 7x7 parcel world from `biomeForLand`, scatters
 * harvestable nodes, and drives a four-direction animated player with WASD/arrow
 * movement and a following camera.
 *
 * It deliberately does not wire the tick simulation; that is a large integration
 * surface and not needed to see the game running in a browser. The scene is
 * self-contained and reads only the deterministic world layout helpers.
 *
 * NOTE ON GROUND RENDERING:
 * The generated `assets/tiles/*_ground.png` files are 256x256 sheets of 256
 * baked masks/recolor swatches used by the asset pipeline, not conventional
 * ground tiles. Using them as a Phaser tileset produces the garbled mask output.
 * For now the ground is drawn as solid biome colors with a subtle parcel grid,
 * while node and player sprites come from the real packed atlases.
 */

import Phaser from 'phaser';
import {
  LAND_GRID_SIZE,
  LAND_TILE_SPAN,
  TILE_SIZE,
  STARTING_LAND,
  type BiomeId,
} from '../data/ids';
import { biomeForLand, landCenter } from '../state/createState';

/** Resource node sprites (in the `fx` atlas) and their biome affinity. */
const NODE_SPRITES: { sprite: string; biomes: BiomeId[] }[] = [
  { sprite: 'tile_tree', biomes: ['grass'] },
  { sprite: 'tile_pine_tree', biomes: ['winter'] },
  { sprite: 'tile_dead_tree', biomes: ['graveyard'] },
  { sprite: 'tile_palm_tree', biomes: ['desert'] },
  { sprite: 'tile_rock', biomes: ['grass', 'desert', 'winter', 'graveyard', 'fire'] },
  { sprite: 'tile_iron_rock', biomes: ['desert', 'fire'] },
  { sprite: 'tile_coal_rock', biomes: ['fire'] },
  { sprite: 'tile_bush', biomes: ['grass'] },
  { sprite: 'tile_flower_patch', biomes: ['grass', 'winter'] },
  { sprite: 'tile_fiber_plant', biomes: ['grass', 'desert'] },
  { sprite: 'tile_cactus', biomes: ['desert'] },
  { sprite: 'tile_lavender_patch', biomes: ['graveyard'] },
  { sprite: 'tile_cinderbloom_patch', biomes: ['fire'] },
];

const BIOME_COLORS: Record<BiomeId, string> = {
  grass: '#4a7f4b',
  desert: '#c89d5d',
  winter: '#7fa8b8',
  graveyard: '#4e5a46',
  fire: '#a85c32',
  void: '#463f4d',
};

const PLAYER_DIRS = ['down', 'up', 'left', 'right'] as const;
type Dir = (typeof PLAYER_DIRS)[number];

export class WorldScene extends Phaser.Scene {
  private player!: Phaser.Physics.Arcade.Sprite;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: {
    up: Phaser.Input.Keyboard.Key;
    down: Phaser.Input.Keyboard.Key;
    left: Phaser.Input.Keyboard.Key;
    right: Phaser.Input.Keyboard.Key;
  };
  private dir: Dir = 'down';
  private moving = false;

  constructor() {
    super('world');
  }

  preload(): void {
    // Atlases are Phaser-compatible JSON hash format emitted by the asset pipeline.
    this.load.atlas('actors', 'assets/atlas/actors.png', 'assets/atlas/actors.json');
    this.load.atlas('fx', 'assets/atlas/fx.png', 'assets/atlas/fx.json');
  }

  create(): void {
    this.buildGround();
    this.scatterNodes();
    this.spawnPlayer();
    this.setupInput();
    this.setupCamera();
    this.setupHud();
  }

  override update(): void {
    const v = 96;
    let vx = 0;
    let vy = 0;
    const c = this.cursors;
    if (c.left?.isDown || this.wasd.left.isDown) vx -= 1;
    if (c.right?.isDown || this.wasd.right.isDown) vx += 1;
    if (c.up?.isDown || this.wasd.up.isDown) vy -= 1;
    if (c.down?.isDown || this.wasd.down.isDown) vy += 1;

    if (vx !== 0 && vy !== 0) {
      // Normalise diagonals so the player does not move ~1.41x faster.
      const m = Math.SQRT2;
      vx /= m;
      vy /= m;
    }

    if (vx === 0 && vy === 0) {
      this.player.setVelocity(0, 0);
      if (this.moving) {
        this.moving = false;
        this.player.anims.play(`player_idle_${this.dir}`, true);
      }
      return;
    }

    const dir: Dir =
      Math.abs(vx) > Math.abs(vy) ? (vx > 0 ? 'right' : 'left') : vy > 0 ? 'down' : 'up';
    this.player.setVelocity(vx * v, vy * v);
    if (dir !== this.dir || !this.moving) {
      this.dir = dir;
      this.moving = true;
      this.player.anims.play(`player_walk_${dir}`, true);
    }
  }

  // ---------------------------------------------------------------------------

  private buildGround(): void {
    const worldW = LAND_GRID_SIZE * LAND_TILE_SPAN * TILE_SIZE;
    const worldH = worldW;

    const canvas = document.createElement('canvas');
    canvas.width = worldW;
    canvas.height = worldH;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;

    const parcel = LAND_TILE_SPAN * TILE_SIZE;
    for (let land = 0; land < LAND_GRID_SIZE * LAND_GRID_SIZE; land++) {
      const biome = biomeForLand(land);
      const col = land % LAND_GRID_SIZE;
      const row = Math.floor(land / LAND_GRID_SIZE);
      const x = col * parcel;
      const y = row * parcel;

      ctx.fillStyle = BIOME_COLORS[biome];
      ctx.fillRect(x, y, parcel, parcel);

      // Light parcel border so the 7x7 grid is readable.
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
      ctx.strokeRect(x, y, parcel, parcel);

      // Per-tile noise: tiny variation so the ground does not look flat.
      for (let ty = 0; ty < LAND_TILE_SPAN; ty++) {
        for (let tx = 0; tx < LAND_TILE_SPAN; tx++) {
          const n = ((land * 7 + tx * 3 + ty * 5) % 20) / 100;
          ctx.fillStyle = `rgba(0, 0, 0, ${n})`;
          ctx.fillRect(x + tx * TILE_SIZE, y + ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
        }
      }
    }

    this.textures.addCanvas('ground', canvas);
    this.add.image(0, 0, 'ground').setOrigin(0, 0).setDepth(-1000);
  }

  private scatterNodes(): void {
    // Deterministic scatter so reloads look the same. Avoid the spawn parcel
    // centre so the player never starts on top of a tree.
    const rng = mulberry32(0x9e3779b9);
    const span = LAND_TILE_SPAN * TILE_SIZE;
    const placed = new Set<string>();

    for (let land = 0; land < LAND_GRID_SIZE * LAND_GRID_SIZE; land++) {
      const biome = biomeForLand(land);
      const candidates = NODE_SPRITES.filter((n) => n.biomes.includes(biome));
      if (candidates.length === 0) continue;
      const col = land % LAND_GRID_SIZE;
      const row = Math.floor(land / LAND_GRID_SIZE);
      const ox = col * span;
      const oy = row * span;

      const count = 6 + Math.floor(rng() * 5);
      for (let i = 0; i < count; i++) {
        const pick = candidates[Math.floor(rng() * candidates.length)];
        if (pick === undefined) continue;
        const tx = Math.floor(rng() * LAND_TILE_SPAN);
        const ty = Math.floor(rng() * LAND_TILE_SPAN);
        const key = `${land}:${tx}:${ty}`;
        if (placed.has(key)) continue;
        placed.add(key);

        // Keep the starting parcel centre clear (matches worldgen's rule).
        if (land === STARTING_LAND) {
          const cx = Math.floor(LAND_TILE_SPAN / 2);
          const cy = Math.floor(LAND_TILE_SPAN / 2);
          if (Math.abs(tx - cx) <= 1 && Math.abs(ty - cy) <= 1) continue;
        }

        const px = ox + tx * TILE_SIZE + TILE_SIZE / 2;
        const py = oy + ty * TILE_SIZE + TILE_SIZE / 2;
        const sprite = this.add.sprite(px, py, 'fx', pick.sprite);
        sprite.setOrigin(0.5, 0.9);
        sprite.setDepth(py);
      }
    }
  }

  private spawnPlayer(): void {
    const spawn = landCenter(STARTING_LAND);

    // Walk animations — four directions, four frames each.
    for (const dir of PLAYER_DIRS) {
      this.anims.create({
        key: `player_walk_${dir}`,
        frames: this.anims.generateFrameNames('actors', {
          prefix: `npc_player_red_${dir}`,
          start: 0,
          end: 3,
        }),
        frameRate: 10,
        repeat: -1,
      });
      this.anims.create({
        key: `player_idle_${dir}`,
        frames: [{ key: 'actors', frame: `npc_player_red_idle_${dir}0` }],
        frameRate: 1,
        repeat: 0,
      });
    }

    this.player = this.physics.add.sprite(
      spawn.x,
      spawn.y,
      'actors',
      'npc_player_red_idle_down0',
    );
    this.player.setOrigin(0.5, 0.8);
    this.player.setCollideWorldBounds(true);
    this.player.setDepth(spawn.y);
    this.player.anims.play('player_idle_down', true);
  }

  private setupInput(): void {
    const k = this.input.keyboard;
    if (k === null) return;
    this.cursors = k.createCursorKeys();
    this.wasd = {
      up: k.addKey(Phaser.Input.Keyboard.KeyCodes.W),
      down: k.addKey(Phaser.Input.Keyboard.KeyCodes.S),
      left: k.addKey(Phaser.Input.Keyboard.KeyCodes.A),
      right: k.addKey(Phaser.Input.Keyboard.KeyCodes.D),
    };
  }

  private setupCamera(): void {
    const span = LAND_GRID_SIZE * LAND_TILE_SPAN * TILE_SIZE;
    this.physics.world.setBounds(0, 0, span, span);
    this.cameras.main.setBounds(0, 0, span, span);
    this.cameras.main.startFollow(this.player, true, 0.12, 0.12);
    this.cameras.main.setZoom(2);
  }

  private setupHud(): void {
    const uiRoot = document.getElementById('ui-root');
    if (uiRoot === null) return;
    uiRoot.innerHTML = '';
    const hud = document.createElement('div');
    hud.style.cssText =
      'position:fixed;top:8px;left:8px;font:12px/1.4 ui-monospace,monospace;' +
      'color:#e8e8e8;background:rgba(0,0,0,0.55);padding:6px 8px;border-radius:6px;' +
      'pointer-events:none;user-select:none;letter-spacing:.02em;';
    hud.textContent = 'WASD / arrows to move';
    uiRoot.appendChild(hud);
  }
}

/** Small deterministic PRNG so the scatter is stable across reloads. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
