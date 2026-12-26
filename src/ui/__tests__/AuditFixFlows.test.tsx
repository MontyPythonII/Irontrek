import { act, screen, waitFor } from '@testing-library/react-native';
import { DayState } from '../../domain/logic/DayStatus';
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
