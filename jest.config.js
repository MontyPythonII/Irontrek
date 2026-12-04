/*
 * Jest configuration
 * Pure domain and data tests run in plain Node (better-sqlite3 stands in for expo-sqlite); component tests run under the jest-expo React Native preset.
 */
const expoPreset = require('jest-expo/jest-preset');

module.exports = {
    projects: [
        {
            displayName: 'logic',
            testEnvironment: 'node',
            transform: expoPreset.transform,
            testMatch: ['<rootDir>/src/**/__tests__/**/*.test.ts'],
            setupFiles: ['<rootDir>/jest.logicSetup.js']
        },
        {
            displayName: 'ui',
            preset: 'jest-expo/android',
            testMatch: ['<rootDir>/src/**/__tests__/**/*.test.tsx'],
            setupFiles: ['<rootDir>/jest.uiSetup.js'],
            transformIgnorePatterns: [
                'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@react-navigation/.*|react-native-svg|react-native-paper|react-native-paper-dates|color|color-string|color-convert|color-name)'
            ]
        }
    ]
};
