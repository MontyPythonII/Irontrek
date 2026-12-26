import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { ScrollView, StyleSheet, ViewStyle } from 'react-native';
import type { TestInstance } from 'test-renderer';
import * as ShareCodec from '../../data/share/ShareCodec';
import { DayState } from '../../domain/logic/DayStatus';
import * as Formatters from '../../domain/logic/Formatters';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { MemoryKeyValueStore, SettingsRepository, ThemeMode } from '../../data/settings/SettingsRepository';
import { pressId, pressTab, renderApp, typeInto } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';
import { statusBadgeColors } from '../components/Common';
import { buildAppTheme } from '../theme/AppTheme';
import { contrastRatio } from '../theme/ColorMath';

// A Monday, so DayIndex 1 is "today".
const today : LocalDate = LocalDate.of(2026, 10, 5);
const WAIT = { timeout: 3000 };

let env : TestEnvironment;

// Paper animates tab switches, dialogs, radios and outlined labels on real timers. A tab screen ignores presses until its switch finishes, and frames landing outside act surface as warnings after the test has asserted.
async function settleAnimations() : Promise<void>
{
    await act(async () =>
    {
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });
}

// The scrolling container an element sits in, or null when it is pinned outside any.
function scrollerOf(element : TestInstance) : TestInstance | null
{
    for (let node = element.parent; node != null; node = node.parent)
    {
        if (node.type === 'RCTScrollView')
        {
            return node;
        }
    }
    return null;
}

// True when the element is somewhere inside a scrolling container, where it can be off screen.
function insideScroller(element : TestInstance) : boolean
{
    return scrollerOf(element) != null;
}

async function saveExercise(name : string) : Promise<Exercise>
{
    const id = await env.repository.saveExercise(Exercise.uniform({ name, sets: 3, value: 8, weight: 100 }));
    return (await env.repository.getExercise(id)) as Exercise;
}

async function saveRoutine(name : string, ...exercises : Exercise[]) : Promise<Routine>
{
    const id = await env.repository.saveRoutine(new Routine({ name, slots: exercises.map((exercise) => RoutineSlot.single(exercise)) }));
    return (await env.repository.getRoutine(id)) as Routine;
}

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
});

afterEach(() =>
{
    jest.restoreAllMocks();
    env.executor.close();
});

describe('Home', () =>
{
    // H2: a routine whose exercises were all deleted used to start and land on the "Nothing to train" dead end.
    it('does not offer to start a routine that has no exercises left', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', squat);
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[], [legs], [], [], [], [], []] }));
        await env.repository.setActiveSchedule(scheduleId);
        await env.repository.deleteExercise(squat.id);

        await renderApp(env);
        const hero = await screen.findByTestId(`heroButton-${legs.id}`, {}, WAIT);
        expect(hero.props.accessibilityState.disabled).toBe(true);
        await pressId(`heroButton-${legs.id}`);
        await pressId(`quickStart-${legs.id}`);
        await settleAnimations();
        expect(screen.queryByTestId('workoutScreen')).toBeNull();
        expect(screen.getByText('No exercises yet')).toBeTruthy();
    });
});

describe('Import screen', () =>
{
    // X5: the outcome is added under the Import button, which is at the bottom edge of the screen behind a schedule's preview, so it used to appear out of sight.
    it('follows the outcome of an import down the page, and nothing else', async () =>
    {
        const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd');
        const code = ShareCodec.encodeRoutine(new Routine({ name: 'Legs', slots: [RoutineSlot.single(Exercise.uniform({ name: 'Squat', sets: 3, value: 8, weight: 100 }))] }));
        await renderApp(env);
        await pressTab('Schedules');
        await settleAnimations();
        await pressId('importAction');
        await typeInto('shareCodeInput', code);
        const page = scrollerOf(await screen.findByTestId('importButton', {}, WAIT)) as TestInstance;

        // The preview appearing is not an outcome, so the page stays where the user put it.
        await fireEvent(page, 'contentSizeChange', 380, 900);
        expect(scrollToEnd).not.toHaveBeenCalled();

        await pressId('importButton');
        await screen.findByTestId('doneButton', {}, WAIT);
        await fireEvent(page, 'contentSizeChange', 380, 1000);
        expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
        await settleAnimations();
    });
});

describe('Hero card', () =>
{
    // C2: the gradient was sized by percentage, and on a device it kept its first size when the card grew, leaving the bottom of the card unpainted.
    it('draws its gradient at the size the card was last measured at', async () =>
    {
        const legs = await saveRoutine('Legs', await saveExercise('Squat'));
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[], [legs], [], [], [], [], []] }));
        await env.repository.setActiveSchedule(scheduleId);

        await renderApp(env);
        const hero = await screen.findByTestId(`todayRoutine-${legs.id}`, {}, WAIT);
        expect(hero).toHaveStyle({ backgroundColor: buildAppTheme(env.settings.current(), false, null).colors.primary });

        await fireEvent(hero, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 380, height: 420 } } });
        expect(within(hero).getByTestId('heroGradient').props).toMatchObject({ bbWidth: 380, bbHeight: 420 });

        await fireEvent(hero, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 380, height: 468 } } });
        expect(within(hero).getByTestId('heroGradient').props).toMatchObject({ bbWidth: 380, bbHeight: 468 });
    });
});

describe('Routine editor picker', () =>
{
    // R1: Paper keeps a radio button touchable without a handler, so a tap on the circle selected nothing and "Add" stayed disabled.
    it('selects an alternative when the radio button itself is tapped', async () =>
    {
        const bench = await saveExercise('Bench');
        await saveExercise('Dips');
        await saveRoutine('Push', bench);

        await renderApp(env);
        await pressTab('Routines');
        await settleAnimations();
        await pressId('routineCard-Push');
        await pressId('addAlternative-1');
        expect((await screen.findByTestId('pickerConfirm', {}, WAIT)).props.accessibilityState.disabled).toBe(true);
        await pressId('pickRadio-Dips');
        await waitFor(() => expect(screen.getByTestId('pickerConfirm').props.accessibilityState.disabled).toBe(false), WAIT);
        await pressId('pickerConfirm');
        expect(await screen.findByTestId('choice-Dips', {}, WAIT)).toBeTruthy();
        await settleAnimations();
    });
});

describe('Dialogs', () =>
{
    // C1: the buttons reached Paper inside a fragment, so Paper styled the fragment instead of them, and React complained each time an open dialog redrew.
    it('lays out dialog buttons the way Paper intends and logs nothing when a dialog redraws', async () =>
    {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        await saveRoutine('Push', await saveExercise('Bench'));
        await renderApp(env);
        await pressTab('Routines');
        await settleAnimations();
        await pressId('startRoutine-Push');
        await pressId('slot1-start');
        await pressId('slot1-rest');
        await typeInto('durationSeconds', '45');
        await typeInto('durationMinutes', '1');
        const containerStyle = (testID : string) : ViewStyle => StyleSheet.flatten(screen.getByTestId(`${testID}-container`).props.style) as ViewStyle;
        expect(containerStyle('durationCancel')).toMatchObject({ minWidth: 'auto', marginRight: 8 });
        expect(containerStyle('durationSave')).toMatchObject({ minWidth: 'auto', marginRight: 0 });
        expect(errors.mock.calls.filter((call) => String(call[0]).includes('React.Fragment'))).toEqual([]);
        await settleAnimations();
    });
});

describe('Exercise editor', () =>
{
    // E3: the rows hidden by a smaller count are kept and come back.
    it('shows as many set rows as the count and brings hidden rows back', async () =>
    {
        const id = await env.repository.saveExercise(new Exercise({ name: 'Pyramid', uniformSets: false, sets: [new ExerciseSet(10, 100), new ExerciseSet(8, 110), new ExerciseSet(6, 120)] }));
        expect(id).toBeGreaterThan(0);

        await renderApp(env);
        await pressTab('Exercises');
        await settleAnimations();
        await pressId('exerciseCard-Pyramid');
        expect((await screen.findByTestId('set3-value', {}, WAIT)).props.value).toBe('6');
        await typeInto('setCount', '1');
        await waitFor(() => expect(screen.queryByTestId('set2-value')).toBeNull(), WAIT);
        await typeInto('setCount', '3');
        expect((await screen.findByTestId('set3-value', {}, WAIT)).props.value).toBe('6');
        await settleAnimations();
    });
});

describe('Failed actions', () =>
{
    // X2: the promise used to be discarded, so a failure closed the dialog and said nothing.
    it('says so when an exercise cannot be deleted', async () =>
    {
        await saveExercise('Squat');
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        jest.spyOn(env.repository, 'deleteExercise').mockRejectedValue(new Error('disk full'));

        await renderApp(env);
        await pressTab('Exercises');
        await settleAnimations();
        await pressId('exerciseMenu-Squat');
        await pressId('menuDelete');
        await pressId('confirmButton');
        expect(await screen.findByText('Squat could not be deleted.', {}, WAIT)).toBeTruthy();
        expect(screen.getByTestId('exerciseCard-Squat')).toBeTruthy();
        await settleAnimations();
    });

    // S11: removing the exercises nothing else uses also removes their logged sessions.
    it('warns that deleting a schedule with its contents also deletes history', async () =>
    {
        const legs = await saveRoutine('Legs', await saveExercise('Squat'));
        await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[], [legs], [], [], [], [], []] }));

        await renderApp(env);
        await pressTab('Schedules');
        await settleAnimations();
        await pressId('scheduleMenu-Plan');
        await pressId('menuDelete');
        expect((await screen.findByTestId('deleteScheduleMessage', {}, WAIT)).props.children).toMatch(/workout history/);
        await settleAnimations();
    });
});

describe('Validation messages', () =>
{
    // X4: each editor showed its message as the last thing in the form, which is below the fold when Save is tapped in the app bar.
    it.each([
        { tab: 'Exercises', fab: 'newExerciseFab', field: 'exerciseName', message: 'Give the exercise a name.' },
        { tab: 'Routines', fab: 'newRoutineFab', field: 'routineName', message: 'Give the routine a name.' },
        { tab: 'Schedules', fab: 'newScheduleFab', field: 'scheduleName', message: 'Give the schedule a name.' }
    ] as const)('are pinned outside the scrolling form in the $tab editor', async ({ tab, fab, field, message }) =>
    {
        await renderApp(env);
        await pressTab(tab);
        await settleAnimations();
        await pressId(fab);
        const nameField = await screen.findByTestId(field, {}, WAIT);
        await pressId('saveAction');

        const shown = await screen.findByTestId('errorMessage', {}, WAIT);
        expect(shown.props.children).toBe(message);
        expect(insideScroller(nameField)).toBe(true);
        expect(insideScroller(shown)).toBe(false);

        await typeInto(field, 'Named');
        await waitFor(() => expect(screen.queryByTestId('errorMessage')).toBeNull(), WAIT);
        await settleAnimations();
    });
});

describe('Schedule editor', () =>
{
    // T2: under a date override a new schedule began on the device's date, a different day from the app's "today".
    it('starts a new schedule on the app\'s date', async () =>
    {
        await renderApp(env);
        await pressTab('Schedules');
        await settleAnimations();
        await pressId('newScheduleFab');
        const startRow = await screen.findByTestId('startDateRow', {}, WAIT);
        expect(within(startRow).getByText(Formatters.fullDate(today))).toBeTruthy();
        await settleAnimations();
    });
});

describe('Status badges', () =>
{
    // P6: the status colour on its own container tint was 3.0:1 for "Partial" in the light theme.
    it('keep their text readable on the badge tint in both themes', async () =>
    {
        const light = await SettingsRepository.load(new MemoryKeyValueStore());
        await light.setThemeMode(ThemeMode.LIGHT);
        const dark = await SettingsRepository.load(new MemoryKeyValueStore());
        await dark.setThemeMode(ThemeMode.DARK);
        for (const settings of [light, dark])
        {
            const theme = buildAppTheme(settings.current(), false, null);
            for (const state of [DayState.COMPLETED, DayState.PARTIAL, DayState.SKIPPED, DayState.UPCOMING, DayState.NOT_DONE])
            {
                const [text, background] = statusBadgeColors(state, theme);
                expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });
});
