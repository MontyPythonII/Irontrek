import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import React, { useEffect, useMemo, useState } from 'react';
import { AppState, StyleSheet, useColorScheme, View } from 'react-native';
import { PaperProvider, Text } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppContainer } from './app/AppContainer';
import { ThemeMode } from './data/settings/SettingsRepository';
import { AppNightMode, DynamicPaletteMap, IronTrekNative } from './native/IronTrekNative';
import { AppContainerProvider, useAppContainer, useSettings } from './ui/common/AppContext';
import { useDayRollover } from './ui/common/DayRollover';
import { AppNavigator } from './ui/navigation/AppNavigator';
import { RootParamList } from './ui/navigation/Routes';
import { useSharedTextImport } from './ui/navigation/SharedText';
import { buildAppTheme, navigationTheme } from './ui/theme/AppTheme';
import { renderIcon } from './ui/theme/Icons';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const navigationRef = createNavigationContainerRef<RootParamList>();

function readDynamicPalette() : DynamicPaletteMap | null
{
    try
    {
        return IronTrekNative?.getDynamicPalette() ?? null;
    }
    catch
    {
        return null;
    }
}

// Re-reads the wallpaper palette whenever the app returns to the foreground, so a wallpaper change is picked up without a restart.
function useDynamicPalette(enabled : boolean) : DynamicPaletteMap | null
{
    const [palette, setPalette] = useState<DynamicPaletteMap | null>(() => enabled ? readDynamicPalette() : null);
    useEffect(() =>
    {
        if (!enabled)
        {
            setPalette(null);
            return undefined;
        }
        setPalette(readDynamicPalette());
        const subscription = AppState.addEventListener('change', (state) =>
        {
            if (state === 'active')
            {
                setPalette(readDynamicPalette());
            }
        });
        return () => subscription.remove();
    }, [enabled]);
    return palette;
}

function nightModeFor(mode : ThemeMode) : AppNightMode
{
    if (mode === ThemeMode.DARK)
    {
        return 'dark';
    }
    if (mode === ThemeMode.LIGHT)
    {
        return 'light';
    }
    return 'system';
}

// The native splash is drawn before JavaScript runs, so the in-app theme choice is handed to the platform for the next launch's splash to follow.
function applyNativeNightMode(mode : ThemeMode) : void
{
    try
    {
        IronTrekNative?.setAppNightMode(nightModeFor(mode));
    }
    catch
    {
        // A native build that predates this function keeps the system-driven splash; the in-app theme is unaffected.
    }
}

/*
 * ThemedApp
 * Applies the user's theme reactively and hosts navigation; hides the splash screen once the first frame of navigation is ready.
 */
function ThemedApp() : React.JSX.Element
{
    const settings = useSettings();
    useDayRollover(useAppContainer().settings);
    const systemDark = useColorScheme() === 'dark';
    const palette = useDynamicPalette(settings.dynamicColor);
    const theme = useMemo(() => buildAppTheme(settings, systemDark, palette), [settings, systemDark, palette]);
    const navTheme = useMemo(() => navigationTheme(theme), [theme]);
    const consumeLaunchText = useSharedTextImport(navigationRef);

    // The root view colour shows behind screen transitions and the keyboard; keep it in step with the theme.
    useEffect(() =>
    {
        void SystemUI.setBackgroundColorAsync(theme.colors.background).catch(() => undefined);
    }, [theme.colors.background]);

    useEffect(() =>
    {
        applyNativeNightMode(settings.themeMode);
    }, [settings.themeMode]);

    return (
        <PaperProvider theme={theme} settings={{ icon: renderIcon }}>
            <NavigationContainer
                ref={navigationRef}
                theme={navTheme}
                onReady={() =>
                {
                    void SplashScreen.hideAsync().catch(() => undefined);
                    consumeLaunchText();
                }}
            >
                <StatusBar style={theme.dark ? 'light' : 'dark'} />
                <AppNavigator />
            </NavigationContainer>
        </PaperProvider>
    );
}

function StartupFailure({ message } : { message : string }) : React.JSX.Element
{
    return (
        <View style={styles.failure}>
            <Text variant="titleMedium">Iron Trek could not start</Text>
            <Text variant="bodyMedium" style={styles.failureMessage}>{message}</Text>
        </View>
    );
}

/*
 * App
 * Opens storage and runs startup housekeeping before the first screen renders; the splash screen stays up until then.
 */
export default function App() : React.JSX.Element | null
{
    const [container, setContainer] = useState<AppContainer | null>(null);
    const [failure, setFailure] = useState<string | null>(null);

    useEffect(() =>
    {
        let cancelled = false;
        AppContainer.create().then(
            (created) =>
            {
                if (!cancelled)
                {
                    setContainer(created);
                }
            },
            (error : unknown) =>
            {
                void SplashScreen.hideAsync().catch(() => undefined);
                if (!cancelled)
                {
                    setFailure(error instanceof Error ? error.message : String(error));
                }
            }
        );
        return () =>
        {
            cancelled = true;
        };
    }, []);

    if (failure != null)
    {
        return (
            <SafeAreaProvider>
                <PaperProvider settings={{ icon: renderIcon }}>
                    <StartupFailure message={failure} />
                </PaperProvider>
            </SafeAreaProvider>
        );
    }
    if (container == null)
    {
        return null;
    }
    return (
        <SafeAreaProvider>
            <AppContainerProvider container={container}>
                <ThemedApp />
            </AppContainerProvider>
        </SafeAreaProvider>
    );
}

const styles = StyleSheet.create({
    failure: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    failureMessage: { marginTop: 8, textAlign: 'center' }
});
