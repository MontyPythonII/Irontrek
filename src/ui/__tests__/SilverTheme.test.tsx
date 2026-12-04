import { screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import * as SampleData from '../../data/sample/SampleData';
import { AccentPalette, ThemeMode } from '../../data/settings/SettingsRepository';
import { LocalDate } from '../../domain/model/LocalDate';
import { pressId, pressTab, renderApp } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';
import { accentScheme, navigationBarColors } from '../theme/AppPalette';
import { withAlpha } from '../theme/ColorMath';

// A Monday, so the sample plan puts Push Day on the Home hero.
const today : LocalDate = LocalDate.of(2026, 10, 5);

const SILVER_LIGHT = accentScheme(AccentPalette.SILVER, false);
const SILVER_DARK = accentScheme(AccentPalette.SILVER, true);

let env : TestEnvironment;

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
    await SampleData.seed(env.repository, true, today);
});

afterEach(() =>
{
    env.executor.close();
});

async function heroHeadline() : Promise<ReturnType<typeof screen.getByText>>
{
    const hero = await screen.findByTestId(/^todayRoutine-/, {}, { timeout: 3000 });
    return within(hero).getByText('Push Day');
}

async function openSettings() : Promise<void>
{
    await pressId('settingsButton');
    await screen.findByTestId('settingsScreen', {}, { timeout: 3000 });
}

describe('Silver theme', () =>
{
    it('paints Home with the silver neutrals and white hero text by default', async () =>
    {
        await renderApp(env);
        expect(await screen.findByTestId('homeScreen')).toHaveStyle({ backgroundColor: '#F6F7F9' });
        expect(await heroHeadline()).toHaveStyle({ color: '#FFFFFF' });
        const hero = screen.getByTestId(/^todayRoutine-/);
        expect(within(hero).getByText('EXERCISES')).toHaveStyle({ color: withAlpha('#FFFFFF', 0.7) });
    });

    it('lists Silver first and selected, with no Bronze swatch', async () =>
    {
        await renderApp(env);
        await openSettings();
        expect(screen.getByTestId('accent-Silver')).toBeSelected();
        expect(screen.queryByTestId('accent-Bronze')).toBeNull();
        const swatches = AccentPalette.entries.map((accent) => screen.getByTestId(`accent-${accent.displayName}`));
        expect(swatches[0]).toBe(screen.getByTestId('accent-Silver'));
        for (const swatch of swatches.slice(1))
        {
            expect(swatch).not.toBeSelected();
        }
        expect(screen.getByTestId('accent-Silver')).toHaveStyle({ backgroundColor: '#6C757E' });
    });

    it('moves the selection and the app colours when another accent is picked, and back to silver', async () =>
    {
        await renderApp(env);
        await openSettings();
        await pressId('accent-Teal');
        expect(env.settings.current().accent).toBe(AccentPalette.TEAL);
        expect(screen.getByTestId('accent-Teal')).toBeSelected();
        expect(screen.getByTestId('accent-Silver')).not.toBeSelected();
        // The neutrals are shared by every accent, so the page background stays silver.
        expect(screen.getByTestId('settingsScreen')).toHaveStyle({ backgroundColor: '#F6F7F9' });

        await pressId('accent-Silver');
        expect(env.settings.current().accent).toBe(AccentPalette.SILVER);
        expect(screen.getByTestId('accent-Silver')).toBeSelected();
        expect(screen.getByTestId('accent-Teal')).not.toBeSelected();
    });

    it('switches to the dark silver theme with dark ink on the bright hero', async () =>
    {
        await renderApp(env);
        await openSettings();
        await pressId('theme-dark');
        expect(env.settings.current().themeMode).toBe(ThemeMode.DARK);
        expect(screen.getByTestId('settingsScreen')).toHaveStyle({ backgroundColor: '#121315' });

        await pressId('backButton');
        expect(await screen.findByTestId('homeScreen')).toHaveStyle({ backgroundColor: '#121315' });
        expect(await heroHeadline()).toHaveStyle({ color: SILVER_DARK.onPrimary });

        await openSettings();
        await pressId('theme-light');
        expect(screen.getByTestId('settingsScreen')).toHaveStyle({ backgroundColor: '#F6F7F9' });
        await pressId('backButton');
        expect(await heroHeadline()).toHaveStyle({ color: '#FFFFFF' });
    });

    it('starts in the theme saved from a previous session', async () =>
    {
        await env.settings.setThemeMode(ThemeMode.DARK);
        await env.settings.setAccent(AccentPalette.ROSE);
        await renderApp(env);
        expect(await screen.findByTestId('homeScreen')).toHaveStyle({ backgroundColor: '#121315' });
        expect(await heroHeadline()).toHaveStyle({ color: accentScheme(AccentPalette.ROSE, true).onPrimary });
    });

    it('marks the selected tab with the darkened silver label', async () =>
    {
        const nav = navigationBarColors(SILVER_LIGHT);
        await renderApp(env);
        await screen.findByTestId('homeScreen');
        await pressTab('Exercises');
        await screen.findByTestId('exerciseList', {}, { timeout: 3000 });
        // Paper draws an active and an inactive copy of each label and cross-fades them; the active copy carries the selected colour.
        const labelColors = (tab : string) : unknown[] => within(screen.getByTestId(`tab-${tab}`)).getAllByText(tab).map((label) => StyleSheet.flatten(label.props.style)?.color);
        expect(labelColors('Exercises')).toEqual(expect.arrayContaining([nav.selectedLabel, SILVER_LIGHT.onSurfaceVariant]));
        expect(nav.selectedLabel).toBe(SILVER_LIGHT.onSecondaryContainer);
        expect(nav.selectedLabel).not.toBe(SILVER_LIGHT.secondary);
    });

    it('carries the silver neutrals onto every tab', async () =>
    {
        await renderApp(env);
        await screen.findByTestId('homeScreen');
        const tabs = [['Exercises', 'exerciseList'], ['Routines', 'routineList'], ['Schedules', 'scheduleList'], ['Progress', 'progressScreen']] as const;
        for (const [tab, testID] of tabs)
        {
            await pressTab(tab);
            expect(await screen.findByTestId(testID, {}, { timeout: 3000 })).toHaveStyle({ backgroundColor: SILVER_LIGHT.background });
        }
    });
});
