import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['MedNova-Preview.html', 'node_modules/'] },
  js.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Browser modules. core.mjs and engine.mjs are also imported by the server.
    files: ['public/**/*.mjs'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
