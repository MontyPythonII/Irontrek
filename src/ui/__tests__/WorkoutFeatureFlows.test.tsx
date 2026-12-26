import { act, screen, waitFor, within } from '@testing-library/react-native';
import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { ExerciseMetric } from '../../domain/model/Units';
import { pressId, pressTab, renderApp, typeInto } from '../../testSupport/RenderApp';
import { createTestEnvironment, flush, TestEnvironment } from '../../testSupport/TestDatabase';

// A Monday.
const today : LocalDate = LocalDate.of(2026, 10, 5);
const WAIT = { timeout: 3000 };

// These flows cross several screens, each with animations that are waited out on real timers, and one waits for the workout clock to move. Alone they take two to four seconds, which is over Jest's five-second default once the whole suite runs in parallel.
const FLOW_TIMEOUT_MILLIS : number = 30_000;
jest.setTimeout(FLOW_TIMEOUT_MILLIS);

let env : TestEnvironment;

// Paper animates tab switches, dialogs, menus and outlined labels on real timers. A tab screen ignores presses until its switch finishes, and frames landing outside act surface as warnings after the test has asserted.
async function settleAnimations() : Promise<void>
{
    await act(async () =>
    {
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });
}

async function saveExercise(name : string, metric : ExerciseMetric = ExerciseMetric.REPS, sets : number = 1) : Promise<Exercise>
{
    const timed = metric === ExerciseMetric.TIME;
    const id = await env.repository.saveExercise(Exercise.uniform({ name, sets, value: timed ? 30 : 10, weight: timed ? 0 : 50, metric }));
    return (await env.repository.getExercise(id)) as Exercise;
}

async function saveRoutine(name : string, ...slots : Exercise[][]) : Promise<Routine>
{
    const id = await env.repository.saveRoutine(new Routine({ name, slots: slots.map((options) => new RoutineSlot(options)) }));
    return (await env.repository.getRoutine(id)) as Routine;
}

async function openRoutines() : Promise<void>
{
    await renderApp(env);
    await pressTab('Routines');
    await settleAnimations();
}

function textOf(testID : string) : string
{
    return screen.getByTestId(testID).props.children as string;
}

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
});

afterEach(async () =>
{
    // Leaving a workout writes its stopped clocks to the session, so the database stays open until that has landed.
    await flush();
    env.executor.close();
});

describe('Workout clock', () =>
{
    it('shows how long the workout has been going at the top and keeps the times in the day\'s log', async () =>
    {
        await saveRoutine('Arms', [await saveExercise('Curl')]);
        await openRoutines();
        await pressId('startRoutine-Arms');
        expect((await screen.findByTestId('workoutElapsedValue', {}, WAIT)).props.children).toMatch(/^0:0\d$/);
        await waitFor(() => expect(textOf('workoutElapsedValue')).not.toBe('0:00'), { timeout: 4000 });
        expect(screen.getByLabelText(/^Workout time \d+:\d\d$/)).toBeTruthy();

        await pressId('slot1-start');
        await pressId('s1set1-done');
        await pressId('slot1-complete');
        expect((await screen.findByTestId('slot1-timing', {}, WAIT)).props.children).toMatch(/^Took \d+:\d\d$/);
        await pressId('finishWorkout');
        await waitFor(async () => expect(await env.repository.getCompletionsForDate(today)).toHaveLength(1), WAIT);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect(completion.startedAt).not.toBeNull();
        expect(completion.durationSeconds).toBeGreaterThanOrEqual(1);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.startedAt).not.toBeNull();
        expect(logged.sets[0].completedAt).not.toBeNull();

        await settleAnimations();
        await pressTab('Home');
        await settleAnimations();
        await pressId('todayLogButton');
        expect((await screen.findByTestId('routineTimes-Arms', {}, WAIT)).props.children).toMatch(/^\d+:\d\d [AP]M – \d+:\d\d [AP]M · \d+:\d\d$/);
        expect(textOf('loggedTiming-Curl')).toMatch(/^\d+:\d\d [AP]M · took \d+:\d\d$/);
        await settleAnimations();
    });
});

describe('Timed sets', () =>
{
    it('asks how long the set really went before logging it, and logs the answer', async () =>
    {
        await saveRoutine('Core', [await saveExercise('Plank', ExerciseMetric.TIME, 2)]);
        await openRoutines();
        await pressId('startRoutine-Core');
        await pressId('slot1-start');
        await pressId('s1set1-done');
        expect(await screen.findByText('How long did you go?', {}, WAIT)).toBeTruthy();
        expect(screen.getByText('Plank, set 1. Enter the time you actually did and that is what gets logged.')).toBeTruthy();
        expect(screen.getByTestId('durationSeconds').props.value).toBe('30');
        expect(screen.queryByTestId('s1set1-performed')).toBeNull();
        await typeInto('durationSeconds', '25');
        await pressId('durationSave');
        expect((await screen.findByTestId('s1set1-performed', {}, WAIT)).props.children).toBe('25s');
        await waitFor(() => expect(screen.queryByTestId('durationDialog')).toBeNull(), WAIT);

        // "Not done" leaves the set open instead of logging it.
        await pressId('s1set2-done');
        expect(await screen.findByText('Not done', {}, WAIT)).toBeTruthy();
        await pressId('durationCancel');
        await waitFor(() => expect(screen.queryByTestId('durationDialog')).toBeNull(), WAIT);
        expect(screen.getByTestId('s1set2-done')).toBeTruthy();
        expect(screen.queryByTestId('s1set2-performed')).toBeNull();

        // Editing a logged set asks again, starting from what was logged.
        await pressId('s1set1-edit');
        await waitFor(() => expect(screen.getByTestId('durationSeconds').props.value).toBe('25'), WAIT);
        await typeInto('durationMinutes', '1');
        await pressId('durationSave');
        await waitFor(() => expect(textOf('s1set1-performed')).toBe('1:25'), WAIT);

        await pressId('s1set2-done');
        await screen.findByTestId('durationDialog', {}, WAIT);
        await pressId('durationSave');
        await waitFor(() => expect(screen.queryByTestId('durationDialog')).toBeNull(), WAIT);
        await pressId('slot1-complete');
        await waitFor(async () => expect((await env.repository.getAllProgress()).flatMap((entry) => entry.sets.map((set) => set.value))).toEqual([85, 30]), WAIT);
        await settleAnimations();
    });

    it('will not save an answer of no time at all', async () =>
    {
        await saveRoutine('Core', [await saveExercise('Plank', ExerciseMetric.TIME)]);
        await openRoutines();
        await pressId('startRoutine-Core');
        await pressId('slot1-start');
        await pressId('s1set1-done');
        await typeInto('durationSeconds', '');
        await waitFor(() => expect(screen.getByTestId('durationSave').props.accessibilityState.disabled).toBe(true), WAIT);
        await typeInto('durationSeconds', '40');
        await waitFor(() => expect(screen.getByTestId('durationSave').props.accessibilityState.disabled).toBe(false), WAIT);
        await settleAnimations();
    });
});

describe('Alternative exercises', () =>
{
    it('shows the chosen exercise with a menu to switch, and opens on the one done last time', async () =>
    {
        const routine = await saveRoutine('Calves', [await saveExercise('Dumbbell calf raise'), await saveExercise('Machine calf raise')]);
        await openRoutines();
        await pressId('startRoutine-Calves');
        expect(within(await screen.findByTestId('slot1-card', {}, WAIT)).getByText('Dumbbell calf raise')).toBeTruthy();
        expect(textOf('slot1-alternatives')).toBe('or Machine calf raise');

        await pressId('slot1-switch');
        await pressId('slot1-option-Machine calf raise');
        await waitFor(() => expect(textOf('slot1-alternatives')).toBe('or Dumbbell calf raise'), WAIT);
        expect(within(screen.getByTestId('slot1-card')).getByText('Machine calf raise')).toBeTruthy();
        await settleAnimations();

        // The menu is still there once the exercise is started, and goes once a set is logged: the sets belong to the exercise they were done on.
        await pressId('slot1-start');
        expect(await screen.findByTestId('slot1-switch', {}, WAIT)).toBeTruthy();
        await pressId('s1set1-done');
        await waitFor(() => expect(screen.queryByTestId('slot1-switch')).toBeNull(), WAIT);
        await pressId('slot1-complete');
        await pressId('finishWorkout');
        await waitFor(async () => expect(((await env.repository.getRoutine(routine.id)) as Routine).slots[0].primary.name).toBe('Machine calf raise'), WAIT);
        expect((await env.repository.getAllProgress()).map((entry) => entry.exerciseId)).toEqual([routine.slots[0].options[1].id]);
        await settleAnimations();

        await pressId('startRoutine-Calves');
        await waitFor(() => expect(textOf('slot1-alternatives')).toBe('or Dumbbell calf raise'), WAIT);
        expect(within(screen.getByTestId('slot1-card')).getByText('Machine calf raise')).toBeTruthy();
        await settleAnimations();
    });

    it('offers no switch for an exercise without alternatives', async () =>
    {
        await saveRoutine('Arms', [await saveExercise('Curl')]);
        await openRoutines();
        await pressId('startRoutine-Arms');
        await screen.findByTestId('slot1-card', {}, WAIT);
        expect(screen.queryByTestId('slot1-switch')).toBeNull();
        await settleAnimations();
    });

    it('opens on the default from the routine when the choice is not being remembered', async () =>
    {
        await env.settings.setRememberAlternativeChoice(false);
        const routine = await saveRoutine('Calves', [await saveExercise('Dumbbell calf raise'), await saveExercise('Machine calf raise')]);
        await openRoutines();
        await pressId('startRoutine-Calves');
        await pressId('slot1-switch');
        await pressId('slot1-option-Machine calf raise');
        await settleAnimations();
        await pressId('slot1-start');
        await pressId('s1set1-done');
        await pressId('slot1-complete');
        await waitFor(async () => expect(await env.repository.getAllProgress()).toHaveLength(1), WAIT);
        expect(((await env.repository.getRoutine(routine.id)) as Routine).slots[0].primary.name).toBe('Dumbbell calf raise');
        await settleAnimations();
    });
});

describe('Routine editor alternatives', () =>
{
    it('turns two exercises that are already in the routine into alternatives by moving one', async () =>
    {
        const routine = await saveRoutine('Legs', [await saveExercise('Squat')], [await saveExercise('Dumbbell calf raise')], [await saveExercise('Machine calf raise')]);
        await openRoutines();
        await pressId('routineCard-Legs');
        await pressId('addAlternative-2');
        expect((await screen.findByTestId('pickCaption-Machine calf raise', {}, WAIT)).props.children).toBe('In this routine · moves here');
        expect(textOf('pickCaption-Dumbbell calf raise')).toBe('Already a choice here');

        // The slot's own exercise cannot be picked a second time.
        await pressId('pick-Dumbbell calf raise');
        expect(screen.getByTestId('pickerConfirm').props.accessibilityState.disabled).toBe(true);
        await pressId('pick-Machine calf raise');
        await waitFor(() => expect(screen.getByTestId('pickerConfirm').props.accessibilityState.disabled).toBe(false), WAIT);
        await pressId('pickerConfirm');
        expect(await screen.findByTestId('choice-Machine calf raise', {}, WAIT)).toBeTruthy();
        await waitFor(() => expect(screen.queryByTestId('slot-3')).toBeNull(), WAIT);
        expect(textOf('choicesHint-2')).toBe('Choices · the selected one shows first. It changes to whichever you did last.');

        await pressId('saveAction');
        await waitFor(async () => expect(((await env.repository.getRoutine(routine.id)) as Routine).slots.map((slot) => slot.options.map((option) => option.name)))
            .toEqual([['Squat'], ['Dumbbell calf raise', 'Machine calf raise']]), WAIT);
        await settleAnimations();
    });

    it('still refuses an exercise the routine already uses when adding new ones', async () =>
    {
        await saveRoutine('Legs', [await saveExercise('Squat')]);
        await saveExercise('Lunge');
        await openRoutines();
        await pressId('routineCard-Legs');
        await pressId('addExercises');
        expect((await screen.findByTestId('pickCaption-Squat', {}, WAIT)).props.children).toBe('Already in this routine');
        expect(textOf('pickCaption-Lunge')).toBe('1 sets × 10 · 50 lbs');
        await pressId('pick-Squat');
        expect(screen.getByTestId('pickerConfirm').props.accessibilityState.disabled).toBe(true);
        await settleAnimations();
    });
});
