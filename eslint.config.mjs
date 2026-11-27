import js from '@eslint/js'
import prettier from 'eslint-config-prettier/flat'
import * as typescriptParser from 'eslint-parser-oxc'
import reactHooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'

export default defineConfig([
  globalIgnores(['out/', 'coverage/', 'test-results/']),
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: { lib: ['es2024'] }
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'TSAnyKeyword', message: 'Use um tipo específico ou unknown.' }
      ]
    }
  },
  {
    files: [
      '*.config.{mjs,mts,ts}',
      'src/{main,preload}/**/*.{ts,mts,cts}',
      'tests/unit/node/**/*.ts'
    ],
    languageOptions: { globals: globals.node }
  },
  {
    files: ['src/{main,preload}/**/*.{ts,mts,cts}'],
    languageOptions: { globals: { Electron: 'readonly', NodeJS: 'readonly' } }
  },
  {
    files: ['tests/integration/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { lib: ['es2024', 'dom', 'dom.iterable'] }
    }
  },
  {
    files: ['src/renderer/**/*.{js,jsx,ts,tsx,mts,cts}', 'tests/unit/renderer/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true }, lib: ['es2024', 'dom', 'dom.iterable'] }
    }
  },
  prettier
])
