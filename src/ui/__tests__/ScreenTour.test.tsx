import { screen, within } from '@testing-library/react-native';
import * as SampleData from '../../data/sample/SampleData';
import { AccentPalette, ThemeMode } from '../../data/settings/SettingsRepository';
import { LocalDate } from '../../domain/model/LocalDate';
import { pressId, pressTab, renderApp } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';
import { accentScheme, heroContentColor } from '../theme/AppPalette';

// A Monday, so the sample plan has a routine scheduled.
const today : LocalDate = LocalDate.of(2026, 10, 5);
const WAIT = { timeout: 3000 };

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

async function expectScreen(testID : string, background : string) : Promise<void>
{
    const root = await screen.findByTestId(testID, {}, WAIT);
    expect({ testID, root: root != null }).toEqual({ testID, root: true });
    expect(root).toHaveStyle({ backgroundColor: background });
}

// Runs part of Upper Body: one exercise logged with a skipped set, one exercise skipped, then finished early.
async function logPartialUpperBody() : Promise<void>
{
    await pressTab('Routines');
    await pressId('startRoutine-Upper Body');
    await screen.findByTestId('workoutScreen', {}, WAIT);
    expect(await screen.findByText('0 of 4 exercises done', {}, WAIT)).toBeTruthy();
    await pressId('slot1-start');
    await pressId('s1set1-done');
    expect(await screen.findByTestId('restChip', {}, WAIT)).toBeTruthy();
    await pressId('skipRest');
    expect(screen.queryByTestId('restChip')).toBeNull();
    await pressId('s1set2-skip');
    await pressId('s1set3-done');
    await pressId('skipRest');
    await pressId('s1set4-done');
    await pressId('slot1-complete');
    expect(await screen.findByTestId('slot1-done', {}, WAIT)).toBeTruthy();
    expect(await screen.findByText('1 of 4 exercises done', {}, WAIT)).toBeTruthy();
    await pressId('slot2-skip');
    expect(await screen.findByTestId('slot2-skipped', {}, WAIT)).toBeTruthy();
    await pressId('finishWorkout');
    expect(await screen.findByText('Finish early?', {}, WAIT)).toBeTruthy();
    await pressId('confirmButton');
    await screen.findByTestId('routineCard-Upper Body', {}, WAIT);
}

describe.each([
    ['light', ThemeMode.LIGHT, false],
    ['dark', ThemeMode.DARK, true]
] as const)('Every screen in the %s silver theme', (_label, mode, dark) =>
{
    const scheme = accentScheme(AccentPalette.SILVER, dark);

    beforeEach(async () =>
    {
        await env.settings.setThemeMode(mode);
    });

    it('opens each tab and pushed screen on the silver background', async () =>
    {
        await renderApp(env);
        await expectScreen('homeScreen', scheme.background);

        await pressId('todayLogButton');
        await expectScreen('dayDetailScreen', scheme.background);
        await pressId('backButton');

        await pressId('settingsButton');
        await expectScreen('settingsScreen', scheme.background);
        await pressId('backButton');

        await pressTab('Exercises');
        await expectScreen('exerciseList', scheme.background);
        await pressId('exerciseCard-Barbell Back Squat');
        await expectScreen('exerciseEditor', scheme.background);
        expect(screen.getByTestId('exerciseName').props.value).toBe('Barbell Back Squat');
        await pressId('backButton');
        await pressId('newExerciseFab');
        await expectScreen('exerciseEditor', scheme.background);
        expect(await screen.findByText('New exercise', {}, WAIT)).toBeTruthy();
        await pressId('backButton');

        await pressTab('Routines');
        await expectScreen('routineList', scheme.background);
        await pressId('routineCard-Push Day');
        await expectScreen('routineEditor', scheme.background);
        expect(screen.getByTestId('routineName').props.value).toBe('Push Day');
        await pressId('backButton');
        await pressId('routineMenu-Push Day');
        await pressId('menuShare');
        await expectScreen('shareScreen', scheme.background);
        expect(await screen.findByText('5 exercises · 17 sets', {}, WAIT)).toBeTruthy();
        await pressId('backButton');

        await pressTab('Schedules');
        await expectScreen('scheduleList', scheme.background);
        await pressId('scheduleCard-Hypertrophy Block A');
        await expectScreen('scheduleEditor', scheme.background);
        expect(screen.getByTestId('scheduleName').props.value).toBe('Hypertrophy Block A');
        await pressId('backButton');
        await pressId('importAction');
        await expectScreen('importScreen', scheme.background);
        await pressId('backButton');

        await pressTab('Progress');
        await expectScreen('progressScreen', scheme.background);
        await pressId('progressTab-Exercises');
        await pressId('progressTab-Insights');
        expect(await screen.findByText('Nothing to show yet', {}, WAIT)).toBeTruthy();
        await pressId('progressTab-Calendar');

        await pressTab('Home');
        await expectScreen('homeScreen', scheme.background);
    });

    it('runs a workout and shows its progress on the silver hero', async () =>
    {
        await renderApp(env);
        await screen.findByTestId('homeScreen', {}, WAIT);
        await logPartialUpperBody();

        await pressTab('Home');
        await pressId('todayLogButton');
        await expectScreen('dayDetailScreen', scheme.background);
        expect(await screen.findByText('Dumbbell Bench Press', {}, WAIT)).toBeTruthy();
        expect(await screen.findByText('3/4 sets', {}, WAIT)).toBeTruthy();
        await pressId('backButton');

        await pressTab('Progress');
        await pressId('progressTab-Exercises');
        await pressId('progressCard-Dumbbell Bench Press');
        await expectScreen('exerciseProgressScreen', scheme.background);
        const summary = await screen.findByTestId('progressSummary', {}, WAIT);
        expect(within(summary).getByText('ESTIMATED 1RM')).toBeTruthy();
        expect(screen.getByTestId('summaryHeadline')).toHaveStyle({ color: heroContentColor(scheme, dark) });
    });
});
