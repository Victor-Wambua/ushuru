import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'playwright-report', 'test-results', '.measure'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,mts}'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['web/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      // The page is built from text nodes and attributes only (web/src/lib/dom.ts), so nothing a tenant
      // or a statement contains can become markup. Do not bring HTML strings back in.
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'Build DOM with h() from web/src/lib/dom.ts.' },
        { property: 'outerHTML', message: 'Build DOM with h() from web/src/lib/dom.ts.' },
        { property: 'insertAdjacentHTML', message: 'Build DOM with h() from web/src/lib/dom.ts.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='document'][callee.property.name='write']",
          message: 'document.write is not allowed.',
        },
      ],
    },
  },
  { files: ['**/*.mjs'], languageOptions: { globals: { ...globals.node } } },
  // page.evaluate callbacks run in the browser
  {
    files: ['scripts/measure.mjs', 'scripts/make-images.mjs', 'e2e/**'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  { files: ['scripts/**', 'tests/**', 'e2e/**', '*.ts'], rules: { 'no-console': 'off' } },
);
