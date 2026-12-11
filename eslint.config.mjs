import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.config(
    tseslint.configs.recommended,
    {
      ignores: ['**/dist/**', '**/node_modules/**', '**/.next/**', '.prettierrc.js', 'pnpm-lock.yaml'],
    },
    {
      files: ['**/*.mjs'],
      languageOptions: {
        globals: {
          console: 'readonly',
          process: 'readonly',
          URL: 'readonly',
        },
      },
    },
    {
      files: ['**/*.ts'],
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      },
    }
  )
);
