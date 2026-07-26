/**
 * The `no-restricted-imports` blocks below are load-bearing architecture
 * enforcement, not style preference. They are what keeps ~50 files written by
 * independent agents from quietly growing the couplings this project is
 * specifically designed to avoid:
 *
 *   - Phaser must not reach the simulation. If a system imports Phaser, game
 *     state starts living on GameObjects and the single-serializer rule (which
 *     saves, host migration, and reconnect all depend on) silently breaks.
 *   - UI must not import systems. Panels read pure selectors and write
 *     Commands; that is the only reason a panel can be built by an agent that
 *     knows nothing about the system behind it.
 *   - Nothing may import a system's internals across the boundary.
 */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: { browser: true, es2022: true, node: true },
  ignorePatterns: ['dist/', 'node_modules/', 'assets-src/', 'src/generated/', 'coverage/'],
  rules: {
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
    'no-console': ['error', { allow: ['warn', 'error'] }],
    eqeqeq: ['error', 'always'],
    'prefer-const': 'error',
    'no-restricted-globals': [
      'error',
      { name: 'Math.random', message: 'Use state.world.rng — Math.random breaks worldgen determinism and multiplayer convergence.' },
    ],
  },
  overrides: [
    {
      // The simulation: pure, deterministic, serializable, headless-testable.
      files: ['src/systems/**/*.ts', 'src/state/**/*.ts', 'src/data/**/*.ts', 'src/core/**/*.ts', 'src/world/**/*.ts', 'src/net/**/*.ts', 'src/persist/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [
              { name: 'phaser', message: 'Phaser may only be imported from src/view/**, src/ui/**, src/scenes/** and src/main.ts. Simulation code must stay headless so it can be unit-tested and serialized.' },
            ],
            patterns: [
              { group: ['**/view/**', '**/scenes/**', '**/ui/**'], message: 'Simulation code must not depend on the render or UI layer. Emit a GameEvent instead.' },
            ],
          },
        ],
      },
    },
    {
      // UI reads selectors, writes Commands. Nothing else.
      files: ['src/ui/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { group: ['**/systems/**'], message: 'A Panel may not import a system. Read src/state/selectors/* and dispatch a Command instead.' },
            ],
          },
        ],
      },
    },
    {
      files: ['**/*.test.ts', 'src/test/**/*.ts'],
      rules: { 'no-restricted-imports': 'off', '@typescript-eslint/no-explicit-any': 'off', 'no-console': 'off' },
    },
    {
      files: ['tools/**/*.mjs', '*.config.ts'],
      rules: { 'no-console': 'off', '@typescript-eslint/no-var-requires': 'off' },
    },
  ],
};
