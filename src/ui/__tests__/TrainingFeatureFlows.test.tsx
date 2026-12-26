import { act, screen, waitFor, within } from '@testing-library/react-native';
import { Exercise, ExerciseSet, UniformExerciseInit } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry } from '../../domain/model/Tracking';
import { CompletionStatus } from '../../domain/model/Units';
import { pressId, pressTab, renderApp, typeInto } from '../../testSupport/RenderApp';
import { createTestEnvironment, flush, TestEnvironment } from '../../testSupport/TestDatabase';

// A Wednesday, so its week (Sunday to Saturday) has days on both sides of it.
const today : LocalDate = LocalDate.of(2026, 10, 7);
const WAIT = { timeout: 3000 };
const MINUTE : number = 60_000;
const HOUR : number = 60 * MINUTE;

// These flows cross several screens, each with animations that are waited out on real timers. Alone they take two to four seconds, which is over Jest's five-second default once the whole suite runs in parallel.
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

async function saveExercise(name : string, options : Partial<UniformExerciseInit> = {}) : Promise<Exercise>
{
    const id = await env.repository.saveExercise(Exercise.uniform({ name, sets: 2, value: 10, weight: 50, ...options }));
    return (await env.repository.getExercise(id)) as Exercise;
}

// Each argument is one step of the routine: a single exercise, or several that are linked into a superset.
async function saveRoutine(name : string, ...blocks : Exercise[][]) : Promise<Routine>
{
    const slots = blocks.flatMap((block, index) => block.map((exercise) => new RoutineSlot([exercise], 0, block.length > 1 ? index + 1 : 0)));
    const id = await env.repository.saveRoutine(new Routine({ name, slots }));
    return (await env.repository.getRoutine(id)) as Routine;
}

async function finish(routine : Routine, date : LocalDate, durationSeconds : number) : Promise<void>
{
    await env.repository.recordCompletion(date, null, routine.id, routine.name, CompletionStatus.COMPLETED, { startedAt: date.toEpochMillisAtStartOfDay() + 18 * HOUR, durationSeconds });
}

// A logged session of an exercise. Sets given a time make it a timed session, started a minute before its first set.
function logged(exercise : Exercise, routine : Routine | null, date : LocalDate, sets : ExerciseSet[]) : ProgressEntry
{
    const times = sets.map((set) => set.completedAt).filter((time) : time is number => time != null);
    const startedAt = times.length === 0 ? null : Math.min(...times) - MINUTE;
    return new ProgressEntry({
        exerciseId: exercise.id,
        routineId: routine?.id ?? null,
        scheduleId: null,
        date,
        completedAt: times.length === 0 ? date.toEpochMillisAtStartOfDay() + 19 * HOUR : Math.max(...times),
        metric: exercise.metric,
        weightUnit: exercise.weightUnit,
        distanceUnit: exercise.distanceUnit,
        sets,
        startedAt,
        durationSeconds: startedAt == null ? null : Math.round((Math.max(...times) - startedAt) / 1000)
    });
}

// Points Date.now() at a chosen moment and lets it run on in real time from there, so a workout's times land on the day the tests call today. skip() jumps it ahead, which is how a long break is taken without waiting for one.
function runClockFrom(moment : number) : { skip : (millis : number) => void }
{
    const realNow = Date.now;
    const offset = moment - realNow();
    let skipped = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + offset + skipped);
    return {
        skip: (millis : number) : void =>
        {
            skipped += millis;
        }
    };
}

async function openTab(tab : 'Exercises' | 'Routines' | 'Progress') : Promise<void>
{
    await renderApp(env);
    await pressTab(tab);
    await settleAnimations();
}

function textOf(testID : string) : string
{
    return screen.getByTestId(testID).props.children as string;
}

function valueOf(testID : string) : string
{
    return screen.getByTestId(testID).props.value as string;
}

function isChecked(testID : string) : boolean
{
    return screen.getByTestId(testID).props.accessibilityState?.checked === true;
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
    jest.restoreAllMocks();
});

describe('Exercise editor', () =>
{
    async function openNewExercise() : Promise<void>
    {
        await openTab('Exercises');
        await pressId('newExerciseFab');
        await screen.findByTestId('exerciseName', {}, WAIT);
    }

    it('saves muscle groups, the bodyweight option and a warm-up set with a new exercise', async () =>
    {
        await openNewExercise();
        await typeInto('exerciseName', 'Weighted Pull-up');
        await pressId('muscle-biceps');
        await pressId('muscle-back');
        await waitFor(() => expect(isChecked('muscle-back')).toBe(true), WAIT);
        expect([isChecked('muscle-biceps'), isChecked('muscle-chest')]).toEqual([true, false]);

        await typeInto('uniform-value', '8');
        expect(screen.getByTestId('suggestWarmups')).toBeTruthy();
        await pressId('bodyweightToggle');
        await waitFor(() => expect(isChecked('bodyweightToggle')).toBe(true), WAIT);
        // Warm-ups cannot be worked out from a body weight that is never entered.
        expect(screen.queryByTestId('suggestWarmups')).toBeNull();
        await typeInto('uniform-weight', '25');
        await pressId('addWarmup');
        await typeInto('warmup1-value', '5');
        await pressId('saveAction');

        await waitFor(async () => expect(await env.repository.getAllExercises()).toHaveLength(1), WAIT);
        const [saved] = await env.repository.getAllExercises();
        expect([saved.name, saved.bodyweight, saved.barExercise]).toEqual(['Weighted Pull-up', true, false]);
        expect(saved.muscleGroups).toEqual([MuscleGroup.BACK, MuscleGroup.BICEPS]);
        expect(saved.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 0, true], [8, 25, false], [8, 25, false], [8, 25, false]]);

        // The library card names the muscles and describes the working sets, with the warm-up counted apart.
        expect((await screen.findByTestId('exerciseMuscles-Weighted Pull-up', {}, WAIT)).props.children).toBe('Back · Biceps');
        const card = within(screen.getByTestId('exerciseCard-Weighted Pull-up'));
        expect(card.getByText('3 sets')).toBeTruthy();
        expect(card.getByText('8 reps')).toBeTruthy();
        expect(card.getByText('BW + 25 lbs')).toBeTruthy();
        expect(card.getByText('1 warm-up')).toBeTruthy();
        await settleAnimations();
    });

    it('suggests warm-up sets from the first working set, and lets one be taken out', async () =>
    {
        await openNewExercise();
        await typeInto('exerciseName', 'Deadlift');
        await pressId('barToggle');
        // There is nothing to work from yet.
        await pressId('suggestWarmups');
        expect((await screen.findByTestId('errorMessage', {}, WAIT)).props.children).toBe('Enter the reps and weight of your first working set, then suggest the warm-ups.');
        await typeInto('uniform-value', '5');
        await typeInto('uniform-weight', '225');
        await waitFor(() => expect(screen.queryByTestId('errorMessage')).toBeNull(), WAIT);
        await pressId('suggestWarmups');
        await screen.findByTestId('warmup3-weight', {}, WAIT);
        expect(['warmup1', 'warmup2', 'warmup3'].map((row) => [valueOf(`${row}-value`), valueOf(`${row}-weight`)])).toEqual([['5', '115'], ['5', '160'], ['3', '190']]);

        await pressId('warmup1-remove');
        await waitFor(() => expect(screen.queryByTestId('warmup3-weight')).toBeNull(), WAIT);
        expect([valueOf('warmup1-weight'), valueOf('warmup2-weight')]).toEqual(['160', '190']);
        await pressId('saveAction');
        await waitFor(async () => expect(await env.repository.getAllExercises()).toHaveLength(1), WAIT);
        const [saved] = await env.repository.getAllExercises();
        expect(saved.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 160, true], [3, 190, true], [5, 225, false], [5, 225, false], [5, 225, false]]);
        expect([saved.setCount, saved.warmupCount, saved.uniformSets]).toEqual([3, 2, true]);
        await settleAnimations();
    });

    it('opens an exercise with its muscle groups, bodyweight option and warm-ups filled in', async () =>
    {
        const id = await env.repository.saveExercise(new Exercise({
            name: 'Dip',
            bodyweight: true,
            muscleGroups: [MuscleGroup.CHEST, MuscleGroup.TRICEPS],
            sets: [new ExerciseSet(5, 0, '', false, null, true), new ExerciseSet(8, 10), new ExerciseSet(8, 10)]
        }));
        await openTab('Exercises');
        await pressId('exerciseCard-Dip');
        await waitFor(() => expect(valueOf('exerciseName')).toBe('Dip'), WAIT);
        expect([isChecked('muscle-chest'), isChecked('muscle-triceps'), isChecked('muscle-back'), isChecked('bodyweightToggle')]).toEqual([true, true, false, true]);
        expect([valueOf('setCount'), valueOf('uniform-value'), valueOf('uniform-weight')]).toEqual(['2', '8', '10']);
        expect([valueOf('warmup1-value'), valueOf('warmup1-weight')]).toEqual(['5', '']);

        // Taking a muscle group off again is one tap.
        await pressId('muscle-triceps');
        await waitFor(() => expect(isChecked('muscle-triceps')).toBe(false), WAIT);
        await pressId('saveAction');
        await waitFor(async () => expect(((await env.repository.getExercise(id)) as Exercise).muscleGroups).toEqual([MuscleGroup.CHEST]), WAIT);
        const saved = (await env.repository.getExercise(id)) as Exercise;
        expect(saved.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 0, true], [8, 10, false], [8, 10, false]]);
        await settleAnimations();
    });
});

describe('Muscle group filters', () =>
{
    async function saveLibrary() : Promise<void>
    {
        await saveExercise('Bench Press', { muscleGroups: [MuscleGroup.CHEST, MuscleGroup.TRICEPS] });
        await saveExercise('Barbell Row', { muscleGroups: [MuscleGroup.BACK] });
        await saveExercise('Plank');
    }

    it('narrows the exercise list to one muscle group', async () =>
    {
        await saveLibrary();
        await openTab('Exercises');
        expect(await screen.findByText('3 EXERCISES', {}, WAIT)).toBeTruthy();
        // Only the groups some exercise carries are offered.
        expect(screen.getByTestId('muscleFilter-chest')).toBeTruthy();
        expect(screen.queryByTestId('muscleFilter-calves')).toBeNull();
        expect(isChecked('muscleFilter-all')).toBe(true);

        await pressId('muscleFilter-back');
        await waitFor(() => expect(screen.queryByTestId('exerciseCard-Bench Press')).toBeNull(), WAIT);
        expect(screen.getByTestId('exerciseCard-Barbell Row')).toBeTruthy();
        expect(screen.queryByTestId('exerciseCard-Plank')).toBeNull();
        expect(screen.getByText('1 OF 3 EXERCISES')).toBeTruthy();
        expect([isChecked('muscleFilter-back'), isChecked('muscleFilter-all')]).toEqual([true, false]);

        // The search narrows what the filter leaves.
        await typeInto('exerciseSearch', 'bench');
        expect(await screen.findByText('Try a different search term or muscle group.', {}, WAIT)).toBeTruthy();
        await typeInto('exerciseSearch', '');

        // Tapping the chosen group again shows everything.
        await pressId('muscleFilter-back');
        await waitFor(() => expect(screen.getByTestId('exerciseCard-Plank')).toBeTruthy(), WAIT);
        expect(screen.getByTestId('exerciseCard-Bench Press')).toBeTruthy();
        await settleAnimations();
    });

    it('shows no filter until an exercise has been tagged', async () =>
    {
        await saveExercise('Plank');
        await openTab('Exercises');
        await screen.findByTestId('exerciseCard-Plank', {}, WAIT);
        expect(screen.queryByTestId('muscleFilter-bar')).toBeNull();
        expect(screen.queryByTestId('exerciseMuscles-Plank')).toBeNull();
        await settleAnimations();
    });

    it('narrows the exercise picker of a routine the same way', async () =>
    {
        await saveLibrary();
        await openTab('Routines');
        await pressId('newRoutineFab');
        await typeInto('routineName', 'Push');
        await pressId('addExercises');
        await screen.findByTestId('pick-Barbell Row', {}, WAIT);
        await pressId('pickerMuscle-triceps');
        await waitFor(() => expect(screen.queryByTestId('pick-Barbell Row')).toBeNull(), WAIT);
        expect(screen.getByTestId('pick-Bench Press')).toBeTruthy();
        await typeInto('pickerSearch', 'row');
        expect(await screen.findByTestId('pickerNoMatches', {}, WAIT)).toBeTruthy();
        await typeInto('pickerSearch', '');
        await pressId('pick-Bench Press');
        await pressId('pickerConfirm');
        expect(await screen.findByTestId('slot-1', {}, WAIT)).toBeTruthy();
        await pressId('saveAction');
        await waitFor(async () => expect((await env.repository.getAllRoutines()).map((routine) => routine.slots.map((slot) => slot.primary.name))).toEqual([['Bench Press']]), WAIT);
        await settleAnimations();
    });
});

describe('Supersets in the routine editor', () =>
{
    async function openLegs() : Promise<Routine>
    {
        const routine = await saveRoutine('Legs', [await saveExercise('Squat')], [await saveExercise('Leg Curl')], [await saveExercise('Calf Raise')]);
        await openTab('Routines');
        await pressId('routineCard-Legs');
        await screen.findByTestId('slot-3', {}, WAIT);
        return routine;
    }

    it('links an exercise with the one below it, grows the block into a circuit and unlinks from the bar', async () =>
    {
        const routine = await openLegs();
        expect(screen.getByTestId('supersetHint')).toBeTruthy();
        expect(screen.queryByTestId('slotBlock-2')).toBeNull();

        await pressId('slotMenu-2');
        await pressId('menuLinkNext');
        expect((await screen.findByTestId('slotBlock-2', {}, WAIT)).props.children).toBe('Superset · 1 of 2');
        expect(textOf('slotBlock-3')).toBe('Superset · 2 of 2');
        expect(screen.getByTestId('linkBar-2')).toBeTruthy();
        expect(screen.queryByTestId('slotBlock-1')).toBeNull();
        expect(screen.queryByTestId('supersetHint')).toBeNull();
        await settleAnimations();

        await pressId('slotMenu-1');
        await pressId('menuLinkNext');
        await waitFor(() => expect(screen.queryByTestId('slotBlock-1')).not.toBeNull(), WAIT);
        expect([1, 2, 3].map((slot) => textOf(`slotBlock-${slot}`))).toEqual(['Circuit · 1 of 3', 'Circuit · 2 of 3', 'Circuit · 3 of 3']);
        await settleAnimations();

        await pressId('unlinkNext-1');
        await waitFor(() => expect(screen.queryByTestId('slotBlock-1')).toBeNull(), WAIT);
        expect(textOf('slotBlock-2')).toBe('Superset · 1 of 2');

        await pressId('saveAction');
        await waitFor(async () => expect(((await env.repository.getRoutine(routine.id)) as Routine).groups).toEqual([0, 1, 1]), WAIT);
        // The library card reads the linked pair as one step.
        expect(await screen.findByText('Squat · Leg Curl + Calf Raise', {}, WAIT)).toBeTruthy();
        expect(within(screen.getByTestId('routineCard-Legs')).getByText('1 superset')).toBeTruthy();
        await settleAnimations();
    });

    it('unlinks from the menu, which has nothing to link the last exercise with', async () =>
    {
        const squat = await saveExercise('Squat');
        const curl = await saveExercise('Leg Curl');
        const routine = await saveRoutine('Legs', [squat, curl]);
        await openTab('Routines');
        await pressId('routineCard-Legs');
        expect((await screen.findByTestId('slotBlock-1', {}, WAIT)).props.children).toBe('Superset · 1 of 2');

        await pressId('slotMenu-2');
        expect((await screen.findByTestId('menuLinkNext', {}, WAIT)).props.accessibilityState.disabled).toBe(true);
        await settleAnimations();
        await pressId('slotMenu-1');
        await pressId('menuUnlinkNext');
        await waitFor(() => expect(screen.queryByTestId('slotBlock-1')).toBeNull(), WAIT);
        expect(screen.queryByTestId('linkBar-1')).toBeNull();
        expect(screen.getByTestId('supersetHint')).toBeTruthy();
        await pressId('saveAction');
        await waitFor(async () => expect(((await env.repository.getRoutine(routine.id)) as Routine).groups).toEqual([0, 0]), WAIT);
        await settleAnimations();
    });
});

describe('Supersets in the workout', () =>
{
    it('starts the linked exercises together and rests once each has done its set', async () =>
    {
        const curl = await saveExercise('Curl', { restSeconds: 60 });
        const raise = await saveExercise('Raise', { restSeconds: 90 });
        await saveRoutine('Arms', [curl, raise]);
        await openTab('Routines');
        await pressId('startRoutine-Arms');
        expect((await screen.findByTestId('slot1-block', {}, WAIT)).props.children).toBe('SUPERSET · 1 OF 2');
        expect(textOf('slot2-block')).toBe('SUPERSET · 2 OF 2');

        await pressId('slot1-start');
        expect(await screen.findByTestId('s2set1-done', {}, WAIT)).toBeTruthy();
        expect(textOf('slot1-blockHint')).toBe('Do one set of each exercise back to back. The rest starts once the round is done.');

        // Half a round is no time to rest.
        await pressId('s1set1-done');
        await screen.findByTestId('s1set1-performed', {}, WAIT);
        expect(screen.queryByTestId('restChip')).toBeNull();
        // The round is done, and the rest is the longer of the two.
        await pressId('s2set1-done');
        expect((await screen.findByTestId('restRemaining', {}, WAIT)).props.children).toMatch(/^1:(30|2\d)$/);
        await pressId('skipRest');
        await waitFor(() => expect(screen.queryByTestId('restChip')).toBeNull(), WAIT);

        // Nothing follows the last round, so there is nothing to rest for.
        await pressId('s2set2-done');
        await pressId('s1set2-done');
        await screen.findByTestId('s1set2-performed', {}, WAIT);
        expect(screen.queryByTestId('restChip')).toBeNull();

        await pressId('slot1-complete');
        await pressId('slot2-complete');
        expect((await screen.findByTestId('slot2-done', {}, WAIT))).toBeTruthy();
        expect(textOf('slot1-block')).toBe('SUPERSET · 1 OF 2');
        await pressId('finishWorkout');
        await waitFor(async () => expect(await env.repository.getCompletionsForDate(today)).toHaveLength(1), WAIT);
        const entries = await env.repository.getAllProgress();
        expect(entries.map((entry) => entry.exerciseId).sort()).toEqual([curl.id, raise.id].sort());
        expect(entries.every((entry) => entry.sets.every((set) => set.completedAt != null))).toBe(true);
        await settleAnimations();
    });
});

describe('Warm-ups and bodyweight in the workout', () =>
{
    it('labels warm-ups apart from the working sets and keeps them out of the set count', async () =>
    {
        const id = await env.repository.saveExercise(new Exercise({
            name: 'Squat',
            sets: [new ExerciseSet(5, 95, '', false, null, true), new ExerciseSet(5, 185), new ExerciseSet(5, 185)]
        }));
        await saveRoutine('Legs', [(await env.repository.getExercise(id)) as Exercise]);
        await openTab('Routines');
        expect(within(await screen.findByTestId('routineCard-Legs', {}, WAIT)).getByText('2 sets')).toBeTruthy();
        await pressId('startRoutine-Legs');
        await pressId('slot1-start');
        expect((await screen.findByTestId('s1set1-label', {}, WAIT)).props.children).toBe('Warm-up 1');
        expect([textOf('s1set2-label'), textOf('s1set3-label')]).toEqual(['Set 1', 'Set 2']);

        await pressId('s1set1-done');
        await pressId('s1set2-done');
        await pressId('s1set3-done');
        await pressId('slot1-complete');
        expect((await screen.findByTestId('slot1-summary', {}, WAIT)).props.children).toBe('1 warm-up · 2 sets × 5 · 185 lbs');
        await pressId('finishWorkout');
        await waitFor(async () => expect(await env.repository.getCompletionsForDate(today)).toHaveLength(1), WAIT);
        const [entry] = await env.repository.getAllProgress();
        expect(entry.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 95, true], [5, 185, false], [5, 185, false]]);

        await settleAnimations();
        await pressTab('Home');
        await settleAnimations();
        await pressId('todayLogButton');
        const card = within(await screen.findByTestId('loggedEntry-Squat', {}, WAIT));
        expect(card.getByText('2 sets')).toBeTruthy();
        expect(card.getByText('Warm-up 1')).toBeTruthy();
        expect(card.getByText('Set 2')).toBeTruthy();
        expect(card.queryByText('Set 3')).toBeNull();
        await settleAnimations();
    });

    it('logs a bodyweight exercise by what was added to the body', async () =>
    {
        const pullUp = await saveExercise('Pull-up', { bodyweight: true, value: 8, weight: 0 });
        await saveRoutine('Back', [pullUp]);
        await openTab('Routines');
        await pressId('startRoutine-Back');
        await pressId('slot1-start');
        expect((await screen.findByTestId('s1set1-weight-helper', {}, WAIT)).props.children).toBe('Added to bodyweight');
        await pressId('s1set1-done');
        expect((await screen.findByTestId('s1set1-performed', {}, WAIT)).props.children).toBe('8 × Bodyweight');
        await typeInto('s1set2-weight', '25');
        await pressId('s1set2-done');
        expect((await screen.findByTestId('s1set2-performed', {}, WAIT)).props.children).toBe('8 × BW + 25 lbs');
        await pressId('slot1-complete');
        expect((await screen.findByTestId('slot1-summary', {}, WAIT)).props.children).toBe('8 × BW · 8 × BW+25');
        await waitFor(async () => expect((await env.repository.getAllProgress()).flatMap((entry) => entry.sets.map((set) => set.weight))).toEqual([0, 25]), WAIT);
        await settleAnimations();
    });
});

describe('Finishing a workout late', () =>
{
    const evening : number = today.toEpochMillisAtStartOfDay() + 18 * HOUR;

    // One set of curls logged at about 6:00 PM, and then the phone is forgotten for forty minutes.
    async function trainThenForget() : Promise<void>
    {
        const clock = runClockFrom(evening);
        await saveRoutine('Arms', [await saveExercise('Curl', { sets: 1 })]);
        await openTab('Routines');
        await pressId('startRoutine-Arms');
        await pressId('slot1-start');
        await pressId('s1set1-done');
        await pressId('slot1-complete');
        await screen.findByTestId('slot1-done', {}, WAIT);
        clock.skip(40 * MINUTE);
        await pressId('finishWorkout');
        await screen.findByTestId('finishCheckDialog', {}, WAIT);
    }

    it('asks when the workout ended, and can end it at the last set', async () =>
    {
        await trainThenForget();
        expect(screen.getByText('When did you finish?')).toBeTruthy();
        expect(textOf('finishCheckMessage')).toBe('Your last set was logged at 6:00 PM, 40 min ago. Did the workout end then, or is it ending now?');
        expect(await env.repository.getCompletionsForDate(today)).toHaveLength(0);
        await pressId('finishAtLastSet');
        await waitFor(async () => expect(await env.repository.getCompletionsForDate(today)).toHaveLength(1), WAIT);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect(completion.status).toBe(CompletionStatus.COMPLETED);
        expect(completion.completedAt - evening).toBeLessThan(MINUTE);
        expect(completion.durationSeconds).toBeLessThan(60);
        await settleAnimations();
    });

    it('ends it now when that is the answer', async () =>
    {
        await trainThenForget();
        await pressId('finishNow');
        await waitFor(async () => expect(await env.repository.getCompletionsForDate(today)).toHaveLength(1), WAIT);
        const [completion] = await env.repository.getCompletionsForDate(today);
        // The end itself is stamped by the repository's own clock, which these tests do not move. The length is the workout's, and it kept counting while the phone lay forgotten.
        expect((completion.startedAt as number) - evening).toBeLessThan(MINUTE);
        expect(completion.durationSeconds).toBeGreaterThanOrEqual(40 * 60);
        await settleAnimations();
    });
});

describe('Correcting a workout from the day log', () =>
{
    it('moves a finished workout\'s end and works its length out again', async () =>
    {
        // "Now" is 10 PM on the day of the workout, which ran from 6:00 PM and was only marked done at 8:50 PM.
        runClockFrom(today.toEpochMillisAtStartOfDay() + 22 * HOUR);
        const start = today.toEpochMillisAtStartOfDay() + 18 * HOUR;
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        await env.repository.recordCompletion(today, null, legs.id, 'Legs', CompletionStatus.COMPLETED, { startedAt: start, durationSeconds: 170 * 60 }, start + 170 * MINUTE);
        await renderApp(env);
        await pressId('todayLogButton');
        expect((await screen.findByTestId('routineTimes-Legs', {}, WAIT)).props.children).toBe('6:00 PM – 8:50 PM · 2:50:00');

        await pressId('editEnd-Legs');
        expect(await screen.findByText('When did it end?', {}, WAIT)).toBeTruthy();
        expect(screen.getByText('Legs is recorded as ending at 8:50 PM. Set the time it really ended and its length is worked out again.')).toBeTruthy();
        expect([valueOf('timeHour'), valueOf('timeMinute')]).toEqual(['8', '50']);

        // Not a time at all, then one before the start, then one that has not come yet.
        await typeInto('timeHour', '');
        await pressId('timeSave');
        expect((await screen.findByTestId('timeProblem', {}, WAIT)).props.children).toBe('Enter a time such as 6:45.');
        await typeInto('timeHour', '5');
        await waitFor(() => expect(screen.queryByTestId('timeProblem')).toBeNull(), WAIT);
        await pressId('timeSave');
        expect((await screen.findByTestId('timeProblem', {}, WAIT)).props.children).toBe('The end has to be after the start (6:00 PM) and not in the future.');
        await typeInto('timeHour', '11');
        await pressId('timeSave');
        expect((await screen.findByTestId('timeProblem', {}, WAIT)).props.children).toBe('The end has to be after the start (6:00 PM) and not in the future.');
        expect((await env.repository.getCompletionsForDate(today))[0]?.durationSeconds).toBe(170 * 60);

        await typeInto('timeHour', '6');
        await typeInto('timeMinute', '45');
        await pressId('timeSave');
        await waitFor(() => expect(textOf('routineTimes-Legs')).toBe('6:00 PM – 6:45 PM · 45:00'), WAIT);
        await waitFor(() => expect(screen.queryByTestId('timeDialog')).toBeNull(), WAIT);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.completedAt - start, completion.durationSeconds, completion.startedAt]).toEqual([45 * MINUTE, 45 * 60, start]);
        await settleAnimations();
    });

    it('leaves the end alone when the correction is cancelled, and offers none for an untimed workout', async () =>
    {
        const start = today.toEpochMillisAtStartOfDay() + 18 * HOUR;
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        const arms = await saveRoutine('Arms', [await saveExercise('Curl')]);
        await env.repository.recordCompletion(today, null, legs.id, 'Legs', CompletionStatus.COMPLETED, { startedAt: start, durationSeconds: 1800 }, start + 30 * MINUTE);
        await env.repository.recordCompletion(today, null, arms.id, 'Arms', CompletionStatus.COMPLETED);
        await renderApp(env);
        await pressId('todayLogButton');
        await screen.findByTestId('routineSection-Arms', {}, WAIT);
        expect(screen.queryByTestId('editEnd-Arms')).toBeNull();
        await pressId('editEnd-Legs');
        await typeInto('timeMinute', '10');
        await pressId('timeCancel');
        await waitFor(() => expect(screen.queryByTestId('timeDialog')).toBeNull(), WAIT);
        expect(textOf('routineTimes-Legs')).toBe('6:00 PM – 6:30 PM · 30:00');
        await settleAnimations();
    });

    it('marks a workout from an earlier day as finished, timed from its logged sets', async () =>
    {
        const yesterday = today.minusDays(1);
        const evening = yesterday.toEpochMillisAtStartOfDay() + 18 * HOUR;
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat], [await saveExercise('Lunge')]);
        // Started at 6:00 PM with sets at 6:01 and 6:09, then closed without "Finish workout".
        await env.repository.recordProgress(logged(squat, legs, yesterday, [new ExerciseSet(10, 50, '', false, evening + MINUTE), new ExerciseSet(10, 50, '', false, evening + 9 * MINUTE)]));
        await openTab('Progress');
        await pressId(`day-${yesterday.toString()}`);
        expect(await screen.findByTestId('markFinished-Legs', {}, WAIT)).toBeTruthy();
        expect(screen.queryByTestId('routineTimes-Legs')).toBeNull();

        await pressId('markFinished-Legs');
        expect((await screen.findByTestId('routineTimes-Legs', {}, WAIT)).props.children).toBe('6:00 PM – 6:09 PM · 9:00');
        await waitFor(() => expect(screen.queryByTestId('markFinished-Legs')).toBeNull(), WAIT);
        const [completion] = await env.repository.getCompletionsForDate(yesterday);
        // The lunges were never done.
        expect([completion.status, completion.routineName, completion.durationSeconds]).toEqual([CompletionStatus.PARTIAL, 'Legs', 540]);
        await settleAnimations();
    });

    it('does not offer to mark today\'s unfinished workout: that is done from the workout itself', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        await env.repository.recordProgress(logged(squat, legs, today, [new ExerciseSet(10, 50), new ExerciseSet(10, 50)]));
        await renderApp(env);
        await pressId('todayLogButton');
        await screen.findByTestId('loggedEntry-Squat', {}, WAIT);
        expect(screen.queryByTestId('markFinished-Legs')).toBeNull();
        await settleAnimations();
    });
});

describe('Home week summary', () =>
{
    it('measures the week against the plan and says what a routine usually takes', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        const arms = await saveRoutine('Arms', [await saveExercise('Curl')]);
        // Legs on Mondays and arms on Wednesdays. Monday two weeks back was missed, everything since was done, and today's arms are still to come.
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today.minusDays(21), days: [[], [legs], [], [arms], [], [], []] }));
        await env.repository.setActiveSchedule(scheduleId);
        await finish(arms, today.minusDays(14), 2400);
        await finish(legs, today.minusDays(9), 3000);
        await finish(arms, today.minusDays(7), 1800);
        await finish(legs, today.minusDays(2), 2400);
        await renderApp(env);

        const workouts = within(await screen.findByTestId('weekWorkouts', {}, WAIT));
        expect(workouts.getByText('1 of 2')).toBeTruthy();
        expect(workouts.getByText('WORKOUTS')).toBeTruthy();
        expect(within(screen.getByTestId('weekTime')).getByText('40 min')).toBeTruthy();
        expect(within(screen.getByTestId('weekStreak')).getByText('4 days')).toBeTruthy();
        expect(textOf(`usualTime-${arms.id}`)).toBe('Usually about 35 min');
        expect(within(screen.getByTestId(`quickStart-${legs.id}`)).getByText('1 exercise · 2 sets · about 45 min')).toBeTruthy();

        // Finishing today's workout moves every figure straight away.
        await finish(arms, today, 1500);
        await waitFor(() => expect(within(screen.getByTestId('weekWorkouts')).queryByText('2 of 2')).not.toBeNull(), WAIT);
        expect(within(screen.getByTestId('weekTime')).getByText('1 h 5 min')).toBeTruthy();
        expect(within(screen.getByTestId('weekStreak')).getByText('5 days')).toBeTruthy();
        await settleAnimations();
    });

    it('counts what was trained without a plan, and shows nothing before there is anything to count', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        await renderApp(env);
        await screen.findByTestId(`quickStart-${legs.id}`, {}, WAIT);
        expect(screen.queryByTestId('weekCard')).toBeNull();
        expect(within(screen.getByTestId(`quickStart-${legs.id}`)).getByText('1 exercise · 2 sets')).toBeTruthy();

        await finish(legs, today, 3000);
        const workouts = within(await screen.findByTestId('weekWorkouts', {}, WAIT));
        expect(workouts.getByText('1')).toBeTruthy();
        expect(within(screen.getByTestId('weekTime')).getByText('50 min')).toBeTruthy();
        // A streak is a run of planned days, so there is none without a plan.
        expect(screen.queryByTestId('weekStreak')).toBeNull();
        await waitFor(() => expect(within(screen.getByTestId(`quickStart-${legs.id}`)).queryByText('1 exercise · 2 sets · about 50 min')).not.toBeNull(), WAIT);
        await settleAnimations();
    });

    it('opens the Progress tab from the week card', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        await finish(legs, today, 3000);
        await renderApp(env);
        await pressId('weekCard');
        expect(await screen.findByTestId('progressScreen', {}, WAIT)).toBeTruthy();
        await settleAnimations();
    });
});

describe('Insights', () =>
{
    async function openInsights() : Promise<void>
    {
        await openTab('Progress');
        await pressId('progressTab-Insights');
    }

    it('says what it needs before anything has been logged', async () =>
    {
        await openInsights();
        expect(await screen.findByText('Nothing to show yet', {}, WAIT)).toBeTruthy();
        expect(screen.queryByTestId('insightsTab')).toBeNull();
        await settleAnimations();
    });

    it('charts training time, workout length per routine and sets per muscle group', async () =>
    {
        const bench = await saveExercise('Bench Press', { muscleGroups: [MuscleGroup.CHEST, MuscleGroup.TRICEPS] });
        const row = await saveExercise('Barbell Row', { muscleGroups: [MuscleGroup.BACK] });
        const push = await saveRoutine('Push', [bench]);
        const pull = await saveRoutine('Pull', [row]);
        await finish(push, today.minusDays(7), 2400);
        await finish(pull, today.minusDays(1), 1800);
        await finish(push, today, 3000);
        const done = new ExerciseSet(10, 50);
        await env.repository.recordProgress(logged(bench, push, today.minusDays(7), [done, done]));
        await env.repository.recordProgress(logged(row, pull, today.minusDays(1), [done, done, done]));
        // The warm-up and the skipped set are not work done.
        await env.repository.recordProgress(logged(bench, push, today, [new ExerciseSet(5, 20, '', false, null, true), done, done, done, new ExerciseSet(10, 50, '', true)]));
        await openInsights();

        expect((await screen.findByTestId('trainingTimeCard-headline', {}, WAIT)).props.children).toBe('This week 1 h 20 min · weekly average 1 h');
        expect(screen.getByText('Minutes per week, last 8 weeks')).toBeTruthy();
        expect(screen.getByTestId('trainingTimeChart')).toBeTruthy();

        // The routine trained last is the one shown first.
        expect(textOf('routineLengthCard-headline')).toBe('Usually about 45 min · last 50 min · 2 workouts');
        expect(screen.getByTestId('routineLengthChart')).toBeTruthy();
        await pressId('routineLength-Pull');
        await waitFor(() => expect(textOf('routineLengthCard-headline')).toBe('Last time 30 min · 1 workout'), WAIT);
        expect(screen.queryByTestId('routineLengthChart')).toBeNull();
        expect(screen.getByText('The chart starts with the second timed workout.')).toBeTruthy();

        expect(within(screen.getByTestId('muscleSets-chest')).getByText('3 sets · 2 last week')).toBeTruthy();
        expect(within(screen.getByTestId('muscleSets-triceps')).getByText('3 sets · 2 last week')).toBeTruthy();
        expect(within(screen.getByTestId('muscleSets-back')).getByText('3 sets · 0 last week')).toBeTruthy();
        expect(screen.getByText('This week')).toBeTruthy();
        expect(screen.getByText('Last week')).toBeTruthy();
        await settleAnimations();
    });

    it('asks for muscle groups when workouts are timed but no exercise is tagged', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        await finish(legs, today, 3000);
        await openInsights();
        expect(await screen.findByTestId('muscleSetsCard', {}, WAIT)).toBeTruthy();
        expect(screen.getByText('Tag your exercises with muscle groups in the exercise editor to see how many sets each group gets.')).toBeTruthy();
        expect(textOf('routineLengthCard-headline')).toBe('Last time 50 min · 1 workout');
        // With one routine there is nothing to choose between.
        expect(screen.queryByTestId('routineLength-Legs')).toBeNull();
        await settleAnimations();
    });
});

describe('Rest on an exercise\'s progress page', () =>
{
    async function openProgressOf(name : string) : Promise<void>
    {
        await openTab('Exercises');
        await pressId(`exerciseMenu-${name}`);
        await pressId('menuProgress');
        await screen.findByTestId('progressCharts', {}, WAIT);
    }

    it('charts the average rest of the sessions that were timed', async () =>
    {
        const curl = await saveExercise('Curl');
        const morning = (date : LocalDate) : number => date.toEpochMillisAtStartOfDay() + 9 * HOUR;
        const timed = (date : LocalDate, restSeconds : number) : ExerciseSet[] =>
            [0, 1, 2].map((index) => new ExerciseSet(10, 50, '', false, morning(date) + index * restSeconds * 1000));
        await env.repository.recordProgress(logged(curl, null, today.minusDays(7), timed(today.minusDays(7), 90)));
        await env.repository.recordProgress(logged(curl, null, today, timed(today, 120)));
        await openProgressOf('Curl');
        expect(screen.getByTestId('restChart')).toBeTruthy();
        expect(screen.getByText('Average rest between sets per timed session')).toBeTruthy();
        await settleAnimations();
    });

    it('has no rest chart for sessions logged without times', async () =>
    {
        const curl = await saveExercise('Curl');
        await env.repository.recordProgress(logged(curl, null, today, [new ExerciseSet(10, 50), new ExerciseSet(10, 50)]));
        await openProgressOf('Curl');
        expect(screen.queryByTestId('restChart')).toBeNull();
        await settleAnimations();
    });

    it('calls the weight of a bodyweight exercise what it is: added weight', async () =>
    {
        const pullUp = await saveExercise('Pull-up', { bodyweight: true, weight: 25 });
        await env.repository.recordProgress(logged(pullUp, null, today, [new ExerciseSet(8, 25), new ExerciseSet(8, 25)]));
        await openProgressOf('Pull-up');
        expect(screen.getAllByText('Added weight').length).toBeGreaterThan(0);
        expect(screen.queryByText('Weight')).toBeNull();
        await settleAnimations();
    });
});
