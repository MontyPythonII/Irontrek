import { NavigationContainer } from '@react-navigation/native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { PaperProvider } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { AppContainer } from '../app/AppContainer';
import { AppContainerProvider, useSettings } from '../ui/common/AppContext';
import { AppNavigator } from '../ui/navigation/AppNavigator';
import { TabParamList } from '../ui/navigation/Routes';
import { buildAppTheme, navigationTheme } from '../ui/theme/AppTheme';
import { renderIcon } from '../ui/theme/Icons';
import { TestEnvironment } from './TestDatabase';

function ThemedNavigator() : React.JSX.Element
{
    const settings = useSettings();
    const theme = buildAppTheme(settings, false, null);
    return (
        <PaperProvider theme={theme} settings={{ icon: renderIcon }}>
            <NavigationContainer theme={navigationTheme(theme)}>
                <AppNavigator />
            </NavigationContainer>
        </PaperProvider>
    );
}

/*
 * renderApp
 * Renders the real navigator and screens over a better-sqlite3 database, the same tree App.tsx builds minus splash and native palette handling.
 */
export function renderApp(env : TestEnvironment) : ReturnType<typeof render>
{
    const container : AppContainer = { database: env.database, repository: env.repository, settings: env.settings };
    return render(
        <SafeAreaProvider>
            <AppContainerProvider container={container}>
                <ThemedNavigator />
            </AppContainerProvider>
        </SafeAreaProvider>
    );
}

// Paper's navigation bar ignores touches until it has been measured, and the test renderer never lays anything out, so the bar is given a size first.
export async function pressTab(route : keyof TabParamList) : Promise<void>
{
    await fireEvent.layout(screen.getByTestId('bottom-navigation-bar'), { x: 0, y: 0, width: 412, height: 80 });
    await fireEvent.press(screen.getByTestId(`tab-${route}`));
}

export async function pressId(testID : string) : Promise<void>
{
    await fireEvent.press(await screen.findByTestId(testID, {}, { timeout: 3000 }));
}

export async function typeInto(testID : string, text : string) : Promise<void>
{
    await fireEvent.changeText(await screen.findByTestId(testID, {}, { timeout: 3000 }), text);
}
