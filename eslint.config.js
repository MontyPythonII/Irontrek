/*
 * ESLint configuration
 * TypeScript checks plus the project's formatting rules: Allman braces and a space on both sides of the colon in type annotations. Object literals placed Allman-style under a declaration are exempt from the indent rule, which otherwise expects a continuation indent.
 */
const tseslint = require('typescript-eslint');
const stylistic = require('@stylistic/eslint-plugin');
const reactHooks = require('eslint-plugin-react-hooks');

module.exports = tseslint.config(
    {
        ignores: ['node_modules/**', 'android/**', 'ios/**', 'modules/*/android/**', 'modules/*/ios/**', 'coverage/**', '*.config.js', 'jest.*.js']
    },
    ...tseslint.configs.recommended,
    {
        files: ['**/*.ts', '**/*.tsx'],
        plugins: { '@stylistic': stylistic, 'react-hooks': reactHooks },
        rules: {
            '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: true }],
            '@stylistic/type-annotation-spacing': ['error', { before: true, after: true, overrides: { questionMark: { before: false, after: true } } }],
            '@stylistic/indent': ['error', 4, { SwitchCase: 1, ignoredNodes: ['JSXElement *', 'JSXElement', 'VariableDeclarator > ObjectExpression', 'VariableDeclarator > ObjectExpression *', 'VariableDeclarator > TSAsExpression', 'VariableDeclarator > TSAsExpression *'] }],
            '@stylistic/semi': ['error', 'always'],
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'warn'
        }
    },
    {
        // Expo config plugins and the Node asset scripts are loaded with require(), so they stay CommonJS.
        files: ['plugins/**/*.js', 'scripts/**/*.js'],
        rules: {
            '@typescript-eslint/no-require-imports': 'off'
        }
    }
);
