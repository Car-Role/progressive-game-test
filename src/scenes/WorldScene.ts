/**
 * Minimal but real world scene. The codebase ships a full headless simulation
 * (systems, state, worldgen) and generated atlases/tilesets, but no rendering
 * layer — `src/scenes` and `src/view` are empty. This scene is the bridge: it
 * loads the real packed atlases and biome tilesets, builds the 7x7 parcel world
 * from `biomeForLand`, scatters harvestable nodes, and drives a four-direction
 * animated player with WASD/arrow movement and a following camera.
 *
 * It deliberately does not wire the tick simulation: that is a large integration
 * surface and not needed to see the game running in a browser. The scene is
 * self-contained and reads only the deterministic world layout helpers.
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

const TILESETS: Record<BiomeId, { ground: string; path: string }> = {
  grass: { ground: 'grass_ground', path: 'grass_path' },
  desert: { ground: 'desert_ground', path: 'desert_path' },
  winter: { ground: 'winter_ground', path: 'winter_path' },
  graveyard: { ground: 'graveyard_ground', path: 'graveyard_path' },
  fire: { ground: 'fire_ground', path: 'fire_path' },
  void: { ground: 'void_ground', path: 'void_path' },
};

/** Tile indices inside each 16x16 ground sheet that read as plain ground. */
const GROUND_TILE_INDICES = [0, 1, 2, 3, 4, 5, 16, 17, 18, 19, 20, 21];
const PATH_TILE_INDICES = [32, 33, 34, 48, 49, 50];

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

const PLAYER_DIRS = ['down', 'up', 'left', 'right'] as const;
type Dir = (typeof PLAYER_DIRS)[number];

export class WorldScene extends Phaser.Scene {
  private player!: Phaser.Physics.Arcade.Sprite;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: { up: Phaser.Input.Keyboard.Key; down: Phaser.Input.Keyboard.Key; left: Phaser.Input.Keyboard.Key; right: Phaser.Input.Keyboard.Key };
  private dir: Dir = 'down';
  private moving = false;

  constructor() {
    super('world');
  }

  preload(): void {
    // Atlases (Phaser-compatible JSON hash format emitted by the asset pipeline).
    this.load.atlas('actors', 'assets/atlas/actors.png', 'assets/atlas/actors.json');
    this.load.atlas('fx', 'assets/atlas/fx.png', 'assets/atlas/fx.json');

    // Biome tilesets — one image per biome per layer.
    for (const biome of Object.keys(TILESETS) as BiomeId[]) {
      const ts = TILESETS[biome];
      this.load.image(ts.ground, `assets/tiles/${biome}_ground.png`);
      this.load.image(ts.path, `assets/tiles/${biome}_path.png`);
    }
  }

  create(): void {
    this.buildTilemap();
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
    if (this.cursors.left?.isDown || this.wasd.left.isDown) vx -= 1;
    if (this.cursors.right?.isDown || this.wasd.right.isDown) vx += 1;
    if (this.cursors.up?.isDown || this.wasd.up.isDown) vy -= 1;
    if (this.cursors.down?.isDown || this.wasd.down.isDown) vy += 1;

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

    const dir: Dir = Math.abs(vx) > Math.abs(vy) ? (vx > 0 ? 'right' : 'left') : vy > 0 ? 'down' : 'up';
    this.player.setVelocity(vx * v, vy * v);
    if (dir !== this.dir || !this.moving) {
      this.dir = dir;
      this.moving = true;
      this.player.anims.play(`player_walk_${dir}`, true);
    }
  }

  // ---------------------------------------------------------------------------

  private buildTilemap(): void {
    const mapW = LAND_GRID_SIZE * LAND_TILE_SPAN;
    const mapH = LAND_GRID_SIZE * LAND_TILE_SPAN;

    const map = this.make.tilemap({
      data: Array.from({ length: mapH }, () => Array<number>(mapW).fill(-1)),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
    });

    // One layer per biome. Each layer only paints its own parcels; the rest
    // stays empty so layers stack without overwriting each other.
    const biomeOrder: BiomeId[] = ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'];
    for (const biome of biomeOrder) {
      const groundTiles = map.addTilesetImage(TILESETS[biome].ground);
      const pathTiles = map.addTilesetImage(TILESETS[biome].path);
      if (groundTiles === null) continue;

      const layer = map.createBlankLayer(`ground_${biome}`, groundTiles);
      if (layer === null) continue;
      layer.setDepth(0);

      for (let land = 0; land < LAND_GRID_SIZE * LAND_GRID_SIZE; land++) {
        if (biomeForLand(land) !== biome) continue;
        const col = land % LAND_GRID_SIZE;
        const row = Math.floor(land / LAND_GRID_SIZE);
        const ox = col * LAND_TILE_SPAN;
        const oy = row * LAND_TILE_SPAN;

        for (let y = 0; y < LAND_TILE_SPAN; y++) {
          for (let x = 0; x < LAND_TILE_SPAN; x++) {
            // A seeded-ish per-tile pick so the ground has texture but is stable.
            const n = (x * 7 + y * 13 + land * 31) % GROUND_TILE_INDICES.length;
            layer.putTileAt(GROUND_TILE_INDICES[n] ?? 0, ox + x, oy + y);
          }
        }

        // Sprinkle a few path tiles through the parcel centre.
        if (pathTiles !== null && land === STARTING_LAND) {
          const cx = ox + Math.floor(LAND_TILE_SPAN / 2);
          const cy = oy + Math.floor(LAND_TILE_SPAN / 2);
          for (let i = -2; i <= 2; i++) {
            const idx = PATH_TILE_INDICES[(i + 2) % PATH_TILE_INDICES.length] ?? 0;
            layer.putTileAt(idx, cx + i, cy);
          }
        }
      }
    }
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

    this.player = this.physics.add.sprite(spawn.x, spawn.y, 'actors', 'npc_player_red_idle_down0');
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
