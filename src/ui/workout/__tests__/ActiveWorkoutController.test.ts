import { Stopwatch } from '../../../domain/logic/WorkoutTiming';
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

afterEach(async () =>
{
    controllers.forEach((controller) => controller.dispose());
    // Closing a workout writes its stopped clocks to the session, so the database stays open until that has landed.
    await Promise.all(controllers.map((controller) => controller.whenIdle()));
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

// Moves the repository's clock along with the workout's, for tests that compare the times each of them writes.
async function pass(millis : number) : Promise<void>
{
    env.clock.advance(millis);
    await advance(millis);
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

describe('ActiveWorkoutController timed set question', () =>
{
    async function plankController() : Promise<ActiveWorkoutController>
    {
        const plank = await persistExercise(Exercise.uniform({ name: 'Plank', sets: 2, value: 30, weight: 0, metric: ExerciseMetric.TIME, restSeconds: 60 }));
        const controller = await open((await persistRoutine('Core', [RoutineSlot.single(plank)])).id);
        controller.beginExercise(0);
        return controller;
    }

    function plankSet(controller : ActiveWorkoutController, setIndex : number) : SetState
    {
        return controller.current.slots[0].active.sets[setIndex];
    }

    it('asks how long a timed set went before logging it, and logs the answer', async () =>
    {
        const controller = await plankController();
        await advance(50_000);
        controller.completeSet(0, 0);
        expect(controller.current.timeCheck).toEqual({ slotIndex: 0, setIndex: 0, suggestedSeconds: 30, askedAt: START + 50_000 });
        expect(plankSet(controller, 0).completed).toBe(false);
        expect(controller.current.rest).toBeNull();
        expect(cues.calls).not.toContain('setDone');

        // Answering takes a few seconds; the set still ended when "Done" was tapped, and the rest starts once it is logged.
        await advance(4000);
        controller.confirmTimedSet(42);
        const set = plankSet(controller, 0);
        expect([set.completed, set.actualSeconds, set.completedAt]).toEqual([true, 42, START + 50_000]);
        expect(controller.current.slots[0].active.resolveValue(set)).toBe(42);
        expect(controller.current.timeCheck).toBeNull();
        expect(controller.current.rest?.endTimeMillis).toBe(START + 54_000 + 60_000);
        expect(cues.calls).toContain('setDone');
    });

    it('suggests the time the countdown had run when the set is stopped early', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        await advance(3000 + 12_000);
        controller.completeSet(0, 0);
        expect(plankSet(controller, 0).running).toBe(false);
        expect(controller.current.timeCheck?.suggestedSeconds).toBe(12);
        controller.dismissTimeCheck();

        // Stopped during the "get ready" count, nothing has run yet, so the target is the best guess.
        controller.startCountdown(0, 1);
        await advance(1000);
        controller.completeSet(0, 1);
        expect(plankSet(controller, 1).running).toBe(false);
        expect(controller.current.timeCheck?.suggestedSeconds).toBe(30);
    });

    it('logs a finished countdown at its target, starts the rest, and lets the answer correct the time', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        await advance(33_000);
        let set = plankSet(controller, 0);
        expect([set.completed, set.actualSeconds, set.completedAt]).toEqual([true, 30, START + 33_000]);
        expect(controller.current.timeCheck).toEqual({ slotIndex: 0, setIndex: 0, suggestedSeconds: 30, askedAt: START + 33_000 });
        expect(controller.current.cue).toBeNull();
        expect(cues.calls).toContain('timerDone');
        const restEnd = controller.current.rest?.endTimeMillis;
        expect(restEnd).toBe(START + 93_000);

        await advance(5000);
        controller.confirmTimedSet(25);
        set = plankSet(controller, 0);
        expect([set.completed, set.actualSeconds, set.completedAt]).toEqual([true, 25, START + 33_000]);
        expect(controller.current.timeCheck).toBeNull();
        expect(controller.current.rest?.endTimeMillis).toBe(restEnd);
    });

    it('stamps a countdown that was noticed late with its deadline', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        // The app slept through the deadline: no tick ran until the clock was well past it. The first tick ends the "get ready" count and the second finds the set over.
        jest.setSystemTime(START + 80_000);
        controller.tick();
        controller.tick();
        expect(plankSet(controller, 0).completed).toBe(true);
        expect(plankSet(controller, 0).completedAt).toBe(START + 33_000);
    });

    it('puts the set back when the answer is "Not done"', async () =>
    {
        const controller = await plankController();
        controller.startCountdown(0, 0);
        await advance(33_000);
        controller.rejectTimedSet();
        const set = plankSet(controller, 0);
        expect([set.completed, set.completedAt, set.actualSeconds, set.remainingSeconds]).toEqual([false, null, null, 30]);
        expect(controller.current.rest).toBeNull();
        expect(controller.current.timeCheck).toBeNull();

        // A set that was only asked about has nothing to put back.
        controller.completeSet(0, 1);
        controller.rejectTimedSet();
        expect(plankSet(controller, 1).completed).toBe(false);
        expect(controller.current.timeCheck).toBeNull();
    });

    it('leaves the set as it is when the question is closed without an answer', async () =>
    {
        const controller = await plankController();
        controller.completeSet(0, 0);
        controller.dismissTimeCheck();
        expect(plankSet(controller, 0).completed).toBe(false);
        expect(controller.current.timeCheck).toBeNull();

        controller.startCountdown(0, 1);
        await advance(33_000);
        controller.dismissTimeCheck();
        expect([plankSet(controller, 1).completed, plankSet(controller, 1).actualSeconds]).toEqual([true, 30]);
    });

    it('ignores an answer of no time at all', async () =>
    {
        const controller = await plankController();
        controller.completeSet(0, 0);
        controller.confirmTimedSet(0);
        expect(plankSet(controller, 0).completed).toBe(false);
        expect(controller.current.timeCheck).not.toBeNull();
    });

    it('asks again when a logged timed set is edited, without moving the set or its rest', async () =>
    {
        const controller = await plankController();
        controller.completeSet(0, 0);
        controller.confirmTimedSet(42);
        const restEnd = controller.current.rest?.endTimeMillis;
        await advance(10_000);
        controller.editSet(0, 0);
        expect(controller.current.timeCheck?.suggestedSeconds).toBe(42);
        expect(plankSet(controller, 0).completed).toBe(true);
        controller.confirmTimedSet(35);
        const set = plankSet(controller, 0);
        expect([set.completed, set.actualSeconds, set.completedAt]).toEqual([true, 35, START]);
        expect(controller.current.rest?.endTimeMillis).toBe(restEnd);
    });

    it('records the time actually done and carries it forward as the next target', async () =>
    {
        const controller = await plankController();
        controller.completeSet(0, 0);
        controller.confirmTimedSet(42);
        controller.completeSet(0, 1);
        controller.confirmTimedSet(20);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.sets.map((set) => set.value)).toEqual([42, 20]);
        const plank = (await env.repository.getExercise(logged.exerciseId)) as Exercise;
        expect(plank.sets.map((set) => set.value)).toEqual([42, 20]);
    });

    it('keeps the answer when the workout is closed and resumed', async () =>
    {
        const first = await plankController();
        await advance(20_000);
        first.completeSet(0, 0);
        first.confirmTimedSet(42);
        first.dispose();
        await first.whenIdle();
        const second = await open(first.current.routine?.id ?? 0);
        const set = second.current.slots[0].active.sets[0];
        expect([set.completed, set.actualSeconds, set.completedAt]).toEqual([true, 42, START + 20_000]);
        expect(second.current.timeCheck).toBeNull();
    });

    it('closes the question when its exercise is skipped, switched or finished', async () =>
    {
        const controller = await plankController();
        controller.completeSet(0, 0);
        controller.skipExercise(0);
        expect(controller.current.timeCheck).toBeNull();

        controller.undoSkip(0);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        expect(controller.current.timeCheck).not.toBeNull();
        await controller.finishWorkout();
        expect(controller.current.timeCheck).toBeNull();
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
        expect(entry.performed).toEqual([new ExerciseSet(12, 102.5, '', false, START), new ExerciseSet(10, 90, '', false, START), new ExerciseSet(10, 90, '', true)]);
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

describe('ActiveWorkoutController timing', () =>
{
    function benchEntry(controller : ActiveWorkoutController) : ExerciseState
    {
        return controller.current.slots[0].active;
    }

    it('starts the workout clock when the workout opens', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        expect(controller.current.startedAt).toBe(START);
        expect(controller.current.clock).toEqual(new Stopwatch(0, START));
        expect(controller.elapsedSeconds()).toBe(0);
        await advance(75_400);
        expect(controller.elapsedSeconds()).toBe(75);
    });

    it('times each set, and the exercise from Start to Complete', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        await advance(10_000);
        controller.beginExercise(0);
        await advance(30_000);
        controller.completeSet(0, 0);
        await advance(100_000);
        controller.completeSet(0, 1);
        await advance(5000);
        await controller.finalizeExercise(0);
        const entry = benchEntry(controller);
        expect([entry.startedAt, entry.finishedAt]).toEqual([START + 10_000, START + 145_000]);
        expect(entry.clock).toEqual(new Stopwatch(135_000, null));
        const [logged] = await env.repository.getAllProgress();
        expect([logged.startedAt, logged.completedAt, logged.durationSeconds]).toEqual([START + 10_000, START + 145_000, 135]);
        expect(logged.sets.map((set) => set.completedAt)).toEqual([START + 40_000, START + 140_000]);
    });

    it('records when the workout started, when it stopped and how long it ran', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        await pass(125_900);
        await controller.finishWorkout();
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.startedAt, completion.completedAt, completion.durationSeconds]).toEqual([START, START + 125_900, 125]);
        expect(controller.current.clock.running).toBe(false);
        await advance(60_000);
        expect(controller.elapsedSeconds()).toBe(125);
    });

    it('stops the clocks while the workout is closed and carries on when it is resumed', async () =>
    {
        const routine = await liftRoutine();
        const first = await open(routine.id);
        await advance(20_000);
        first.beginExercise(0);
        await advance(40_000);
        first.completeSet(0, 0);
        first.dispose();
        await first.whenIdle();

        await advance(600_000);
        const second = await open(routine.id);
        expect(second.current.startedAt).toBe(START);
        expect(second.elapsedSeconds()).toBe(60);
        expect(benchEntry(second).clock.totalSeconds(Date.now())).toBe(40);
        await advance(30_000);
        expect(second.elapsedSeconds()).toBe(90);
        second.completeSet(0, 1);
        await second.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect([logged.startedAt, logged.durationSeconds]).toEqual([START + 20_000, 70]);
        expect(logged.sets.map((set) => set.completedAt)).toEqual([START + 60_000, START + 690_000]);
    });

    it('leaves nothing to resume when a workout is opened and closed untouched', async () =>
    {
        const routine = await liftRoutine();
        const controller = await open(routine.id);
        await advance(5000);
        controller.dispose();
        await controller.whenIdle();
        expect(await env.repository.loadSession(routine.id, today)).toBeNull();
    });

    it('keeps the clocks going when the app was killed instead of closed', async () =>
    {
        const routine = await liftRoutine();
        const first = await open(routine.id);
        first.beginExercise(0);
        await first.whenIdle();
        // A killed process never gets to close its workout, so nothing stops the clocks in the saved session.
        controllers.splice(controllers.indexOf(first), 1);
        await advance(120_000);
        const second = await open(routine.id);
        expect(second.current.startedAt).toBe(START);
        expect(second.elapsedSeconds()).toBe(120);
        expect(benchEntry(second).clock.totalSeconds(Date.now())).toBe(120);
    });

    it('restamps a set ticked off too early, but keeps a corrected set where it was once the workout moved on', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        await advance(30_000);
        controller.completeSet(0, 0);
        await advance(5000);
        controller.editSet(0, 0);
        expect(benchEntry(controller).sets[0].completed).toBe(false);
        await advance(20_000);
        controller.completeSet(0, 0);
        expect(benchEntry(controller).sets[0].completedAt).toBe(START + 55_000);

        await advance(60_000);
        controller.completeSet(0, 1);
        controller.editSet(0, 0);
        controller.setValueText(0, 0, '7');
        await advance(40_000);
        controller.completeSet(0, 0);
        expect(benchEntry(controller).sets.map((set) => set.completedAt)).toEqual([START + 55_000, START + 115_000]);
    });

    it('forgets the time of a set that is skipped after all', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.skipSet(0, 0);
        expect(benchEntry(controller).sets[0].completedAt).toBeNull();
    });

    it('keeps the first finish time when a reopened exercise only has a number corrected', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        await advance(30_000);
        controller.completeSet(0, 0);
        await advance(30_000);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);

        await advance(3_600_000);
        controller.reopenExercise(0);
        await flush();
        controller.editSet(0, 1);
        controller.setValueText(0, 1, '6');
        controller.completeSet(0, 1);
        await advance(10_000);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.completedAt).toBe(START + 60_000);
        expect(logged.sets.map((set) => [set.value, set.completedAt])).toEqual([[8, START + 30_000], [6, START + 60_000]]);
        expect(logged.durationSeconds).toBe(70);
    });

    it('moves the finish time when a set is done after the exercise was reopened', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        await advance(30_000);
        controller.completeSet(0, 0);
        controller.skipSet(0, 1);
        await controller.finalizeExercise(0);

        await advance(300_000);
        controller.reopenExercise(0);
        await flush();
        controller.unskipSet(0, 1);
        await advance(45_000);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.completedAt).toBe(START + 375_000);
        expect(logged.sets.map((set) => set.completedAt)).toEqual([START + 30_000, START + 375_000]);
    });

    it('counts an alternative only while it is the one in progress', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(1);
        await advance(20_000);
        controller.selectOption(1, 1);
        expect(controller.current.slots[1].entries.get(0)?.clock).toEqual(new Stopwatch(20_000, null));
        controller.beginExercise(1);
        await advance(15_000);
        controller.selectOption(1, 0);
        await advance(5000);
        const slot = controller.current.slots[1];
        expect(slot.active.exercise.name).toBe('Incline');
        expect(slot.active.clock.totalSeconds(Date.now())).toBe(25);
        expect(slot.entries.get(1)?.clock).toEqual(new Stopwatch(15_000, null));
        expect(slot.entries.get(1)?.startedAt).toBe(START + 20_000);
    });

    it('stops an exercise\'s clock while it is skipped and keeps its first start', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        await advance(10_000);
        controller.skipExercise(0);
        await advance(50_000);
        expect(benchEntry(controller).clock).toEqual(new Stopwatch(10_000, null));
        controller.undoSkip(0);
        controller.beginExercise(0);
        await advance(5000);
        expect(benchEntry(controller).startedAt).toBe(START);
        expect(benchEntry(controller).clock.totalSeconds(Date.now())).toBe(15);
    });

    it('leaves the duration of an exercise that was never started unknown', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.completeSet(0, 0);
        controller.completeSet(0, 1);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect([logged.startedAt, logged.durationSeconds]).toEqual([null, null]);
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
        controller.confirmTimedSet(30);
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

describe('ActiveWorkoutController supersets', () =>
{
    // Curl (rest 60 s) and Raise (rest 90 s) as a superset, followed by a Lunge on its own.
    async function supersetRoutine(curlSets : number = 2, raiseSets : number = 2) : Promise<Routine>
    {
        const curl = await persistExercise(Exercise.uniform({ name: 'Curl', sets: curlSets, value: 12, weight: 60, restSeconds: 60 }));
        const raise = await persistExercise(Exercise.uniform({ name: 'Raise', sets: raiseSets, value: 15, weight: 90, restSeconds: 90 }));
        const lunge = await persistExercise(Exercise.uniform({ name: 'Lunge', sets: 2, value: 10, weight: 30, restSeconds: 45 }));
        return persistRoutine('Legs', [new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1), RoutineSlot.single(lunge)]);
    }

    function statuses(controller : ActiveWorkoutController) : string[]
    {
        return controller.current.slots.map((slot) => slot.active.status);
    }

    it('knows which exercises are trained together', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        expect(controller.current.blockOf(0)).toEqual([0, 1]);
        expect(controller.current.blockOf(1)).toEqual([0, 1]);
        expect(controller.current.blockOf(2)).toEqual([2]);
    });

    it('starts every exercise of the superset together', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        await advance(5000);
        controller.beginExercise(1);
        expect(statuses(controller)).toEqual(['ACTIVE', 'ACTIVE', 'PENDING']);
        expect(controller.current.slots.map((slot) => slot.active.startedAt)).toEqual([START + 5000, START + 5000, null]);
        expect(controller.current.slots.map((slot) => slot.active.clock.running)).toEqual([true, true, false]);
    });

    it('goes straight to the partner after a set and rests once the round is done', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        expect(controller.current.rest).toBeNull();
        expect(timerHost.wakeAt).toBeNull();
        await advance(20_000);
        controller.completeSet(1, 0);
        // The round rests for the longer of the two exercises' rests.
        expect(controller.current.rest).toEqual({ slotIndex: 1, targetSeconds: 90, endTimeMillis: START + 110_000, remainingSeconds: 90 });
        expect(notifier.last).toEqual({ title: 'Rest', body: 'Legs', endTimeMillis: START + 110_000, showSkip: true });
    });

    it('rests whichever order the round was done in', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(1, 0);
        expect(controller.current.rest).toBeNull();
        controller.completeSet(0, 0);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 90 });
    });

    it('does not rest after the last round', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(1, 0);
        expect(controller.current.rest).not.toBeNull();
        // Starting the next round ends the rest that was still counting.
        controller.completeSet(0, 1);
        expect(controller.current.rest).toBeNull();
        controller.completeSet(1, 1);
        expect(controller.current.rest).toBeNull();
    });

    it('counts a skipped set as that exercise\'s part of the round', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.skipSet(1, 0);
        controller.completeSet(0, 0);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 90 });
    });

    it('lets an exercise with fewer sets sit the later rounds out', async () =>
    {
        const controller = await open((await supersetRoutine(3, 1)).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(1, 0);
        expect(controller.current.rest?.targetSeconds).toBe(90);
        // Only the curl has a second set, so the round is done with it and the rest is the curl's own.
        controller.completeSet(0, 1);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 60 });
        controller.completeSet(0, 2);
        expect(controller.current.rest).toBeNull();
    });

    it('rests after every set once the partner is finished or skipped', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.skipExercise(1);
        controller.completeSet(0, 0);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 60 });

        const other = await open((await supersetRoutine()).id);
        other.beginExercise(0);
        other.completeSet(0, 0);
        other.completeSet(0, 1);
        await other.finalizeExercise(0);
        other.completeSet(1, 0);
        expect(other.current.rest).toMatchObject({ slotIndex: 1, targetSeconds: 90 });
    });

    it('keeps the rounds to the superset: the exercise after it rests on its own', async () =>
    {
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(2);
        expect(statuses(controller)).toEqual(['PENDING', 'PENDING', 'ACTIVE']);
        controller.completeSet(2, 0);
        expect(controller.current.rest).toMatchObject({ slotIndex: 2, targetSeconds: 45 });
    });

    it('starts no round rest when the rest timer is off', async () =>
    {
        await env.settings.setAutoStartRestTimer(false);
        const controller = await open((await supersetRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.completeSet(1, 0);
        expect(controller.current.rest).toBeNull();
    });

    it('finishes a timed set of a superset on its own countdown and rests when the round is done', async () =>
    {
        const plank = await persistExercise(Exercise.uniform({ name: 'Plank', sets: 2, value: 30, weight: 0, metric: ExerciseMetric.TIME, restSeconds: 40 }));
        const raises = await persistExercise(Exercise.uniform({ name: 'Leg Raises', sets: 2, value: 12, weight: 0, restSeconds: 30 }));
        const routine = await persistRoutine('Core', [new RoutineSlot([plank], 0, 1), new RoutineSlot([raises], 0, 1)]);
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(1, 0);
        controller.startCountdown(0, 0);
        await advance(33_500);
        expect(controller.current.slots[0].active.sets[0].completed).toBe(true);
        expect(controller.current.rest).toMatchObject({ slotIndex: 0, targetSeconds: 40 });
        // "Not done" puts the set back and takes the round's rest with it.
        controller.rejectTimedSet();
        expect(controller.current.slots[0].active.sets[0].completed).toBe(false);
        expect(controller.current.rest).toBeNull();
    });

    it('logs each exercise of a superset as its own session', async () =>
    {
        const routine = await supersetRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        for (const [slot, set, seconds] of [[0, 0, 10], [1, 0, 20], [0, 1, 100], [1, 1, 20]])
        {
            await advance(seconds * 1000);
            controller.completeSet(slot, set);
        }
        await controller.finalizeExercise(0);
        await controller.finalizeExercise(1);
        const logged = await env.repository.getAllProgress();
        expect(logged.map((entry) => entry.sets.map((set) => ((set.completedAt ?? 0) - START) / 1000))).toEqual([[10, 130], [30, 150]]);
        expect(logged.map((entry) => entry.exerciseId)).toEqual([routine.slots[0].primary.id, routine.slots[1].primary.id]);
    });

    it('resumes a superset in progress', async () =>
    {
        const routine = await supersetRoutine();
        const first = await open(routine.id);
        first.beginExercise(0);
        first.completeSet(0, 0);
        await first.whenIdle();
        first.dispose();
        await first.whenIdle();
        const second = await open(routine.id);
        expect(statuses(second)).toEqual(['ACTIVE', 'ACTIVE', 'PENDING']);
        second.completeSet(1, 0);
        expect(second.current.rest).toMatchObject({ slotIndex: 1, targetSeconds: 90 });
    });
});

describe('ActiveWorkoutController warm-up sets', () =>
{
    const warm = (reps : number, weight : number) : ExerciseSet => new ExerciseSet(reps, weight, '', false, null, true);

    async function squatRoutine() : Promise<Routine>
    {
        const squat = await persistExercise(new Exercise({ name: 'Squat', restSeconds: 60, sets: [warm(5, 95), new ExerciseSet(5, 185), new ExerciseSet(5, 185)] }));
        return persistRoutine('Legs', [RoutineSlot.single(squat)]);
    }

    it('lists warm-ups in front of the working sets', async () =>
    {
        const controller = await open((await squatRoutine()).id);
        const entry = controller.current.slots[0].active;
        expect(entry.sets.map((set) => [set.warmup, set.defaultWeight])).toEqual([[true, 95], [false, 185], [false, 185]]);
    });

    it('logs a warm-up as one, rests after it, and keeps it a warm-up in the next defaults', async () =>
    {
        const routine = await squatRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.setWeightText(0, 0, '100');
        controller.completeSet(0, 0);
        expect(controller.current.rest?.targetSeconds).toBe(60);
        controller.setWeightText(0, 1, '190');
        controller.completeSet(0, 1);
        controller.completeSet(0, 2);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 100, true], [5, 190, false], [5, 185, false]]);
        expect(logged.workingSets).toHaveLength(2);
        const stored = (await env.repository.getExercise(routine.slots[0].primary.id)) as Exercise;
        expect(stored.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 100, true], [5, 190, false], [5, 185, false]]);
        expect(stored.uniformSets).toBe(false);
    });

    it('keeps "same values for all sets" on when only the warm-up differs from the working sets', async () =>
    {
        const routine = await squatRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.setWeightText(0, 1, '190');
        controller.completeSet(0, 1);
        controller.setWeightText(0, 2, '190');
        controller.completeSet(0, 2);
        await controller.finalizeExercise(0);
        const stored = (await env.repository.getExercise(routine.slots[0].primary.id)) as Exercise;
        expect([stored.uniformSets, stored.warmupCount, stored.setCount]).toEqual([true, 1, 2]);
    });

    it('keeps a skipped warm-up as a warm-up with its old numbers', async () =>
    {
        const routine = await squatRoutine();
        const controller = await open(routine.id);
        controller.beginExercise(0);
        controller.skipSet(0, 0);
        controller.completeSet(0, 1);
        controller.completeSet(0, 2);
        await controller.finalizeExercise(0);
        const [logged] = await env.repository.getAllProgress();
        expect(logged.sets.map((set) => [set.warmup, set.skipped])).toEqual([[true, true], [false, false], [false, false]]);
        const stored = (await env.repository.getExercise(routine.slots[0].primary.id)) as Exercise;
        expect(stored.sets[0]).toEqual(warm(5, 95));
    });

    it('remembers which sets are warm-ups when the workout is closed and resumed', async () =>
    {
        const routine = await squatRoutine();
        const first = await open(routine.id);
        first.beginExercise(0);
        first.completeSet(0, 0);
        await first.whenIdle();
        first.dispose();
        await first.whenIdle();
        const second = await open(routine.id);
        expect(second.current.slots[0].active.sets.map((set) => [set.warmup, set.completed])).toEqual([[true, true], [false, false], [false, false]]);
    });
});

describe('ActiveWorkoutController finishing late', () =>
{
    const LATE : number = 15 * 60_000;

    // requestFinish and the answer to its question start the save without handing back a promise, so the test waits for the outcome.
    async function finished(controller : ActiveWorkoutController) : Promise<void>
    {
        for (let attempt = 0; attempt < 50 && !controller.current.finished; attempt++)
        {
            await flush();
        }
        expect(controller.current.finished).toBe(true);
    }

    // Opens the lifting routine and logs both bench sets, the second a minute after the first.
    async function trained() : Promise<ActiveWorkoutController>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        await pass(60_000);
        controller.completeSet(0, 1);
        return controller;
    }

    it('finishes straight away while the last set is recent', async () =>
    {
        const controller = await trained();
        await pass(LATE - 1000);
        controller.requestFinish();
        expect(controller.current.finishCheck).toBeNull();
        await finished(controller);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.completedAt, completion.durationSeconds]).toEqual([START + 60_000 + LATE - 1000, 60 + (LATE - 1000) / 1000]);
    });

    it('asks when the workout ended once the last set is a while back', async () =>
    {
        const controller = await trained();
        await pass(LATE);
        controller.requestFinish();
        expect(controller.current.finishCheck).toEqual({ lastSetAt: START + 60_000 });
        expect([controller.current.finishing, controller.current.finished]).toEqual([false, false]);
        expect(await env.repository.getCompletionsForDate(today)).toHaveLength(0);
    });

    it('ends the workout and its open exercise at the last set when told so', async () =>
    {
        const controller = await trained();
        await pass(3 * 3_600_000);
        controller.requestFinish();
        controller.answerFinishCheck(true);
        await finished(controller);
        expect(controller.current.finishCheck).toBeNull();
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.startedAt, completion.completedAt, completion.durationSeconds, completion.status]).toEqual([START, START + 60_000, 60, CompletionStatus.PARTIAL]);
        const [logged] = await env.repository.getAllProgress();
        expect([logged.startedAt, logged.completedAt, logged.durationSeconds]).toEqual([START, START + 60_000, 60]);
        expect(controller.elapsedSeconds()).toBe(60);
        expect(controller.current.slots[0].active.clock).toEqual(new Stopwatch(60_000, null));
    });

    it('counts the time since when the workout is said to end now', async () =>
    {
        const controller = await trained();
        await pass(LATE);
        controller.requestFinish();
        controller.answerFinishCheck(false);
        await finished(controller);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.completedAt, completion.durationSeconds]).toEqual([START + 60_000 + LATE, 60 + LATE / 1000]);
    });

    it('leaves the workout open when the question is closed without an answer', async () =>
    {
        const controller = await trained();
        await pass(LATE);
        controller.requestFinish();
        controller.dismissFinishCheck();
        await flush();
        expect([controller.current.finishCheck, controller.current.finished, controller.current.finishing]).toEqual([null, false, false]);
        expect(await env.repository.getCompletionsForDate(today)).toHaveLength(0);
        // Asking again brings the question back.
        controller.requestFinish();
        expect(controller.current.finishCheck).not.toBeNull();
    });

    it('does not count the time a closed workout\'s clock ran after its last set', async () =>
    {
        const routine = await liftRoutine();
        const first = await open(routine.id);
        first.beginExercise(0);
        await pass(60_000);
        first.completeSet(0, 0);
        // The screen stays open for another two minutes before the workout is left, forgotten, and found again hours later.
        await pass(120_000);
        first.dispose();
        await first.whenIdle();
        await pass(4 * 3_600_000);
        const second = await open(routine.id);
        expect(second.elapsedSeconds()).toBe(180);
        second.requestFinish();
        expect(second.current.finishCheck).toEqual({ lastSetAt: START + 60_000 });
        second.answerFinishCheck(true);
        await finished(second);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.startedAt, completion.completedAt, completion.durationSeconds]).toEqual([START, START + 60_000, 60]);
        const [logged] = await env.repository.getAllProgress();
        expect([logged.completedAt, logged.durationSeconds]).toEqual([START + 60_000, 60]);
        expect(second.elapsedSeconds()).toBe(60);
    });

    it('does not ask about a workout in which no set was logged', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        await pass(LATE * 2);
        controller.requestFinish();
        expect(controller.current.finishCheck).toBeNull();
        await finished(controller);
        expect((await env.repository.getCompletionsForDate(today)).map((completion) => completion.status)).toEqual([CompletionStatus.SKIPPED]);
    });

    it('ignores the sets of an exercise that was skipped afterwards', async () =>
    {
        const controller = await open((await liftRoutine()).id);
        controller.beginExercise(0);
        controller.completeSet(0, 0);
        controller.skipExercise(0);
        await pass(LATE * 2);
        controller.requestFinish();
        expect(controller.current.finishCheck).toBeNull();
        await finished(controller);
    });

    it('never ends a workout before it began or after now', async () =>
    {
        const early = await trained();
        await pass(LATE);
        await early.finishWorkout(START - 500_000);
        const [first] = await env.repository.getCompletionsForDate(today);
        expect([first.completedAt, first.durationSeconds]).toEqual([START, 0]);

        const late = await open((await liftRoutine()).id);
        late.beginExercise(0);
        late.completeSet(0, 0);
        await pass(30_000);
        await late.finishWorkout(Date.now() + 500_000);
        const completions = await env.repository.getCompletionsForDate(today);
        expect(completions[completions.length - 1].completedAt).toBe(Date.now());
    });

    it('is asked once: a second tap while the question is open changes nothing', async () =>
    {
        const controller = await trained();
        await pass(LATE);
        controller.requestFinish();
        const check = controller.current.finishCheck;
        controller.requestFinish();
        expect(controller.current.finishCheck).toEqual(check);
        controller.answerFinishCheck(true);
        controller.answerFinishCheck(false);
        await finished(controller);
        expect((await env.repository.getCompletionsForDate(today)).map((completion) => completion.completedAt)).toEqual([START + 60_000]);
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
        // Such a payload was never timed: the workout has no clock to resume and its sets and exercises carry no times.
        expect(SessionCodec.timing(kotlinPayload)).toBeNull();
        expect([restored.active.startedAt, restored.active.finishedAt, restored.active.sets[0].completedAt, restored.active.sets[0].actualSeconds]).toEqual([null, null, null, null]);
        expect(restored.active.clock).toEqual(Stopwatch.ZERO);
    });

    it('keeps the workout\'s clock, and each exercise\'s and set\'s times', () =>
    {
        const plank = Exercise.uniform({ name: 'Plank', sets: 2, value: 30, weight: 0, metric: ExerciseMetric.TIME }).copy({ id: 13 });
        const active = entry(plank).copy({
            status: 'ACTIVE',
            startedAt: 5000,
            finishedAt: 9000,
            clock: new Stopwatch(4000, 12_000),
            sets: [
                new SetState({ defaultValue: 30, defaultWeight: 0, note: '', completed: true, completedAt: 8000, actualSeconds: 42 }),
                new SetState({ defaultValue: 30, defaultWeight: 0, note: '' })
            ],
            performed: [new ExerciseSet(42, 0, '', false, 8000), new ExerciseSet(30, 0, '', true)]
        });
        const payload = SessionCodec.encode(1, [new SlotState([plank], 0, new Map([[0, active]]))], { startedAt: 1000, clock: new Stopwatch(60_000, null) });
        expect(SessionCodec.timing(payload)).toEqual({ startedAt: 1000, clock: new Stopwatch(60_000, null) });
        const restored = restore(payload, plank).active;
        expect([restored.startedAt, restored.finishedAt]).toEqual([5000, 9000]);
        expect(restored.clock).toEqual(new Stopwatch(4000, 12_000));
        expect([restored.sets[0].completedAt, restored.sets[0].actualSeconds]).toEqual([8000, 42]);
        expect([restored.sets[1].completedAt, restored.sets[1].actualSeconds]).toEqual([null, null]);
        expect(restored.performed?.map((set) => set.completedAt)).toEqual([8000, null]);
    });

    it('writes no timing keys for a workout that has none, and reads junk as untimed', () =>
    {
        const payload = SessionCodec.encode(5, [new SlotState([pullUps], 0, new Map([[0, entry(pullUps)]]))]);
        expect(payload).not.toMatch(/startedAt|finishedAt|elapsed|runningSince|activeMillis|activeSince|completedAt|actual/);
        expect(SessionCodec.timing(payload)).toBeNull();
        expect(SessionCodec.timing('not json')).toBeNull();
        expect(SessionCodec.timing('{"routineId":5,"startedAt":-3,"slots":[]}')).toBeNull();
        expect(SessionCodec.timing('{"routineId":5,"startedAt":7,"runningSince":9,"slots":[]}')).toEqual({ startedAt: 7, clock: new Stopwatch(0, 9) });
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
