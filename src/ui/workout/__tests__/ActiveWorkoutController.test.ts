import { Exercise, ExerciseSet } from '../../../domain/model/Exercise';
import { LocalDate } from '../../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../../domain/model/Routine';
import { Schedule } from '../../../domain/model/Schedule';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../../domain/model/Units';
import { createTestEnvironment, flush, TestEnvironment } from '../../../testSupport/TestDatabase';
import { FakeCues, FakeNotifier, FakeTimerHost } from '../../../testSupport/WorkoutFakes';
import { ActiveWorkoutController } from '../ActiveWorkoutController';
import { CueKind, ExerciseState, SessionCodec, SetState, SlotState } from '../WorkoutModels';

const START : number = new Date(2026, 9, 4, 9, 0, 0).getTime();
const today : LocalDate = LocalDate.of(2026, 10, 4);

let env : TestEnvironment;
let cues : FakeCues;
let notifier : FakeNotifier;
let timerHost : FakeTimerHost;
let controllers : ActiveWorkoutController[];

beforeEach(async () =>
{
    jest.useFakeTimers({ now: START, doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
    cues = new FakeCues();
    notifier = new FakeNotifier();
    timerHost = new FakeTimerHost();
    controllers = [];
});

afterEach(() =>
{
    controllers.forEach((controller) => controller.dispose());
    env.executor.close();
    jest.useRealTimers();
});

async function open(routineId : number, scheduleId : number | null = null) : Promise<ActiveWorkoutController>
{
    const controller = new ActiveWorkoutController({ repository: env.repository, settings: env.settings, cues, notifier, timerHost, now: () => Date.now() }, routineId, scheduleId);
    controllers.push(controller);
    await controller.ready;
    return controller;
}

async function persistExercise(exercise : Exercise) : Promise<Exercise>
{
    return exercise.copy({ id: await env.repository.saveExercise(exercise) });
}

async function persistRoutine(name : string, slots : RoutineSlot[]) : Promise<Routine>
{
    return (await env.repository.getRoutine(await env.repository.saveRoutine(new Routine({ name, slots })))) as Routine;
}

async function advance(millis : number) : Promise<void>
{
    jest.advanceTimersByTime(millis);
    await flush();
}

async function liftRoutine() : Promise<Routine>
{
    const bench = await persistExercise(Exercise.uniform({ name: 'Bench', sets: 2, value: 8, weight: 135, barExercise: true, restSeconds: 90 }));
    const incline = await persistExercise(Exercise.uniform({ name: 'Incline', sets: 3, value: 10, weight: 50 }));
    const machine = await persistExercise(Exercise.uniform({ name: 'Machine', sets: 3, value: 10, weight: 90 }));
    return persistRoutine('Push', [RoutineSlot.single(bench), new RoutineSlot([incline, machine])]);
}

describe('ActiveWorkoutController loading', () =>
{
    it('builds slots from preferred options and starts the notification', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        const state = controller.current;
        expect(state.loading).toBe(false);
        expect(state.date.toString()).toBe('2026-10-04');
        expect(state.slots.map((slot) => slot.active.exercise.name)).toEqual(['Bench', 'Incline']);
        expect(state.slots[0].active.restSeconds).toBe(90);
        expect(state.slots[0].active.sets.map((set) => set.remainingSeconds)).toEqual([8, 8]);
        expect(notifier.started).toBe('Push');
        expect(notifier.last).toEqual({ title: 'Push in progress', body: '0 of 2 exercises done', endTimeMillis: null, showSkip: false });
    });

    it('flags a missing or empty routine', async () =>
    {
        const controller = await open(404);
        expect(controller.current.missing).toBe(true);
        const empty = await persistRoutine('Empty', []);
        expect((await open(empty.id)).current.missing).toBe(true);
    });

    it('falls back to the last rest the user chose and skips the notification when alerts are off', async () =>
    {
        await env.settings.setLastRestSeconds(75);
        await env.settings.setBackgroundTimerAlerts(false);
        const curl = await persistExercise(Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 20 }));
        const routine = await persistRoutine('Arms', [RoutineSlot.single(curl)]);
        const controller = await open(routine.id);
        expect(controller.current.slots[0].active.restSeconds).toBe(75);
        expect(notifier.started).toBeNull();
    });
});

describe('ActiveWorkoutController sets and rest', () =>
{
    it('auto-starts rest after a set but not after the last one', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        expect(cues.calls).toContain('setDone');
        expect(controller.current.rest).toEqual({ slotIndex: 0, targetSeconds: 90, endTimeMillis: START + 90_000, remainingSeconds: 90 });
        expect(notifier.last).toEqual({ title: 'Rest', body: 'Push', endTimeMillis: START + 90_000, showSkip: true });
        expect(timerHost.wakeAt).toBe(START + 90_050);
        controller.completeSet(0, 1);
        expect(controller.current.rest).toBeNull();
        expect(timerHost.wakeAt).toBeNull();
        expect(controller.current.slots[0].active.allSetsResolved).toBe(true);
    });

    it('counts rest down and cues when it ends, alerting only in the background', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.completeSet(0, 0);
        await advance(30_000);
        expect(controller.current.rest?.remainingSeconds).toBe(60);
        notifier.visible = false;
        await advance(60_000);
        expect(controller.current.rest).toBeNull();
        expect(controller.current.cue).toBe(CueKind.REST_DONE);
        expect(cues.calls).toContain('timerDone');
        expect(notifier.alerts).toEqual([{ title: 'Rest complete', body: 'Time for your next set' }]);
        await advance(1800);
        expect(controller.current.cue).toBeNull();
    });

    it('finishes rest from a native wake when JS timers are frozen', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.completeSet(0, 0);
        notifier.visible = false;
        jest.setSystemTime(START + 90_100);
        timerHost.fireWake();
        expect(controller.current.rest).toBeNull();
        expect(notifier.alerts).toHaveLength(1);
        expect(notifier.last?.title).toBe('Push in progress');
    });

    it('skips rest from the notification action', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.completeSet(0, 0);
        timerHost.fireSkipRest();
        expect(controller.current.rest).toBeNull();
        expect(cues.calls[cues.calls.length - 1]).toBe('tap');
    });

    it('respects the auto-rest setting', async () =>
    {
        await env.settings.setAutoStartRestTimer(false);
        const controller = await open((await liftRoutine()).id);
        controller.completeSet(0, 0);
        expect(controller.current.rest).toBeNull();
        controller.startRest(0);
        expect(controller.current.rest?.targetSeconds).toBe(90);
    });

    it('switches options only before any set is logged', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.selectOption(1, 1);
        expect(controller.current.slots[1].active.exercise.name).toBe('Machine');
        controller.beginExercise(1);
        controller.selectOption(1, 0);
        expect(controller.current.slots[1].active.exercise.name).toBe('Incline');
        expect(controller.current.slots[1].entries.get(1)?.status).toBe('ACTIVE');
        controller.beginExercise(1);
        controller.completeSet(1, 0);
        controller.selectOption(1, 1);
        expect(controller.current.slots[1].active.exercise.name).toBe('Incline');
    });
});

describe('ActiveWorkoutController units', () =>
{
    it('converts typed weights when switching units, including per-side entry', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.setWeightText(0, 0, '135');
        controller.toggleWeightUnit(0);
        expect(controller.current.slots[0].active.weightUnit).toBe(WeightUnit.KG);
        expect(controller.current.slots[0].active.sets[0].weightText).toBe('61');
        controller.toggleWeightUnit(0);
        controller.setWeightText(0, 0, '135');
        controller.togglePerSideEntry(0);
        expect(controller.current.slots[0].active.sets[0].weightText).toBe('45');
        expect(env.settings.current().barWeightPerSide).toBe(true);
        controller.toggleWeightUnit(0);
        const kg = controller.current.slots[0].active;
        expect(kg.sets[0].weightText).toBe('20.5');
        expect(kg.resolveWeight(kg.sets[0])).toBe(61);
    });

    it('ignores per-side entry for non-barbell exercises', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.setWeightText(1, 0, '50');
        controller.togglePerSideEntry(1);
        expect(controller.current.slots[1].active.perSideEntry).toBe(false);
        expect(env.settings.current().barWeightPerSide).toBe(false);
    });

    it('cycles distance units and converts typed distances', async () =>
    {
        const run = await persistExercise(Exercise.uniform({ name: 'Run', sets: 1, value: 400, weight: 0, metric: ExerciseMetric.DISTANCE }));
        const controller = await open((await persistRoutine('Cardio', [RoutineSlot.single(run)])).id);
        controller.setValueText(0, 0, '100');
        controller.toggleDistanceUnit(0);
        const yards = controller.current.slots[0].active;
        expect(yards.distanceUnit).toBe(DistanceUnit.YARDS);
        expect(yards.sets[0].valueText).toBe('109.4');
        expect(yards.hintValue(yards.sets[0])).toBe(437.4);
    });
});

describe('ActiveWorkoutController timed sets', () =>
{
    async function plankController() : Promise<ActiveWorkoutController>
    {
        const plank = await persistExercise(Exercise.uniform({ name: 'Plank', sets: 2, value: 30, weight: 0, metric: ExerciseMetric.TIME, restSeconds: 60 }));
        return open((await persistRoutine('Core', [RoutineSlot.single(plank)])).id);
    }

    it('runs prep, go, countdown, and completion, then starts rest', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        let set = controller.current.slots[0].active.sets[0];
        expect(set.prepEndMillis).toBe(START + 3000);
        expect(set.endTimeMillis).toBe(START + 33_000);
        expect(notifier.last).toEqual({ title: 'Plank', body: 'Get ready', endTimeMillis: START + 33_000, showSkip: false });
        expect(timerHost.wakeAt).toBe(START + 3050);
        await advance(3000);
        expect(controller.current.cue).toBe(CueKind.GO);
        expect(cues.calls).toContain('go');
        expect(notifier.last?.body).toBe('Set in progress');
        await advance(10_000);
        set = controller.current.slots[0].active.sets[0];
        expect(set.remainingSeconds).toBe(20);
        notifier.visible = false;
        await advance(20_000);
        set = controller.current.slots[0].active.sets[0];
        expect(set.completed).toBe(true);
        expect(set.running).toBe(false);
        expect(set.remainingSeconds).toBe(30);
        expect(notifier.alerts).toEqual([{ title: 'Set complete', body: 'Plank · set 1 done' }]);
        expect(controller.current.rest?.targetSeconds).toBe(60);
    });

    it('pauses and resumes without a second prep', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        await advance(3000 + 12_000);
        controller.pauseCountdown(0, 0);
        let set = controller.current.slots[0].active.sets[0];
        expect(set.running).toBe(false);
        expect(set.remainingSeconds).toBe(18);
        await advance(5000);
        controller.startCountdown(0, 0);
        set = controller.current.slots[0].active.sets[0];
        expect(set.prepEndMillis).toBeNull();
        expect(set.endTimeMillis).toBe(Date.now() + 18_000);
    });

    it('changes the target duration and restarts fresh', async () =>
    {
        const controller = await plankController();
        controller.setTargetSeconds(0, 1, 45);
        const entry = controller.current.slots[0].active;
        expect(entry.sets[1].valueText).toBe('45');
        expect(entry.targetSeconds(entry.sets[1])).toBe(45);
        controller.setTargetSeconds(0, 1, 0);
        expect(controller.current.slots[0].active.sets[1].valueText).toBe('45');
    });

    it('stops other countdowns when one starts and when a set is skipped', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        controller.startCountdown(0, 1);
        expect(controller.current.slots[0].active.sets[0].running).toBe(false);
        controller.skipSet(0, 1);
        const set = controller.current.slots[0].active.sets[1];
        expect(set.skipped).toBe(true);
        expect(set.running).toBe(false);
    });
});

describe('ActiveWorkoutController finishing', () =>
{
    it('records progress, carries defaults forward, and remembers the chosen option', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.selectOption(1, 1);
        controller.beginExercise(1);
        controller.setValueText(1, 0, '12');
        controller.setWeightText(1, 0, '102.3');
        controller.completeSet(1, 0);
        controller.completeSet(1, 1);
        controller.skipSet(1, 2);
        await controller.finalizeExercise(1);
        const entry = controller.current.slots[1].active;
        expect(entry.status).toBe('COMPLETED');
        expect(entry.performed).toEqual([new ExerciseSet(12, 102.5, '', false), new ExerciseSet(10, 90, '', false), new ExerciseSet(10, 90, '', true)]);
        const progress = await env.repository.getAllProgress();
        expect(progress).toHaveLength(1);
        expect(progress[0].id).toBe(entry.progressEntryId);
        expect(progress[0].routineId).toBe(routine.id);
        const machine = (await env.repository.getExercise(routine.slots[1].options[1].id)) as Exercise;
        expect(machine.sets.map((set) => [set.value, set.weight])).toEqual([[12, 102.5], [10, 90], [10, 90]]);
        expect(((await env.repository.getRoutine(routine.id)) as Routine).slots[1].primary.name).toBe('Machine');
    });

    it('marks an exercise skipped when nothing was performed', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        await controller.finalizeExercise(0);
        expect(controller.current.slots[0].active.status).toBe('SKIPPED');
        expect(await env.repository.getAllProgress()).toHaveLength(0);
    });

    it('reopens a completed exercise and restores the old defaults', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.setWeightText(0, 0, '155');
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);
        controller.reopenExercise(0);
        await flush();
        expect(controller.current.slots[0].active.status).toBe('ACTIVE');
        expect(controller.current.slots[0].active.sets[0].weightText).toBe('155');
        expect(await env.repository.getAllProgress()).toHaveLength(0);
        const bench = (await env.repository.getExercise(routine.slots[0].primary.id)) as Exercise;
        expect(bench.sets.map((set) => set.weight)).toEqual([135, 135]);
    });

    it('finishes the workout with a partial status and clears the session', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id, null);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        await controller.whenIdle();
        expect(await env.repository.loadSession(routine.id, today)).not.toBeNull();
        await controller.finishWorkout();
        const state = controller.current;
        expect(state.finished).toBe(true);
        expect(state.rest).toBeNull();
        expect(state.slots.map((slot) => slot.active.status)).toEqual(['COMPLETED', 'SKIPPED']);
        const completions = await env.repository.getCompletionsForDate(today);
        expect(completions.map((completion) => completion.status)).toEqual([CompletionStatus.PARTIAL]);
        expect(await env.repository.loadSession(routine.id, today)).toBeNull();
        expect(notifier.stopped).toBe(true);
        expect(timerHost.wakeAt).toBeNull();
    });

    it('records a skipped completion when nothing was done', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        await controller.finishWorkout();
        const completions = await env.repository.getCompletionsForDate(today);
        expect(completions[0].status).toBe(CompletionStatus.SKIPPED);
    });
});

describe('ActiveWorkoutController resume', () =>
{
    it('restores choices, typed values, and statuses from the saved session', async () =>
    {
        const routine = await liftRoutine();
        const first = await open(routine.id);
        first.selectOption(1, 1);
        first.beginExercise(1);
        first.setValueText(1, 0, '11');
        first.completeSet(1, 0);
        first.skipExercise(0);
        await first.whenIdle();
        first.dispose();
        expect(notifier.stopped).toBe(true);
        const second = await open(routine.id);
        const slots = second.current.slots;
        expect(slots[0].active.status).toBe('SKIPPED');
        expect(slots[1].selectedIndex).toBe(1);
        expect(slots[1].active.status).toBe('ACTIVE');
        expect(slots[1].active.sets[0].valueText).toBe('11');
        expect(slots[1].active.sets[0].completed).toBe(true);
        expect(second.current.resolvedCount).toBe(1);
    });
});

describe('ActiveWorkoutController audit fixes', () =>
{
    async function timedController(sets : number, seconds : number, restSeconds : number, ...alternatives : string[]) : Promise<ActiveWorkoutController>
    {
        const options : Exercise[] = [];
        for (const name of ['Plank', ...alternatives])
        {
            options.push(await persistExercise(Exercise.uniform({ name, sets, value: seconds, weight: 0, metric: ExerciseMetric.TIME, restSeconds })));
        }
        return open((await persistRoutine('Core', [new RoutineSlot(options)])).id);
    }

    // Makes every statement that starts with the given SQL fail the way a full disk would.
    function failStatements(prefix : string) : jest.SpyInstance
    {
        const run = env.executor.run.bind(env.executor);
        return jest.spyOn(env.executor, 'run').mockImplementation((sql, params) => sql.startsWith(prefix) ? Promise.reject(new Error('disk full')) : run(sql, params));
    }

    beforeEach(() =>
    {
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() =>
    {
        jest.restoreAllMocks();
    });

    // W1: only the chosen option is ticked, so a countdown left on the other one kept a stale deadline and completed its set on the way back.
    it('stops a countdown when its exercise is swapped for an alternative', async () =>
    {
        const controller = await timedController(2, 30, 0, 'Hollow hold');
        controller.beginExercise(0);
        controller.startCountdown(0, 0);
        await advance(13_000);
        controller.selectOption(0, 1);
        expect(controller.current.slots[0].active.exercise.name).toBe('Hollow hold');
        expect(timerHost.wakeAt).toBeNull();
        await advance(60_000);
        controller.selectOption(0, 0);
        await advance(1000);
        const set = controller.current.slots[0].active.sets[0];
        expect(set).toMatchObject({ completed: false, running: false, remainingSeconds: 20 });
        expect(controller.current.rest).toBeNull();
    });

    // W2: the rest kept running under the next set, finished in the middle of it with its own alert, and owned the notification meanwhile.
    it('ends the rest when the next timed set starts', async () =>
    {
        const controller = await timedController(2, 30, 20);
        controller.completeSet(0, 0);
        expect(controller.current.rest?.targetSeconds).toBe(20);
        controller.startCountdown(0, 1);
        expect(controller.current.rest).toBeNull();
        expect(notifier.last).toMatchObject({ title: 'Plank', body: 'Get ready', showSkip: false });
        notifier.visible = false;
        await advance(33_000);
        expect(controller.current.slots[0].active.sets[1].completed).toBe(true);
        expect(notifier.alerts.map((alert) => alert.title)).toEqual(['Set complete']);
    });

    // W2: the tick used the rest from its snapshot, so an expired one cleared the rest the finishing set had just started.
    it('keeps the rest a finishing timed set starts when an older rest runs out in the same tick', async () =>
    {
        const controller = await timedController(3, 27, 30);
        controller.startCountdown(0, 0);
        controller.startRest(0);
        await advance(30_000);
        expect(controller.current.slots[0].active.sets[0].completed).toBe(true);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 30, endTimeMillis: START + 60_000 });
    });

    // W3: the session, the new defaults and the remembered choice are saved together or not at all.
    it('leaves an exercise open with nothing half-saved when completing it fails, and saves it once on retry', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        const failing = failStatements('INSERT INTO exercise_sets');
        await controller.finalizeExercise(0);
        expect(controller.current.slots[0].active.status).toBe('ACTIVE');
        expect(controller.current.error).toBe('This exercise could not be saved. Try again.');
        expect(await env.repository.getAllProgress()).toHaveLength(0);

        failing.mockRestore();
        controller.dismissError();
        expect(controller.current.error).toBeNull();
        await controller.finalizeExercise(0);
        expect(controller.current.slots[0].active.status).toBe('COMPLETED');
        expect(await env.repository.getAllProgress()).toHaveLength(1);
    });

    // W4: "Finish" used to skip an exercise whose "Complete exercise" was still being saved and record the day from its unfinished state.
    it('waits for exercises that are still being saved before finishing the workout', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        controller.beginExercise(1);
        [0, 1, 2].forEach((setIndex) => controller.completeSet(1, setIndex));
        const saving = [controller.finalizeExercise(0), controller.finalizeExercise(1)];
        const finishing = controller.finishWorkout();
        expect(controller.current.finishing).toBe(true);
        await Promise.all([...saving, finishing]);
        expect(controller.current).toMatchObject({ finishing: false, finished: true });
        expect((await env.repository.getCompletionsForDate(today)).map((completion) => completion.status)).toEqual([CompletionStatus.COMPLETED]);
        expect(await env.repository.getAllProgress()).toHaveLength(2);
    });

    it('finishes once when Finish is pressed twice', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        await Promise.all([controller.finishWorkout(), controller.finishWorkout()]);
        expect(controller.current.finished).toBe(true);
        expect((await env.repository.getCompletionsForDate(today)).map((completion) => completion.status)).toEqual([CompletionStatus.PARTIAL]);
        expect(await env.repository.getAllProgress()).toHaveLength(1);
    });

    it('keeps the workout open and says so when finishing cannot be saved', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        const failing = failStatements('INSERT INTO workout_completions');
        await controller.finishWorkout();
        expect(controller.current).toMatchObject({ finished: false, finishing: false, error: 'The workout could not be saved. Try again.' });
        expect(await env.repository.loadSession(routine.id, today)).not.toBeNull();
        expect(notifier.stopped).toBe(false);

        failing.mockRestore();
        await controller.finishWorkout();
        expect(controller.current).toMatchObject({ finished: true, error: null });
        expect(await env.repository.loadSession(routine.id, today)).toBeNull();
    });

    it('puts a reopened exercise back to completed when its session could not be removed', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);
        const progressEntryId = controller.current.slots[0].active.progressEntryId;
        failStatements('DELETE FROM exercise_progress');
        controller.reopenExercise(0);
        await flush();
        expect(controller.current.slots[0].active).toMatchObject({ status: 'COMPLETED', progressEntryId });
        expect(controller.current.error).toBe('This exercise could not be reopened. Try again.');
        expect(await env.repository.getAllProgress()).toHaveLength(1);
    });

    // W5: a rest counted on, and alerted, after the exercise it belonged to was over.
    it('ends the rest with the exercise it belongs to', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        expect(controller.current.rest?.slotIndex).toBe(0);
        controller.skipExercise(1);
        expect(controller.current.rest?.slotIndex).toBe(0);
        controller.skipExercise(0);
        expect(controller.current.rest).toBeNull();
        expect(timerHost.wakeAt).toBeNull();

        controller.undoSkip(0);
        controller.beginExercise(0);
        controller.startRest(0);
        controller.skipSet(0, 1);
        await controller.finalizeExercise(0);
        expect(controller.current.slots[0].active.status).toBe('COMPLETED');
        expect(controller.current.rest).toBeNull();
    });

    // W7: each action only applies from the status its button is shown in.
    it('ignores Start, Skip and Undo that arrive in the wrong state', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        controller.undoSkip(0);
        expect(controller.current.slots[0].active.status).toBe('PENDING');
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);
        const done = controller.current.slots[0].active;
        controller.beginExercise(0);
        controller.undoSkip(0);
        controller.skipExercise(0);
        expect(controller.current.slots[0].active).toBe(done);
        expect(await env.repository.getAllProgress()).toHaveLength(1);

        // Skip pressed while "Complete exercise" is still being saved must not discard what is being logged.
        controller.beginExercise(1);
        [0, 1, 2].forEach((setIndex) => controller.completeSet(1, setIndex));
        const saving = controller.finalizeExercise(1);
        controller.skipExercise(1);
        await saving;
        expect(controller.current.slots[1].active.status).toBe('COMPLETED');
    });

    // D4 seen from the workout: a session paused under one schedule resumes after another became active.
    it('resumes the paused workout whichever schedule it is opened under', async () =>
    {
        const routine = await liftRoutine();
        const first = await open(routine.id, null);
        first.beginExercise(0);
        first.completeSet(0, 0);
        await first.whenIdle();
        first.dispose();
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'New plan', startDate: today, days: [[routine], [], [], [], [], [], []] }));
        const second = await open(routine.id, scheduleId);
        expect(second.current.slots[0].active).toMatchObject({ status: 'ACTIVE', completedSetCount: 1 });
        await second.finishWorkout();
        expect(await env.executor.all('SELECT * FROM workout_sessions')).toHaveLength(0);
    });
});

describe('SessionCodec', () =>
{
    const pullUps = Exercise.uniform({ name: 'Pull-ups', sets: 2, value: 8, weight: 0 }).copy({ id: 10 });
    const pulldown = Exercise.uniform({ name: 'Lat Pulldown', sets: 2, value: 10, weight: 100 }).copy({ id: 11 });

    function entry(exercise : Exercise) : ExerciseState
    {
        return new ExerciseState({
            exercise,
            status: 'PENDING',
            weightUnit: exercise.weightUnit,
            distanceUnit: exercise.distanceUnit,
            restSeconds: 60,
            sets: exercise.sets.map((set) => new SetState({ defaultValue: set.value, defaultWeight: set.weight, note: set.note }))
        });
    }

    function restore(payload : string, exercise : Exercise, options : Exercise[] = [exercise]) : SlotState
    {
        return SessionCodec.apply(payload, [new SlotState(options, 0, new Map([[0, entry(options[0])]]))], entry)[0];
    }

    it('restores the choice and inputs', () =>
    {
        const active = entry(pulldown).copy({
            status: 'ACTIVE',
            weightUnit: WeightUnit.KG,
            sets: [
                new SetState({ defaultValue: 10, defaultWeight: 100, note: '', valueText: '12', weightText: '45', completed: true }),
                new SetState({ defaultValue: 10, defaultWeight: 100, note: '', skipped: true })
            ]
        });
        const payload = SessionCodec.encode(5, [new SlotState([pullUps, pulldown], 1, new Map([[1, active]]))]);
        const restored = restore(payload, pullUps, [pullUps, pulldown]);
        expect(restored.selectedIndex).toBe(1);
        expect(restored.active.status).toBe('ACTIVE');
        expect(restored.active.weightUnit).toBe(WeightUnit.KG);
        expect(restored.active.sets[0].valueText).toBe('12');
        expect(restored.active.sets[0].weightText).toBe('45');
        expect(restored.active.sets[0].completed).toBe(true);
        expect(restored.active.sets[1].skipped).toBe(true);
        expect(restored.active.restSeconds).toBe(60);
    });

    it('keeps recorded results, per-side entry, and the progress row', () =>
    {
        const bench = Exercise.uniform({ name: 'Bench', sets: 1, value: 5, weight: 135, barExercise: true }).copy({ id: 12 });
        const done = entry(bench).copy({ status: 'COMPLETED', perSideEntry: true, performed: [new ExerciseSet(5, 135), new ExerciseSet(6, 0, '', true)], progressEntryId: 77 });
        const restored = restore(SessionCodec.encode(1, [new SlotState([bench], 0, new Map([[0, done]]))]), bench);
        expect(restored.active.status).toBe('COMPLETED');
        expect(restored.active.perSideEntry).toBe(true);
        expect(restored.active.progressEntryId).toBe(77);
        expect(restored.active.performed).toHaveLength(2);
        expect(restored.active.performed?.[1].skipped).toBe(true);
    });

    it('decodes a missing progress row as null and ignores mismatched ids or junk', () =>
    {
        const payload = SessionCodec.encode(1, [new SlotState([pullUps], 0, new Map([[0, entry(pullUps).copy({ status: 'ACTIVE' })]]))]);
        expect(restore(payload, pullUps).active.progressEntryId).toBeNull();
        expect(restore(payload, pullUps.copy({ id: 99 })).active.status).toBe('PENDING');
        expect(restore('not json', pullUps).active.status).toBe('PENDING');
    });

    // W6: the saved choice is a position. After the slot's options were edited it pointed at whatever sat there now, an option the user never chose.
    it('keeps the slot\'s own default when the saved choice no longer names the same exercise', () =>
    {
        const chosen = entry(pulldown).copy({ status: 'ACTIVE' });
        const payload = SessionCodec.encode(5, [new SlotState([pullUps, pulldown], 1, new Map([[1, chosen]]))]);
        const rows = Exercise.uniform({ name: 'Rows', sets: 2, value: 10, weight: 60 }).copy({ id: 12 });
        const edited = restore(payload, pullUps, [pullUps, rows]);
        expect(edited.selectedIndex).toBe(0);
        expect(edited.active.exercise.name).toBe('Pull-ups');
        expect(edited.active.status).toBe('PENDING');
        // Unchanged options still restore the choice.
        expect(restore(payload, pullUps, [pullUps, pulldown]).selectedIndex).toBe(1);
    });

    it('reads payloads written by the original app', () =>
    {
        const kotlinPayload = '{"routineId":5,"slots":[{"selected":1,"entries":{"1":{"exerciseId":11,"status":"ACTIVE","weightUnit":"kg","distanceUnit":"m","rest":60,"perSide":false,"sets":[{"value":"12","weight":"45","completed":true,"skipped":false,"remaining":0},{"value":"","weight":"","completed":false,"skipped":true,"remaining":0}]}}}]}';
        const restored = restore(kotlinPayload, pullUps, [pullUps, pulldown]);
        expect(restored.selectedIndex).toBe(1);
        expect(restored.active.sets[0].weightText).toBe('45');
        expect(restored.active.sets[1].skipped).toBe(true);
    });
});

describe('ExerciseState', () =>
{
    const bench = Exercise.uniform({ name: 'Bench', sets: 1, value: 5, weight: 135, barExercise: true }).copy({ id: 1 });
    const curl = Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 30 }).copy({ id: 2 });

    function entry(exercise : Exercise, perSide : boolean) : ExerciseState
    {
        return new ExerciseState({
            exercise,
            status: 'ACTIVE',
            weightUnit: exercise.weightUnit,
            distanceUnit: exercise.distanceUnit,
            restSeconds: 0,
            perSideEntry: perSide,
            sets: exercise.sets.map((set) => new SetState({ defaultValue: set.value, defaultWeight: set.weight, note: set.note }))
        });
    }

    it('expands typed plates through the bar', () =>
    {
        const state = entry(bench, true);
        expect(state.resolveWeight(state.sets[0].copy({ weightText: '45' }))).toBe(135);
    });

    it('falls back to the total default when per-side is blank', () =>
    {
        const state = entry(bench, true);
        expect(state.resolveWeight(state.sets[0])).toBe(135);
        expect(state.hintPerSide(state.sets[0])).toBe(45);
    });

    it('ignores the per-side flag without a bar', () =>
    {
        const state = entry(curl, true);
        expect(state.resolveWeight(state.sets[0].copy({ weightText: '35' }))).toBe(35);
    });

    it('snaps per-side entry like total entry', () =>
    {
        const state = entry(bench, true);
        expect(state.resolveWeight(state.sets[0].copy({ weightText: '2.6' }))).toBe(50);
    });

    it('uses the kg bar for kg entries', () =>
    {
        const state = entry(bench, true).copy({ weightUnit: WeightUnit.KG });
        expect(state.resolveWeight(state.sets[0].copy({ weightText: '20' }))).toBe(60);
    });
});
