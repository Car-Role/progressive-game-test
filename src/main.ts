/**
 * Game entry point. Boots Phaser with the world scene and renders into
 * #game-root. The DOM UI overlay (#ui-root) is left for the scene to populate.
 */

import Phaser from 'phaser';
import { WorldScene } from './scenes/WorldScene';

const gameRoot = document.getElementById('game-root');
if (gameRoot === null) {
  throw new Error('#game-root element missing from index.html');
}

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-root',
  backgroundColor: '#1a1a1a',
  pixelArt: true,
  roundPixels: true,
  scale: {
    mode: Phaser.Scale.RESIZE,
    width: window.innerWidth,
    height: window.innerHeight,
  },
  physics: {
    default: 'arcade',
    arcade: { debug: false },
  },
  scene: [WorldScene],
});
