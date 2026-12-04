/*
 * UI test setup
 * Replaces native-only modules with inert fakes so components render under the React Native test renderer.
 */
process.env.TZ = 'America/Chicago';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// The test renderer has no Android permission service; the fake grants everything so screens that ask (the workout's notification prompt) run their real JS path.
jest.mock('react-native/Libraries/PermissionsAndroid/NativePermissionsAndroid', () => ({
    __esModule: true,
    default: {
        checkPermission: jest.fn(async () => true),
        requestPermission: jest.fn(async () => 'granted'),
        shouldShowRequestPermissionRationale: jest.fn(async () => false),
        requestMultiplePermissions: jest.fn(async (permissions) => Object.fromEntries(permissions.map((permission) => [permission, 'granted'])))
    }
}));
