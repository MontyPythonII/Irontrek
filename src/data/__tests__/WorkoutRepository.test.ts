import * as Formatters from '../../domain/logic/Formatters';
import { isUpToDate } from '../../domain/logic/ScheduleSync';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { NodeSqlExecutor } from '../../testSupport/NodeSqlExecutor';
import { createTestEnvironment, firstValue, flush, TestEnvironment } from '../../testSupport/TestDatabase';
import { AppDatabase } from '../db/AppDatabase';
import { CREATE_STATEMENTS, SCHEMA_VERSION } from '../db/Schema';
import { WorkoutRepository } from '../repository/WorkoutRepository';
import * as SampleData from '../sample/SampleData';
import * as BackupCodec from '../share/BackupCodec';
import * as ShareCodec from '../share/ShareCodec';
import { runStartupTasks } from '../StartupTasks';

const today : LocalDate = LocalDate.of(2026, 10, 4);

let env : TestEnvironment;

beforeEach(async () =>
{
    env = await createTestEnvironment();
});

afterEach(() =>
{
    env.executor.close();
});

async function saveExercise(name : string, weight : number = 100) : Promise<Exercise>
{
    const exercise = Exercise.uniform({ name, sets: 3, value: 8, weight });
    const id = await env.repository.saveExercise(exercise);
    return exercise.copy({ id });
}

async function saveRoutine(name : string, ...slots : Exercise[][]) : Promise<Routine>
{
    const routine = new Routine({ name, slots: slots.map((options) => new RoutineSlot(options)) });
    const id = await env.repository.saveRoutine(routine);
    return (await env.repository.getRoutine(id)) as Routine;
}

// A week that trains the given routine on its first day only.
function weekOf(routine : Routine) : Routine[][]
{
    return [[routine], [], [], [], [], [], []];
}

function progress(exerciseId : number, completedAt : number, sets : ExerciseSet[], weightUnit : WeightUnit = WeightUnit.LBS, date : LocalDate = today) : ProgressEntry
{
    return new ProgressEntry({
        exerciseId,
        routineId: null,
        scheduleId: null,
        date,
        completedAt,
        metric: ExerciseMetric.REPS,
        weightUnit,
        distanceUnit: DistanceUnit.METERS,
        sets
    });
}

describe('WorkoutRepository exercises', () =>
{
    it('saves, snaps weights, trims names, and orders case-insensitively', async () =>
    {
        await env.repository.saveExercise(new Exercise({ name: '  squat ', sets: [new ExerciseSet(5, 102.3, 'heavy'), new ExerciseSet(5, 100.2)] }));
        await saveExercise('Bench');
        await saveExercise('arnold press');
        const all = await env.repository.getAllExercises();
        expect(all.map((exercise) => exercise.name)).toEqual(['arnold press', 'Bench', 'squat']);
        const squat = all[2];
        expect(squat.sets.map((set) => set.weight)).toEqual([102.5, 100]);
        expect(squat.sets[0].note).toBe('heavy');
    });

    it('updates in place, preserving createdAt and rewriting sets', async () =>
    {
        const bench = await saveExercise('Bench');
        const before = await env.executor.first<{ createdAt : number }>('SELECT createdAt FROM exercises WHERE id = ?', [bench.id]);
        env.clock.advance(60_000);
        await env.repository.saveExercise(bench.copy({ name: 'Bench Press', sets: [new ExerciseSet(5, 135)], restSeconds: 120 }));
        const updated = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(updated.name).toBe('Bench Press');
        expect(updated.sets).toEqual([new ExerciseSet(5, 135, '')]);
        expect(updated.restSeconds).toBe(120);
        const after = await env.executor.first<{ createdAt : number }>('SELECT createdAt FROM exercises WHERE id = ?', [bench.id]);
        expect(after?.createdAt).toBe(before?.createdAt);
    });

    it('updates defaults, rest, and resets to uniform sets', async () =>
    {
        const row = await saveExercise('Row');
        await env.repository.updateExerciseDefaults(row.id, [new ExerciseSet(10, 50, 'a'), new ExerciseSet(8, 55)], WeightUnit.KG, DistanceUnit.YARDS);
        await env.repository.updateExerciseRest(row.id, -5);
        let stored = (await env.repository.getExercise(row.id)) as Exercise;
        expect(stored.weightUnit).toBe(WeightUnit.KG);
        expect(stored.distanceUnit).toBe(DistanceUnit.YARDS);
        expect(stored.restSeconds).toBe(0);
        await env.repository.saveExercise(stored.copy({ uniformSets: false }));
        await env.repository.resetExerciseDefaults();
        stored = (await env.repository.getExercise(row.id)) as Exercise;
        expect(stored.uniformSets).toBe(true);
        expect(stored.sets).toEqual([new ExerciseSet(10, 50, 'a'), new ExerciseSet(10, 50, 'a')]);
    });

    it('stores, replaces, and clears a suggested rep range', async () =>
    {
        const id = await env.repository.saveExercise(Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30, repRange: new RepRange(8, 12) }));
        let stored = (await env.repository.getExercise(id)) as Exercise;
        expect(stored.repRange).toEqual(new RepRange(8, 12));
        await env.repository.saveExercise(stored.copy({ repRange: new RepRange(10, 15) }));
        stored = (await env.repository.getExercise(id)) as Exercise;
        expect(stored.repRange).toEqual(new RepRange(10, 15));
        await env.repository.updateExerciseDefaults(id, [new ExerciseSet(14, 25)], WeightUnit.LBS, DistanceUnit.METERS);
        stored = (await env.repository.getExercise(id)) as Exercise;
        expect(stored.repRange).toEqual(new RepRange(10, 15));
        await env.repository.saveExercise(stored.copy({ repRange: null }));
        expect(((await env.repository.getExercise(id)) as Exercise).repRange).toBeNull();
    });

    it('cascades an exercise delete into routines and progress', async () =>
    {
        const bench = await saveExercise('Bench');
        const fly = await saveExercise('Fly');
        const routine = await saveRoutine('Push', [bench, fly], [fly]);
        await env.repository.recordProgress(progress(bench.id, 1, [new ExerciseSet(8, 100)]));
        await env.repository.deleteExercise(bench.id);
        const reloaded = (await env.repository.getRoutine(routine.id)) as Routine;
        expect(reloaded.slots.map((slot) => slot.options.map((option) => option.name))).toEqual([['Fly'], ['Fly']]);
        expect(await env.repository.getAllProgress()).toHaveLength(0);
        expect(await env.executor.all('SELECT * FROM progress_sets')).toHaveLength(0);
    });
});

describe('WorkoutRepository routines and schedules', () =>
{
    it('stores slot order, alternatives, and preferred options', async () =>
    {
        const a = await saveExercise('A');
        const b = await saveExercise('B');
        const c = await saveExercise('C');
        const id = await env.repository.saveRoutine(new Routine({ name: 'Mix', slots: [new RoutineSlot([a, b], 1), RoutineSlot.single(c)] }));
        let routine = (await env.repository.getRoutine(id)) as Routine;
        expect(routine.slots[0].primary.name).toBe('B');
        expect(routine.slots[1].primary.name).toBe('C');
        await env.repository.setPreferredOption(id, 0, a.id);
        routine = (await env.repository.getRoutine(id)) as Routine;
        expect(routine.slots[0].safePreferredIndex).toBe(0);
        expect(routine.slots[0].alternatives.map((option) => option.name)).toEqual(['B']);
    });

    it('keeps exactly one active schedule', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const first = await env.repository.saveSchedule(new Schedule({ name: 'Alpha', isActive: true, startDate: today, days: [[], [routine], [], [], [], [], []] }));
        const second = await env.repository.saveSchedule(new Schedule({ name: 'beta', isActive: true, startDate: today }));
        expect((await env.repository.getActiveSchedule())?.id).toBe(second);
        const all = await env.repository.getAllSchedules();
        expect(all.map((schedule) => [schedule.name, schedule.isActive])).toEqual([['beta', true], ['Alpha', false]]);
        await env.repository.setActiveSchedule(first);
        const active = (await env.repository.getActiveSchedule()) as Schedule;
        expect(active.name).toBe('Alpha');
        expect(active.days[1].map((day) => day.name)).toEqual(['Push']);
        await env.repository.setActiveSchedule(null);
        expect(await env.repository.getActiveSchedule()).toBeNull();
    });

    it('deletes a schedule with only the content nothing else uses', async () =>
    {
        const shared = await saveExercise('Shared');
        const lonely = await saveExercise('Lonely');
        const keepRoutine = await saveRoutine('Keep', [shared]);
        const dropRoutine = await saveRoutine('Drop', [shared], [lonely]);
        const doomed = await env.repository.saveSchedule(new Schedule({ name: 'Doomed', startDate: today, days: [[keepRoutine], [dropRoutine], [], [], [], [], []] }));
        await env.repository.saveSchedule(new Schedule({ name: 'Other', startDate: today, days: [[keepRoutine], [], [], [], [], [], []] }));
        await env.repository.deleteSchedule(doomed, true);
        expect((await env.repository.getAllRoutines()).map((routine) => routine.name)).toEqual(['Keep']);
        expect((await env.repository.getAllExercises()).map((exercise) => exercise.name)).toEqual(['Shared']);
        expect((await env.repository.getAllSchedules()).map((schedule) => schedule.name)).toEqual(['Other']);
    });

    it('deletes only the schedule when asked to keep content', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Only', startDate: today, days: [[routine], [], [], [], [], [], []] }));
        await env.repository.deleteSchedule(id, false);
        expect(await env.repository.getAllSchedules()).toHaveLength(0);
        expect(await env.repository.getAllRoutines()).toHaveLength(1);
    });

    it('imports schedules as new rows and deduplicates identical routines', async () =>
    {
        const bench = Exercise.uniform({ name: 'Bench', sets: 3, value: 8, weight: 100 });
        const push = new Routine({ name: 'Push', slots: [RoutineSlot.single(bench)] });
        const pushCopy = new Routine({ name: 'Push', slots: [RoutineSlot.single(Exercise.uniform({ name: 'Bench', sets: 3, value: 8, weight: 100 }))] });
        const id = await env.repository.importSchedule(new Schedule({ name: 'Shared', startDate: today, days: [[push], [pushCopy], [], [], [], [], []] }), { activate: true });
        const schedule = (await env.repository.getSchedule(id)) as Schedule;
        expect(schedule.isActive).toBe(true);
        expect(schedule.days[0][0].id).toBe(schedule.days[1][0].id);
        expect(await env.repository.getAllRoutines()).toHaveLength(1);
        expect(await env.repository.getAllExercises()).toHaveLength(1);
        await env.repository.importRoutine(push);
        expect(await env.repository.getAllRoutines()).toHaveLength(2);
        expect(await env.repository.getAllExercises()).toHaveLength(2);
    });

    it('rolls back a failed transaction completely', async () =>
    {
        const ghost = Exercise.uniform({ name: 'Ghost', sets: 1, value: 1, weight: 0 }).copy({ id: 999 });
        const routine = new Routine({ name: 'Broken', slots: [RoutineSlot.single(ghost)] });
        await expect(env.repository.saveRoutine(routine)).rejects.toThrow();
        expect(await env.repository.getAllRoutines()).toHaveLength(0);
        expect(await env.repository.isEmpty()).toBe(true);
    });
});

describe('WorkoutRepository tracking', () =>
{
    it('keeps one session per routine and day', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        await env.repository.saveSession(routine.id, null, today, 'first');
        await env.repository.saveSession(routine.id, null, today, 'second');
        expect(await env.repository.loadSession(routine.id, today)).toBe('second');
        expect(await env.executor.all('SELECT * FROM workout_sessions')).toHaveLength(1);
        const ids = await firstValue(env.repository.observeSessionRoutineIds(today));
        expect([...ids]).toEqual([routine.id]);
        await env.repository.saveSession(routine.id, null, today.minusDays(2), 'old');
        await env.repository.pruneSessionsBefore(today.minusDays(1));
        expect(await env.repository.loadSession(routine.id, today.minusDays(2))).toBeNull();
        await env.repository.clearSession(routine.id, today);
        expect(await env.repository.loadSession(routine.id, today)).toBeNull();
    });

    // D4: the dashboard offers "Resume" per routine and day, so the session must be found whichever schedule is active now.
    it('resumes a session after the active schedule changed', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const first = await env.repository.saveSchedule(new Schedule({ name: 'First', startDate: today, days: weekOf(routine) }));
        const second = await env.repository.saveSchedule(new Schedule({ name: 'Second', startDate: today, days: weekOf(routine) }));
        await env.repository.saveSession(routine.id, first, today, 'paused');
        expect(await env.repository.loadSession(routine.id, today)).toBe('paused');
        await env.repository.saveSession(routine.id, second, today, 'continued');
        expect(await env.executor.all('SELECT scheduleId FROM workout_sessions')).toEqual([{ scheduleId: second }]);
        expect(await env.repository.loadSession(routine.id, today)).toBe('continued');
    });

    it('reads the newest row and clears them all when an older database holds one per schedule', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: weekOf(routine) }));
        const insert = 'INSERT INTO workout_sessions (routineId, scheduleId, dateKey, payload, updatedAt) VALUES (?, ?, ?, ?, ?)';
        await env.executor.run(insert, [routine.id, null, today.toString(), 'older', 100]);
        await env.executor.run(insert, [routine.id, scheduleId, today.toString(), 'newer', 200]);
        expect(await env.repository.loadSession(routine.id, today)).toBe('newer');
        await env.repository.clearSession(routine.id, today);
        expect(await env.executor.all('SELECT * FROM workout_sessions')).toHaveLength(0);
    });

    it('replaces a completion for the same routine and day', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.PARTIAL);
        env.clock.advance(1000);
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED);
        await env.repository.recordCompletion(today, null, null, 'Ad hoc', CompletionStatus.SKIPPED);
        await env.repository.recordCompletion(today, null, null, 'Ad hoc', CompletionStatus.PARTIAL);
        const completions = await env.repository.getCompletionsForDate(today);
        expect(completions.map((completion) => [completion.routineName, completion.status.storageKey])).toEqual([['Push', 'completed'], ['Ad hoc', 'partial']]);
        await env.repository.deleteRoutine(routine.id);
        const detached = await env.repository.getCompletionsForDate(today);
        expect(detached[0].routineId).toBeNull();
    });

    it('stores when a workout started and how long it ran, and leaves an untimed one blank', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        env.clock.advance(3_000_000);
        const finishedAt = env.clock.now();
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED, { startedAt: finishedAt - 2_900_000, durationSeconds: 2650 });
        await env.repository.recordCompletion(today, null, null, 'Ad hoc', CompletionStatus.PARTIAL);
        const [timed, untimed] = await env.repository.getCompletionsForDate(today);
        expect([timed.startedAt, timed.completedAt, timed.durationSeconds]).toEqual([finishedAt - 2_900_000, finishedAt, 2650]);
        expect([untimed.startedAt, untimed.durationSeconds]).toEqual([null, null]);
        // Finishing the same routine again that day replaces its outcome, times included.
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.PARTIAL, { startedAt: finishedAt, durationSeconds: 12 });
        const replaced = (await env.repository.getCompletionsForDate(today)).find((completion) => completion.routineId === routine.id);
        expect([replaced?.startedAt, replaced?.durationSeconds]).toEqual([finishedAt, 12]);
    });

    it('stores the times of a logged exercise and of each of its sets', async () =>
    {
        const bench = await saveExercise('Bench');
        const sets = [new ExerciseSet(8, 100, '', false, 40_000), new ExerciseSet(8, 100, '', false, 130_000), new ExerciseSet(8, 100, '', true)];
        await env.repository.recordProgress(progress(bench.id, 150_000, sets).copy({ startedAt: 10_000, durationSeconds: 140 }));
        await env.repository.recordProgress(progress(bench.id, 900_000, [new ExerciseSet(8, 100)], WeightUnit.LBS, today.plusDays(1)));
        const [timed, untimed] = await firstValue(env.repository.observeProgressForExercise(bench.id));
        expect([timed.startedAt, timed.completedAt, timed.durationSeconds]).toEqual([10_000, 150_000, 140]);
        expect(timed.sets.map((set) => set.completedAt)).toEqual([40_000, 130_000, null]);
        expect([untimed.startedAt, untimed.durationSeconds, untimed.sets[0].completedAt]).toEqual([null, null, null]);
    });

    it('records progress and exposes summaries, sparklines, and dates', async () =>
    {
        const bench = await saveExercise('Bench');
        const firstId = await env.repository.recordProgress(progress(bench.id, 1000, [new ExerciseSet(8, 100), new ExerciseSet(8, 400, '', true)]));
        await env.repository.recordProgress(progress(bench.id, 2000, [new ExerciseSet(5, 50)], WeightUnit.KG, today.plusDays(1)));
        const entries = await firstValue(env.repository.observeProgressForExercise(bench.id));
        expect(entries.map((entry) => entry.completedAt)).toEqual([1000, 2000]);
        expect(entries[0].sets[1].skipped).toBe(true);
        const summaries = await firstValue(env.repository.observeProgressSummaries());
        expect(summaries.get(bench.id)).toEqual({ exerciseId: bench.id, sessionCount: 2, lastCompletedAt: 2000, lastDate: today.plusDays(1) });
        const sparklines = await firstValue(env.repository.observeSparklines());
        expect(sparklines.get(bench.id)).toEqual([{ completedAt: 1000, maxWeight: 100 }, { completedAt: 2000, maxWeight: 110 }]);
        const dates = await firstValue(env.repository.observeProgressDates());
        expect([...dates].sort()).toEqual(['2026-10-04', '2026-10-05']);
        expect((await env.repository.getLatestProgress(bench.id))?.completedAt).toBe(2000);
        await env.repository.deleteProgressEntry(firstId);
        expect(await env.repository.getProgressForDate(today)).toHaveLength(0);
        await env.repository.clearProgressForExercise(bench.id);
        expect(await env.repository.getAllProgress()).toHaveLength(0);
    });

    it('pushes fresh values to live queries after commits', async () =>
    {
        const seen : string[][] = [];
        const unsubscribe = env.repository.observeExercises().subscribe((exercises) => seen.push(exercises.map((exercise) => exercise.name)));
        await flush();
        await saveExercise('Bench');
        await flush();
        const row = await saveExercise('Row');
        await flush();
        await env.repository.deleteExercise(row.id);
        await flush();
        unsubscribe();
        await saveExercise('Ignored');
        await flush();
        expect(seen).toEqual([[], ['Bench'], ['Bench', 'Row'], ['Bench']]);
    });

    it('clears progress, completions, and sessions together', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        await env.repository.recordProgress(progress(routine.slots[0].primary.id, 1, [new ExerciseSet(1, 1)]));
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED);
        await env.repository.saveSession(routine.id, null, today, '{}');
        await env.repository.clearAllProgress();
        expect(await env.repository.getAllProgress()).toHaveLength(0);
        expect(await env.repository.getAllCompletions()).toHaveLength(0);
        expect(await env.repository.loadSession(routine.id, today)).toBeNull();
        expect(await env.repository.getAllRoutines()).toHaveLength(1);
    });
});

describe('Data layer audit fixes', () =>
{
    // Makes every statement that starts with the given SQL fail the way a full disk would.
    function failStatements(prefix : string) : jest.SpyInstance
    {
        const run = env.executor.run.bind(env.executor);
        return jest.spyOn(env.executor, 'run').mockImplementation((sql, params) => sql.startsWith(prefix) ? Promise.reject(new Error('disk full')) : run(sql, params));
    }

    function logged(exerciseId : number, routineId : number | null, completedAt : number, date : LocalDate = today) : ProgressEntry
    {
        return progress(exerciseId, completedAt, [new ExerciseSet(8, 100)], WeightUnit.LBS, date).copy({ routineId });
    }

    async function preferredNames(routineId : number) : Promise<string[]>
    {
        return ((await env.repository.getRoutine(routineId)) as Routine).slots.map((slot) => slot.primary.name);
    }

    afterEach(() =>
    {
        jest.restoreAllMocks();
    });

    // D1: deleting an exercise leaves a gap in the stored slot numbers, while a loaded routine numbers its slots without gaps.
    it('remembers the chosen alternative in the right slot after an earlier slot lost its exercise', async () =>
    {
        const squat = await saveExercise('Squat');
        const press = await saveExercise('Press');
        const dip = await saveExercise('Dip');
        const dumbbellRaise = await saveExercise('Dumbbell raise');
        const machineRaise = await saveExercise('Machine raise');
        const routine = await saveRoutine('Legs', [squat], [press, dip], [dumbbellRaise, machineRaise]);
        await env.repository.deleteExercise(squat.id);
        expect(await preferredNames(routine.id)).toEqual(['Press', 'Dumbbell raise']);
        await env.repository.setPreferredOption(routine.id, 1, machineRaise.id);
        expect(await preferredNames(routine.id)).toEqual(['Press', 'Machine raise']);
    });

    it('never resets a slot for an exercise it does not hold', async () =>
    {
        const press = await saveExercise('Press');
        const dip = await saveExercise('Dip');
        const curl = await saveExercise('Curl');
        const stranger = await saveExercise('Stranger');
        const routine = await env.repository.saveRoutine(new Routine({ name: 'Arms', slots: [new RoutineSlot([press, dip], 1), RoutineSlot.single(curl)] }));
        await env.repository.setPreferredOption(routine, 0, stranger.id);
        expect(await preferredNames(routine)).toEqual(['Dip', 'Curl']);
        // A position that is off by one still lands on the slot that holds the exercise.
        await env.repository.setPreferredOption(routine, 1, press.id);
        expect(await preferredNames(routine)).toEqual(['Press', 'Curl']);
    });

    // D2: left on, the flag made summaries and the editor describe every set by the first one, and saving the editor flattened them.
    it('ends "same values for all sets" once a workout leaves the sets different', async () =>
    {
        const bench = await saveExercise('Bench');
        const same = [new ExerciseSet(9, 105), new ExerciseSet(9, 105), new ExerciseSet(9, 105)];
        await env.repository.updateExerciseDefaults(bench.id, same, WeightUnit.LBS, DistanceUnit.METERS);
        expect((await env.repository.getExercise(bench.id))?.uniformSets).toBe(true);
        const different = [new ExerciseSet(9, 105), new ExerciseSet(8, 105), new ExerciseSet(6, 95)];
        await env.repository.updateExerciseDefaults(bench.id, different, WeightUnit.LBS, DistanceUnit.METERS);
        const stored = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(stored.uniformSets).toBe(false);
        expect(stored.sets.map((set) => [set.value, set.weight])).toEqual([[9, 105], [8, 105], [6, 95]]);
    });

    it('describes sets by their values even when an older database still has the uniform flag on', () =>
    {
        const flagged = new Exercise({ name: 'Bench', uniformSets: true, sets: [new ExerciseSet(9, 105), new ExerciseSet(6, 95)] });
        const summary = Formatters.setsSummary(flagged);
        expect(summary).toContain('6–9');
        expect(summary).toContain('95–105');
    });

    // W3: the logged session, the new defaults and the remembered alternative are one unit of work.
    it('stores a completed exercise in one transaction', async () =>
    {
        const dumbbell = await saveExercise('Dumbbell raise');
        const machine = await saveExercise('Machine raise');
        const routine = await saveRoutine('Calves', [dumbbell, machine]);
        const defaults = [new ExerciseSet(12, 110), new ExerciseSet(10, 110), new ExerciseSet(8, 110)];
        const id = await env.repository.recordExerciseResult({ entry: logged(machine.id, routine.id, 1000), defaults, rememberSlot: 0 });
        expect((await env.repository.getAllProgress()).map((entry) => entry.id)).toEqual([id]);
        expect(((await env.repository.getExercise(machine.id)) as Exercise).sets.map((set) => set.value)).toEqual([12, 10, 8]);
        expect(await preferredNames(routine.id)).toEqual(['Machine raise']);
    });

    it('leaves nothing behind when storing a completed exercise fails part-way', async () =>
    {
        const bench = await saveExercise('Bench');
        const routine = await saveRoutine('Push', [bench]);
        failStatements('INSERT INTO exercise_sets');
        await expect(env.repository.recordExerciseResult({ entry: logged(bench.id, routine.id, 1000), defaults: [new ExerciseSet(5, 200)], rememberSlot: null })).rejects.toThrow('disk full');
        jest.restoreAllMocks();
        expect(await env.repository.getAllProgress()).toHaveLength(0);
        expect(((await env.repository.getExercise(bench.id)) as Exercise).sets.map((set) => set.weight)).toEqual([100, 100, 100]);
    });

    it('undoes a completed exercise, giving back its sets, units and uniform flag', async () =>
    {
        const bench = await saveExercise('Bench');
        const original = (await env.repository.getExercise(bench.id)) as Exercise;
        const entry = logged(bench.id, null, 1000).copy({ weightUnit: WeightUnit.KG });
        const id = await env.repository.recordExerciseResult({ entry, defaults: [new ExerciseSet(8, 45), new ExerciseSet(6, 50)], rememberSlot: null });
        expect(((await env.repository.getExercise(bench.id)) as Exercise).uniformSets).toBe(false);
        await env.repository.revertExerciseResult(id, original);
        const restored = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(restored.uniformSets).toBe(true);
        expect(restored.weightUnit).toBe(WeightUnit.LBS);
        expect(restored.sets.map((set) => [set.value, set.weight])).toEqual([[8, 100], [8, 100], [8, 100]]);
        expect(await env.repository.getAllProgress()).toHaveLength(0);
    });

    // D5: SQLite has already rolled back after some failures, so the rollback throws too and used to replace the real error.
    it('reports the failure that aborted a write even when the rollback fails as well', async () =>
    {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const exec = env.executor.exec.bind(env.executor);
        jest.spyOn(env.executor, 'exec').mockImplementation(async (sql) =>
        {
            await exec(sql);
            if (sql === 'ROLLBACK')
            {
                throw new Error('cannot rollback - no transaction is active');
            }
        });
        failStatements('INSERT INTO exercises');
        await expect(env.repository.saveExercise(Exercise.uniform({ name: 'Bench', sets: 1, value: 1, weight: 0 }))).rejects.toThrow('disk full');
        expect(warn).toHaveBeenCalled();
        jest.restoreAllMocks();
        await saveExercise('Row');
        expect((await env.repository.getAllExercises()).map((exercise) => exercise.name)).toEqual(['Row']);
    });

    // P1: a session back-filled for an earlier day is saved after newer ones and must still sort by its day.
    it('orders history by the day a session belongs to, not by when it was saved', async () =>
    {
        const bench = await saveExercise('Bench');
        await env.repository.recordProgress(progress(bench.id, 1000, [new ExerciseSet(8, 110)]));
        await env.repository.recordProgress(progress(bench.id, 2000, [new ExerciseSet(8, 100)], WeightUnit.LBS, today.minusDays(3)));
        const entries = await firstValue(env.repository.observeProgressForExercise(bench.id));
        expect(entries.map((entry) => entry.date.toString())).toEqual(['2026-10-01', '2026-10-04']);
        expect((await env.repository.getLatestProgress(bench.id))?.date.toString()).toBe('2026-10-04');
        const summaries = await firstValue(env.repository.observeProgressSummaries());
        expect(summaries.get(bench.id)?.lastDate?.toString()).toBe('2026-10-04');
        const sparklines = await firstValue(env.repository.observeSparklines());
        expect(sparklines.get(bench.id)?.map((point) => point.maxWeight)).toEqual([100, 110]);
    });

    // P2: the day's outcome follows what is still logged for the routine.
    it('downgrades, then removes, a routine\'s outcome as its logged exercises are deleted', async () =>
    {
        const bench = await saveExercise('Bench');
        const fly = await saveExercise('Fly');
        const routine = await saveRoutine('Push', [bench], [fly]);
        const other = await saveRoutine('Pull', [await saveExercise('Row')]);
        const first = await env.repository.recordProgress(logged(bench.id, routine.id, 1000));
        const second = await env.repository.recordProgress(logged(fly.id, routine.id, 2000));
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED);
        await env.repository.recordCompletion(today, null, other.id, 'Pull', CompletionStatus.SKIPPED);
        const statuses = async () : Promise<string[]> => (await env.repository.getCompletionsForDate(today)).map((completion) => `${completion.routineName}:${completion.status.storageKey}`).sort();
        await env.repository.deleteProgressEntry(first);
        expect(await statuses()).toEqual(['Pull:skipped', 'Push:partial']);
        await env.repository.deleteProgressEntry(second);
        expect(await statuses()).toEqual(['Pull:skipped']);
    });

    // D3: a restore used to stamp every completion with the time of the restore.
    it('keeps the time a workout was finished through a backup and restore', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED);
        const finishedAt = (await env.repository.getAllCompletions())[0].completedAt;
        const text = BackupCodec.encode({
            exportedAt: 1,
            exercises: await env.repository.getAllExercises(),
            routines: await env.repository.getAllRoutines(),
            schedules: [],
            completions: await env.repository.getAllCompletions(),
            progress: []
        });
        env.clock.advance(86_400_000);
        const data = BackupCodec.decode(text, today);
        await env.repository.deleteEverything();
        await env.repository.restoreEverything(data.exercises, data.routines, data.schedules, data.completions, data.progress);
        expect((await env.repository.getAllCompletions()).map((completion) => completion.completedAt)).toEqual([finishedAt]);
    });
});

describe('Warm-ups, bodyweight, muscle groups and supersets in storage', () =>
{
    const warm = (reps : number, weight : number) : ExerciseSet => new ExerciseSet(reps, weight, '', false, null, true);

    async function saveTagged(name : string, ...muscleGroups : MuscleGroup[]) : Promise<Exercise>
    {
        const exercise = Exercise.uniform({ name, sets: 3, value: 8, weight: 100, muscleGroups });
        return exercise.copy({ id: await env.repository.saveExercise(exercise) });
    }

    function logged(exerciseId : number, sets : ExerciseSet[], date : LocalDate = today, completedAt : number = 1000) : ProgressEntry
    {
        return progress(exerciseId, completedAt, sets, WeightUnit.LBS, date);
    }

    it('stores an exercise\'s warm-up sets, bodyweight flag and muscle groups', async () =>
    {
        const squat = new Exercise({ name: 'Squat', barExercise: true, muscleGroups: [MuscleGroup.QUADS, MuscleGroup.GLUTES], sets: [warm(5, 95), warm(3, 135), new ExerciseSet(5, 185), new ExerciseSet(5, 185)] });
        const dips = Exercise.uniform({ name: 'Dips', sets: 3, value: 8, weight: 25, bodyweight: true, muscleGroups: [MuscleGroup.CHEST] });
        const squatId = await env.repository.saveExercise(squat);
        const dipsId = await env.repository.saveExercise(dips);
        const storedSquat = (await env.repository.getExercise(squatId)) as Exercise;
        expect(storedSquat.sets).toEqual(squat.sets);
        expect([storedSquat.setCount, storedSquat.warmupCount, storedSquat.bodyweight]).toEqual([2, 2, false]);
        expect(storedSquat.muscleGroups).toEqual([MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        const storedDips = (await env.repository.getExercise(dipsId)) as Exercise;
        expect([storedDips.bodyweight, storedDips.muscleGroups]).toEqual([true, [MuscleGroup.CHEST]]);
        expect(await env.executor.all('SELECT bodyweight, muscleGroups FROM exercises ORDER BY id')).toEqual([{ bodyweight: 0, muscleGroups: 'glutes,quads' }, { bodyweight: 1, muscleGroups: 'chest' }]);
        // Editing takes the tags and the warm-ups away again.
        await env.repository.saveExercise(storedSquat.copy({ muscleGroups: [], sets: storedSquat.workingSets }));
        const edited = (await env.repository.getExercise(squatId)) as Exercise;
        expect([edited.muscleGroups, edited.warmupCount]).toEqual([[], 0]);
    });

    it('stores which slots of a routine are linked', async () =>
    {
        const [squat, curl, raise, lunge] = [await saveExercise('Squat'), await saveExercise('Curl'), await saveExercise('Raise'), await saveExercise('Lunge')];
        const id = await env.repository.saveRoutine(new Routine({
            name: 'Legs',
            slots: [RoutineSlot.single(squat), new RoutineSlot([curl, lunge], 1, 1), new RoutineSlot([raise], 0, 1)]
        }));
        const stored = (await env.repository.getRoutine(id)) as Routine;
        expect(stored.groups).toEqual([0, 1, 1]);
        expect(stored.blockOf(1)).toEqual([1, 2]);
        expect(stored.slots[1].primary.name).toBe('Lunge');
        // Every option of a slot carries the slot's group.
        expect(await env.executor.all('SELECT slotOrder, supersetGroup FROM routine_exercises WHERE routineId = ? ORDER BY slotOrder, altOrder', [id])).toEqual([
            { slotOrder: 0, supersetGroup: 0 },
            { slotOrder: 1, supersetGroup: 1 },
            { slotOrder: 1, supersetGroup: 1 },
            { slotOrder: 2, supersetGroup: 1 }
        ]);
        await env.repository.saveRoutine(stored.copy({ slots: stored.slots.map((slot) => slot.copy({ group: 0 })) }));
        expect(((await env.repository.getRoutine(id)) as Routine).hasSupersets).toBe(false);
    });

    it('ends a superset when the exercise in the middle of it is deleted', async () =>
    {
        const [curl, raise] = [await saveExercise('Curl'), await saveExercise('Raise')];
        const id = await env.repository.saveRoutine(new Routine({ name: 'Legs', slots: [new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1)] }));
        await env.repository.deleteExercise(raise.id);
        const stored = (await env.repository.getRoutine(id)) as Routine;
        expect(stored.slots.map((slot) => slot.primary.name)).toEqual(['Curl']);
        expect(stored.hasSupersets).toBe(false);
    });

    it('keeps "same values for all sets" on while only the warm-ups differ from the working sets', async () =>
    {
        const bench = await saveExercise('Bench');
        await env.repository.updateExerciseDefaults(bench.id, [warm(5, 45), warm(3, 75), new ExerciseSet(8, 105), new ExerciseSet(8, 105)], WeightUnit.LBS, DistanceUnit.METERS);
        let stored = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(stored.uniformSets).toBe(true);
        expect(stored.sets.map((set) => set.warmup)).toEqual([true, true, false, false]);
        await env.repository.updateExerciseDefaults(bench.id, [warm(5, 45), new ExerciseSet(8, 105), new ExerciseSet(6, 105)], WeightUnit.LBS, DistanceUnit.METERS);
        stored = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(stored.uniformSets).toBe(false);
    });

    it('leaves warm-ups as they are when the working sets are reset to the first one', async () =>
    {
        const bench = await saveExercise('Bench');
        await env.repository.updateExerciseDefaults(bench.id, [warm(5, 45), new ExerciseSet(8, 105), new ExerciseSet(6, 95)], WeightUnit.LBS, DistanceUnit.METERS);
        await env.repository.resetExerciseDefaults();
        const stored = (await env.repository.getExercise(bench.id)) as Exercise;
        expect(stored.uniformSets).toBe(true);
        expect(stored.sets).toEqual([warm(5, 45), new ExerciseSet(8, 105), new ExerciseSet(8, 105)]);
    });

    it('logs a warm-up set as one and keeps it out of the progress grid', async () =>
    {
        const bench = await saveExercise('Bench');
        await env.repository.recordProgress(logged(bench.id, [warm(5, 300).copy({ completedAt: 500 }), new ExerciseSet(8, 100, '', false, 800)]));
        const [entry] = await env.repository.getProgressForDate(today);
        expect(entry.sets.map((set) => [set.warmup, set.completedAt])).toEqual([[true, 500], [false, 800]]);
        // The sparkline shows the best working weight, not the heavier warm-up.
        const sparklines = await firstValue(env.repository.observeSparklines());
        expect(sparklines.get(bench.id)?.map((point) => point.maxWeight)).toEqual([100]);
    });

    it('counts the working sets each tagged exercise got on each day', async () =>
    {
        const bench = await saveTagged('Bench', MuscleGroup.CHEST, MuscleGroup.TRICEPS);
        const squat = await saveTagged('Squat', MuscleGroup.QUADS);
        const untagged = await saveExercise('Mystery');
        const done = new ExerciseSet(8, 100);
        await env.repository.recordProgress(logged(bench.id, [warm(5, 45), done, done, new ExerciseSet(8, 100, '', true)]));
        await env.repository.recordProgress(logged(squat.id, [done, done, done], today.minusDays(1)));
        await env.repository.recordProgress(logged(squat.id, [done], today.minusDays(9)));
        await env.repository.recordProgress(logged(untagged.id, [done, done]));
        const counts = await firstValue(env.repository.observeMuscleSetCounts(today.minusDays(7), today));
        const rows = counts.map((count) => [count.date.toString(), count.groups.map((group) => group.storageKey), count.sets]).sort();
        expect(rows).toEqual([
            ['2026-10-03', ['quads'], 3],
            ['2026-10-04', ['chest', 'triceps'], 2]
        ]);
    });

    it('counts two sessions of one exercise on a day together, and follows a change of tags', async () =>
    {
        const bench = await saveTagged('Bench', MuscleGroup.CHEST);
        const done = new ExerciseSet(8, 100);
        await env.repository.recordProgress(logged(bench.id, [done, done], today, 1000));
        await env.repository.recordProgress(logged(bench.id, [done], today, 2000));
        const seen : [string[], number][][] = [];
        const unsubscribe = env.repository.observeMuscleSetCounts(today, today).subscribe((counts) => seen.push(counts.map((count) => [count.groups.map((group) => group.storageKey), count.sets])));
        await flush();
        await env.repository.saveExercise(bench.copy({ muscleGroups: [MuscleGroup.SHOULDERS] }));
        await flush();
        unsubscribe();
        expect(seen).toEqual([[[['chest'], 3]], [[['shoulders'], 3]]]);
    });

    it('lists when the other exercises\' sets were done on the days an exercise was trained', async () =>
    {
        const [curl, raise, squat] = [await saveExercise('Curl'), await saveExercise('Raise'), await saveExercise('Squat')];
        const at = (seconds : number) : ExerciseSet => new ExerciseSet(8, 100, '', false, seconds * 1000);
        await env.repository.recordProgress(logged(curl.id, [at(0), at(200)]));
        await env.repository.recordProgress(logged(raise.id, [at(120), at(330), new ExerciseSet(8, 100, '', true), new ExerciseSet(8, 100)]));
        // Another day's sets are not this day's neighbours, and a day the exercise was not trained is left out.
        await env.repository.recordProgress(logged(squat.id, [at(50)], today.minusDays(1)));
        await env.repository.recordProgress(logged(curl.id, [at(900)], today.minusDays(3)));
        const neighbours = await firstValue(env.repository.observeNeighbourSetTimes(curl.id));
        expect([...neighbours.keys()].sort()).toEqual(['2026-10-04']);
        expect([...(neighbours.get('2026-10-04') ?? [])].sort((a, b) => a - b)).toEqual([120_000, 330_000]);
        expect((await firstValue(env.repository.observeNeighbourSetTimes(squat.id))).size).toBe(0);
    });

    it('moves the end of a finished workout, with its length', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const startedAt = env.clock.now();
        env.clock.advance(4 * 3_600_000);
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED, { startedAt, durationSeconds: 14_400 });
        const [late] = await env.repository.getCompletionsForDate(today);
        const seen : (number | null)[][] = [];
        const unsubscribe = env.repository.observeCompletions().subscribe((completions) => seen.push(completions.map((completion) => completion.durationSeconds)));
        await flush();
        await env.repository.updateCompletionEnd(late.id, startedAt + 3_000_000, 3000);
        await flush();
        unsubscribe();
        const [moved] = await env.repository.getCompletionsForDate(today);
        expect([moved.startedAt, moved.completedAt, moved.durationSeconds, moved.status]).toEqual([startedAt, startedAt + 3_000_000, 3000, CompletionStatus.COMPLETED]);
        expect(seen).toEqual([[14_400], [3000]]);
    });

    it('stamps a workout that was marked done late with the time it really ended', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        const startedAt = env.clock.now();
        env.clock.advance(5 * 3_600_000);
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED, { startedAt, durationSeconds: 2400 }, startedAt + 2_700_000);
        const [completion] = await env.repository.getCompletionsForDate(today);
        expect([completion.completedAt, completion.durationSeconds]).toEqual([startedAt + 2_700_000, 2400]);
    });

    it('seeds the sample plan with each building block once', async () =>
    {
        await SampleData.seed(env.repository, true, today);
        const exercises = await env.repository.getAllExercises();
        expect(exercises.every((exercise) => exercise.muscleGroups.length > 0)).toBe(true);
        expect(exercises.filter((exercise) => exercise.bodyweight).map((exercise) => exercise.name)).toEqual(['Hanging Leg Raises', 'Pull-ups']);
        expect(exercises.filter((exercise) => exercise.warmupCount > 0).map((exercise) => [exercise.name, exercise.warmupCount, exercise.setCount, exercise.uniformSets])).toEqual([['Barbell Back Squat', 2, 4, true]]);
        const routines = await env.repository.getAllRoutines();
        expect(routines.filter((routine) => routine.hasSupersets).map((routine) => routine.name)).toEqual(['Leg Day']);
        const legDay = routines.find((routine) => routine.name === 'Leg Day') as Routine;
        expect(legDay.groups).toEqual([0, 0, 0, 1, 1]);
        expect(legDay.blockOf(4).map((index) => legDay.slots[index].primary.name)).toEqual(['Leg Curl', 'Standing Calf Raises']);
    });
});

describe('Backup and startup', () =>
{
    it('round-trips the whole database through a backup file', async () =>
    {
        await SampleData.seed(env.repository, true, today);
        const exercises = await env.repository.getAllExercises();
        const bench = exercises.find((exercise) => exercise.name === 'Barbell Bench Press') as Exercise;
        const routines = await env.repository.getAllRoutines();
        const pushDay = routines.find((routine) => routine.name === 'Push Day') as Routine;
        await env.repository.recordProgress(progress(bench.id, 5000, [new ExerciseSet(8, 135), new ExerciseSet(8, 0, '', true)]).copy({ routineId: pushDay.id }));
        await env.repository.recordCompletion(today, null, pushDay.id, 'Push Day', CompletionStatus.PARTIAL);
        const text = BackupCodec.encode({
            exportedAt: 42,
            exercises,
            routines,
            schedules: await env.repository.getAllSchedules(),
            completions: await env.repository.getAllCompletions(),
            progress: await env.repository.getAllProgress()
        });
        expect(JSON.parse(text).app).toBe('irontrek');
        await env.repository.deleteEverything();
        expect(await env.repository.isEmpty()).toBe(true);
        const data = BackupCodec.decode(text, today);
        expect(data.exportedAt).toBe(42);
        await env.repository.restoreEverything(data.exercises, data.routines, data.schedules, data.completions, data.progress);
        expect(await env.repository.getAllExercises()).toHaveLength(exercises.length);
        const restoredSchedule = (await env.repository.getActiveSchedule()) as Schedule;
        expect(restoredSchedule.name).toBe('Hypertrophy Block A');
        expect(restoredSchedule.days.map((day) => day.map((routine) => routine.name))).toEqual([[], ['Push Day'], ['Pull Day'], ['Core & Mobility'], ['Leg Day'], ['Upper Body'], []]);
        const restoredPush = restoredSchedule.days[1][0];
        expect(restoredPush.slots[1].options.map((option) => option.name)).toEqual(['Incline Dumbbell Press', 'Machine Chest Press']);
        const restoredProgress = await env.repository.getAllProgress();
        expect(restoredProgress).toHaveLength(1);
        expect(restoredProgress[0].routineId).toBe(restoredPush.id);
        expect(restoredProgress[0].sets[1].skipped).toBe(true);
        const restoredCompletions = await env.repository.getAllCompletions();
        expect(restoredCompletions[0].routineId).toBe(restoredPush.id);
        expect(restoredCompletions[0].status).toBe(CompletionStatus.PARTIAL);
    });

    it('restores supersets, warm-ups, bodyweight exercises and muscle groups from a backup file', async () =>
    {
        await SampleData.seed(env.repository, true, today);
        const squat = (await env.repository.getAllExercises()).find((exercise) => exercise.name === 'Barbell Back Squat') as Exercise;
        await env.repository.recordProgress(progress(squat.id, 5000, [new ExerciseSet(5, 95, '', false, 4000, true), new ExerciseSet(6, 185, '', false, 4500)]));
        const text = BackupCodec.encode({
            exportedAt: 42,
            exercises: await env.repository.getAllExercises(),
            routines: await env.repository.getAllRoutines(),
            schedules: await env.repository.getAllSchedules(),
            completions: await env.repository.getAllCompletions(),
            progress: await env.repository.getAllProgress()
        });
        await env.repository.deleteEverything();
        const data = BackupCodec.decode(text, today);
        await env.repository.restoreEverything(data.exercises, data.routines, data.schedules, data.completions, data.progress);
        const restored = await env.repository.getAllExercises();
        const restoredSquat = restored.find((exercise) => exercise.name === 'Barbell Back Squat') as Exercise;
        expect(restoredSquat.sets.map((set) => [set.value, set.weight, set.warmup])).toEqual([[5, 95, true], [3, 135, true], [6, 185, false], [6, 185, false], [6, 185, false], [6, 185, false]]);
        expect(restoredSquat.muscleGroups).toEqual([MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        expect(restored.filter((exercise) => exercise.bodyweight).map((exercise) => exercise.name)).toEqual(['Hanging Leg Raises', 'Pull-ups']);
        const legDay = (await env.repository.getAllRoutines()).find((routine) => routine.name === 'Leg Day') as Routine;
        expect(legDay.groups).toEqual([0, 0, 0, 1, 1]);
        const [entry] = await env.repository.getAllProgress();
        expect(entry.sets.map((set) => [set.warmup, set.completedAt])).toEqual([[true, 4000], [false, 4500]]);
    });

    it('carries rep ranges through a backup file', async () =>
    {
        const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30, repRange: new RepRange(8, 12) }).copy({ id: 4 });
        const plain = Exercise.uniform({ name: 'Plank', sets: 1, value: 45, weight: 0, metric: ExerciseMetric.TIME }).copy({ id: 5 });
        const text = BackupCodec.encode({ exportedAt: 1, exercises: [curl, plain], routines: [], schedules: [], completions: [], progress: [] });
        const data = BackupCodec.decode(text, today);
        expect(data.exercises.map((exercise) => exercise.repRange)).toEqual([new RepRange(8, 12), null]);
        await env.repository.restoreEverything(data.exercises, [], [], [], []);
        const restored = await env.repository.getAllExercises();
        expect(restored.find((exercise) => exercise.name === 'Curl')?.repRange).toEqual(new RepRange(8, 12));
    });

    it('carries workout, exercise and set times through a backup file', async () =>
    {
        const bench = await saveExercise('Bench');
        const routine = await saveRoutine('Push', [bench]);
        const sets = [new ExerciseSet(8, 100, '', false, 40_000), new ExerciseSet(8, 100, '', false, 130_000)];
        await env.repository.recordProgress(progress(bench.id, 150_000, sets).copy({ routineId: routine.id, startedAt: 10_000, durationSeconds: 140 }));
        await env.repository.recordCompletion(today, null, routine.id, 'Push', CompletionStatus.COMPLETED, { startedAt: 5000, durationSeconds: 150 });
        const text = BackupCodec.encode({
            exportedAt: 1,
            exercises: await env.repository.getAllExercises(),
            routines: await env.repository.getAllRoutines(),
            schedules: [],
            completions: await env.repository.getAllCompletions(),
            progress: await env.repository.getAllProgress()
        });
        const data = BackupCodec.decode(text, today);
        await env.repository.deleteEverything();
        await env.repository.restoreEverything(data.exercises, data.routines, data.schedules, data.completions, data.progress);
        const [completion] = await env.repository.getAllCompletions();
        expect([completion.startedAt, completion.durationSeconds]).toEqual([5000, 150]);
        const [entry] = await env.repository.getAllProgress();
        expect([entry.startedAt, entry.durationSeconds]).toEqual([10_000, 140]);
        expect(entry.sets.map((set) => set.completedAt)).toEqual([40_000, 130_000]);
    });

    it('reads a backup written before workouts were timed', () =>
    {
        const text = JSON.stringify({
            app: 'irontrek',
            type: 'backup',
            version: 1,
            exercises: [{ id: 1, name: 'Bench', sets: [{ value: 8, weight: 100 }] }],
            completions: [{ date: '2026-10-04', routineName: 'Push', status: 'completed', completedAt: 77 }],
            progress: [{ exerciseId: 1, date: '2026-10-04', completedAt: 66, sets: [{ value: 8, weight: 100 }] }]
        });
        const data = BackupCodec.decode(text, today);
        expect([data.completions[0].completedAt, data.completions[0].startedAt, data.completions[0].durationSeconds]).toEqual([77, null, null]);
        expect([data.progress[0].startedAt, data.progress[0].durationSeconds, data.progress[0].sets[0].completedAt]).toEqual([null, null, null]);
    });

    it('rejects files that are not backups', () =>
    {
        expect(() => BackupCodec.decode('nope')).toThrow('This file is not an IronTrek backup.');
        expect(() => BackupCodec.decode('{"type":"routine"}')).toThrow('This file is not an IronTrek backup.');
        const empty = BackupCodec.decode('{"type":"backup"}');
        expect(empty.exercises).toHaveLength(0);
    });

    it('leaves a fresh install empty', async () =>
    {
        await runStartupTasks(env.repository, env.settings, today);
        expect(await env.repository.isEmpty()).toBe(true);
        expect(await env.repository.getActiveSchedule()).toBeNull();
    });

    it('adds the sample plan only when asked, alongside existing data', async () =>
    {
        await saveExercise('Mine');
        await runStartupTasks(env.repository, env.settings, today);
        expect(await env.repository.getAllExercises()).toHaveLength(1);
        await SampleData.seed(env.repository, true, today);
        const active = (await env.repository.getActiveSchedule()) as Schedule;
        expect(active.startDate.toString()).toBe('2026-10-04');
        expect(active.activeDayCount).toBe(5);
        expect((await env.repository.getAllRoutines()).length).toBe(5);
        expect((await env.repository.getAllExercises()).length).toBe(26);
    });
});

describe('Schema migration', () =>
{
    // Schema version 1 as Room created it: today's tables without the columns later migrations added. The columns added up to version 4 are nullable, which is what tells the set-level completedAt apart from the NOT NULL ones version 1 already had; the ones version 5 added carry a default instead.
    function versionOneStatement(statement : string) : string
    {
        return statement
            .replace(/, `(repRangeMin|repRangeMax|syncId|syncBase|startedAt|durationSeconds|completedAt)` [A-Z]+\b(?! NOT NULL)/g, '')
            .replace(/, `(bodyweight|muscleGroups|warmup|supersetGroup)` [A-Z]+ NOT NULL DEFAULT (0|'')/g, '');
    }

    async function createVersionOneDatabase(executor : NodeSqlExecutor) : Promise<void>
    {
        for (const statement of CREATE_STATEMENTS)
        {
            await executor.exec(versionOneStatement(statement));
        }
        await executor.run(
            'INSERT INTO exercises (name, description, metric, uniformSets, barExercise, weightUnit, distanceUnit, restSeconds, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ['Squat', 'Low bar', 'reps', 1, 1, 'lbs', 'm', 90, 1]
        );
        await executor.run('INSERT INTO exercise_sets (exerciseId, setNumber, value, weight, note) VALUES (1, 0, 5, 225, ?)', ['top']);
        await executor.run(
            'INSERT INTO exercises (name, description, metric, uniformSets, barExercise, weightUnit, distanceUnit, restSeconds, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ['Deadlift', '', 'reps', 1, 1, 'lbs', 'm', 120, 2]
        );
        await executor.run('INSERT INTO routines (name, description, createdAt) VALUES (?, ?, ?)', ['Legs', '', 3]);
        await executor.run('INSERT INTO schedules (name, isActive, startDate, endDate, createdAt) VALUES (?, ?, ?, ?, ?)', ['Plan', 1, '2026-10-01', null, 4]);
        await executor.exec('PRAGMA user_version = 1');
    }

    it('upgrades a version 1 database in place, keeping its exercises', async () =>
    {
        const executor = new NodeSqlExecutor();
        try
        {
            await createVersionOneDatabase(executor);
            const repository = new WorkoutRepository(await AppDatabase.open(executor));
            const squat = (await repository.getAllExercises()).find((exercise) => exercise.name === 'Squat') as Exercise;
            expect(squat.name).toBe('Squat');
            expect(squat.restSeconds).toBe(90);
            expect(squat.sets).toEqual([new ExerciseSet(5, 225, 'top')]);
            expect(squat.repRange).toBeNull();
            await repository.saveExercise(squat.copy({ repRange: new RepRange(3, 5) }));
            expect(((await repository.getExercise(squat.id)) as Exercise).repRange).toEqual(new RepRange(3, 5));
            expect((await executor.first<{ user_version : number }>('PRAGMA user_version'))?.user_version).toBe(SCHEMA_VERSION);
        }
        finally
        {
            executor.close();
        }
    });

    it('gives every existing exercise, routine and schedule its own sync id when upgrading', async () =>
    {
        const executor = new NodeSqlExecutor();
        try
        {
            await createVersionOneDatabase(executor);
            const repository = new WorkoutRepository(await AppDatabase.open(executor));
            const ids = [
                ...(await repository.getAllExercises()).map((exercise) => exercise.syncId),
                ...(await repository.getAllRoutines()).map((routine) => routine.syncId),
                ...(await repository.getAllSchedules()).map((schedule) => schedule.syncId)
            ];
            expect(ids).toHaveLength(4);
            ids.forEach((id) => expect(id).toMatch(/^[0-9a-f]{16}$/));
            expect(new Set(ids).size).toBe(4);
        }
        finally
        {
            executor.close();
        }
    });

    it('keeps history logged before workouts were timed and can time new workouts after upgrading', async () =>
    {
        const executor = new NodeSqlExecutor();
        try
        {
            await createVersionOneDatabase(executor);
            await executor.run('INSERT INTO workout_completions (dateKey, scheduleId, routineId, routineName, status, completedAt) VALUES (?, NULL, 1, ?, ?, ?)', ['2026-10-03', 'Legs', 'completed', 500]);
            await executor.run('INSERT INTO exercise_progress (exerciseId, routineId, scheduleId, dateKey, completedAt, metric, weightUnit, distanceUnit) VALUES (1, 1, NULL, ?, ?, ?, ?, ?)', ['2026-10-03', 400, 'reps', 'lbs', 'm']);
            await executor.run('INSERT INTO progress_sets (progressId, setNumber, value, weight, skipped) VALUES (1, 0, 5, 225, 0)');
            const repository = new WorkoutRepository(await AppDatabase.open(executor));
            const [oldCompletion] = await repository.getAllCompletions();
            expect([oldCompletion.completedAt, oldCompletion.startedAt, oldCompletion.durationSeconds]).toEqual([500, null, null]);
            const [oldEntry] = await repository.getAllProgress();
            expect([oldEntry.startedAt, oldEntry.durationSeconds, oldEntry.sets[0].completedAt]).toEqual([null, null, null]);

            await repository.recordCompletion(today, null, 1, 'Legs', CompletionStatus.COMPLETED, { startedAt: 1000, durationSeconds: 90 });
            await repository.recordProgress(progress(1, 3000, [new ExerciseSet(5, 225, '', false, 2000)]).copy({ startedAt: 1500, durationSeconds: 60 }));
            expect((await repository.getCompletionsForDate(today)).map((completion) => completion.durationSeconds)).toEqual([90]);
            const newEntry = (await repository.getProgressForDate(today))[0];
            expect([newEntry.startedAt, newEntry.durationSeconds, newEntry.sets[0].completedAt]).toEqual([1500, 60, 2000]);
        }
        finally
        {
            executor.close();
        }
    });

    it('reads rows from before version 5 as working sets, loaded exercises and unlinked slots, and can use all of them afterwards', async () =>
    {
        const executor = new NodeSqlExecutor();
        try
        {
            await createVersionOneDatabase(executor);
            await executor.run('INSERT INTO routine_exercises (routineId, exerciseId, slotOrder, altOrder, preferred) VALUES (1, 1, 0, 0, 1)');
            await executor.run('INSERT INTO routine_exercises (routineId, exerciseId, slotOrder, altOrder, preferred) VALUES (1, 2, 1, 0, 1)');
            await executor.run('INSERT INTO exercise_sets (exerciseId, setNumber, value, weight, note) VALUES (2, 0, 3, 315, ?)', ['']);
            await executor.run('INSERT INTO exercise_progress (exerciseId, routineId, scheduleId, dateKey, completedAt, metric, weightUnit, distanceUnit) VALUES (1, 1, NULL, ?, ?, ?, ?, ?)', ['2026-10-03', 400, 'reps', 'lbs', 'm']);
            await executor.run('INSERT INTO progress_sets (progressId, setNumber, value, weight, skipped) VALUES (1, 0, 5, 225, 0)');
            const repository = new WorkoutRepository(await AppDatabase.open(executor));
            const squat = (await repository.getAllExercises()).find((exercise) => exercise.name === 'Squat') as Exercise;
            expect([squat.bodyweight, squat.muscleGroups, squat.warmupCount, squat.sets[0].warmup]).toEqual([false, [], 0, false]);
            const legs = (await repository.getAllRoutines())[0];
            expect(legs.groups).toEqual([0, 0]);
            expect((await repository.getAllProgress())[0].sets[0].warmup).toBe(false);
            expect(await firstValue(repository.observeMuscleSetCounts(LocalDate.of(2026, 10, 1), today))).toEqual([]);

            await repository.saveExercise(squat.copy({ muscleGroups: [MuscleGroup.QUADS], sets: [new ExerciseSet(5, 135, '', false, null, true), ...squat.sets] }));
            await repository.saveRoutine(legs.copy({ slots: legs.slots.map((slot) => slot.copy({ group: 1 })) }));
            const upgraded = (await repository.getExercise(squat.id)) as Exercise;
            expect([upgraded.warmupCount, upgraded.setCount, upgraded.muscleGroups]).toEqual([1, 1, [MuscleGroup.QUADS]]);
            expect(((await repository.getRoutine(legs.id)) as Routine).groups).toEqual([1, 1]);
            // The set logged before the upgrade now counts toward the muscle group the exercise was tagged with.
            expect((await firstValue(repository.observeMuscleSetCounts(LocalDate.of(2026, 10, 1), today))).map((count) => count.sets)).toEqual([1]);
        }
        finally
        {
            executor.close();
        }
    });

    it('reopens a current database without replaying migrations', async () =>
    {
        await env.repository.saveExercise(Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 30, repRange: new RepRange(8, 12) }));
        const reopened = new WorkoutRepository(await AppDatabase.open(env.executor));
        expect((await reopened.getAllExercises())[0].repRange).toEqual(new RepRange(8, 12));
    });
});

describe('Shared schedule sync', () =>
{
    // The global environment is the sender; this one is the friend who receives the plan.
    let recipient : TestEnvironment;

    beforeEach(async () =>
    {
        recipient = await createTestEnvironment();
    });

    afterEach(() =>
    {
        recipient.executor.close();
    });

    // Push (Bench, Row) on day 0 and Back (Row) on day 3, so Row is shared by two routines.
    async function buildSenderPlan() : Promise<Schedule>
    {
        const bench = await saveExercise('Bench', 100);
        const row = await saveExercise('Row', 80);
        const push = await saveRoutine('Push', [bench], [row]);
        const back = await saveRoutine('Back', [row]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', isActive: true, startDate: today, days: [[push], [], [], [back], [], [], []] }));
        return (await env.repository.getSchedule(id)) as Schedule;
    }

    async function senderCode(planId : number, withHistory : boolean = false) : Promise<string>
    {
        const plan = (await env.repository.getSchedule(planId)) as Schedule;
        return ShareCodec.encodeSchedule(plan, withHistory ? await env.repository.getScheduleHistory(plan) : null);
    }

    function decodeSchedule(code : string) : Extract<ShareCodec.SharePayload, { kind : 'schedule' }>
    {
        const payload = ShareCodec.decode(code, today);
        if (payload.kind !== 'schedule')
        {
            throw new Error('Expected a schedule payload');
        }
        return payload;
    }

    it('assigns a sync id on insert and keeps it through edits that do not carry one', async () =>
    {
        const bench = (await env.repository.getExercise((await saveExercise('Bench')).id)) as Exercise;
        expect(bench.syncId).toMatch(/^[0-9a-f]{16}$/);
        await env.repository.saveExercise(bench.copy({ syncId: '', name: 'Bench 2' }));
        expect(((await env.repository.getExercise(bench.id)) as Exercise).syncId).toBe(bench.syncId);
        expect(((await env.repository.getExercise((await saveExercise('Row')).id)) as Exercise).syncId).not.toBe(bench.syncId);
    });

    it('imports a plan with its history, then updates it without overwriting the recipient', async () =>
    {
        const plan = await buildSenderPlan();
        const push = plan.days[0][0];
        const senderBench = push.slots[0].primary;
        const senderRow = push.slots[1].primary;
        await env.repository.recordProgress(progress(senderBench.id, 1000, [new ExerciseSet(8, 100)]).copy({ routineId: push.id, scheduleId: plan.id }));
        await env.repository.recordCompletion(today, plan.id, push.id, 'Push', CompletionStatus.COMPLETED);

        const first = decodeSchedule(await senderCode(plan.id, true));
        const importedId = await recipient.repository.importSchedule(first.schedule, { activate: true, history: first.history });
        const imported = (await recipient.repository.getSchedule(importedId)) as Schedule;
        expect(imported.syncId).toBe(plan.syncId);
        expect(await recipient.repository.getAllExercises()).toHaveLength(2);
        const recipientPush = imported.days[0][0];
        const recipientBench = recipientPush.slots[0].primary;
        const recipientRow = recipientPush.slots[1].primary;
        expect(imported.days[3][0].slots[0].primary.id).toBe(recipientRow.id);
        const [logged] = await recipient.repository.getAllProgress();
        expect(logged).toMatchObject({ exerciseId: recipientBench.id, routineId: recipientPush.id, scheduleId: importedId, completedAt: 1000 });
        const [completion] = await recipient.repository.getCompletionsForDate(today);
        expect(completion).toMatchObject({ routineId: recipientPush.id, scheduleId: importedId, status: CompletionStatus.COMPLETED });

        // The recipient trains (post-workout defaults raise the weights) and renames an exercise.
        const trained = [new ExerciseSet(8, 120), new ExerciseSet(8, 120), new ExerciseSet(8, 120)];
        await recipient.repository.saveExercise(recipientBench.copy({ sets: trained }));
        await recipient.repository.saveExercise(recipientRow.copy({ name: 'My Row' }));

        // The sender lengthens rest and adds a set to Bench, adds Fly to Push, and adds an Arms day.
        await env.repository.saveExercise(senderBench.copy({ restSeconds: 120, sets: Array.from({ length: 4 }, () => new ExerciseSet(8, 110)) }));
        const fly = await saveExercise('Fly', 30);
        const curl = await saveExercise('Curl', 25);
        const benchNow = (await env.repository.getExercise(senderBench.id)) as Exercise;
        await env.repository.saveRoutine(push.copy({ slots: [RoutineSlot.single(benchNow), RoutineSlot.single(fly), RoutineSlot.single(senderRow)] }));
        const arms = await saveRoutine('Arms', [curl], [senderRow]);
        const current = (await env.repository.getSchedule(plan.id)) as Schedule;
        await env.repository.saveSchedule(current.copy({ days: current.days.map((day, index) => index === 2 ? [arms] : day) }));

        const second = decodeSchedule(await senderCode(plan.id));
        expect(second.history).toBeNull();
        expect((await recipient.repository.findScheduleBySyncId(second.schedule.syncId))?.id).toBe(importedId);
        const summary = await recipient.repository.updateSharedSchedule(importedId, second.schedule);
        expect(summary).toEqual({ exercisesChanged: 1, exercisesAdded: 2, routinesChanged: 1, routinesAdded: 1, assignmentsAdded: 1, detailsChanged: false, newlyLinked: false });

        const updated = (await recipient.repository.getSchedule(importedId)) as Schedule;
        expect(updated.isActive).toBe(true);
        const updatedPush = updated.days[0][0];
        expect(updatedPush.slots.map((slot) => slot.primary.name)).toEqual(['Bench', 'Fly', 'My Row']);
        expect(updatedPush.slots[0].primary.restSeconds).toBe(120);
        expect(updatedPush.slots[0].primary.sets).toEqual([...trained, new ExerciseSet(8, 120)]);
        const updatedArms = updated.days[2][0];
        expect(updatedArms.slots.map((slot) => slot.primary.name)).toEqual(['Curl', 'My Row']);
        expect(updatedArms.slots[1].primary.id).toBe(recipientRow.id);
        expect(await recipient.repository.getAllExercises()).toHaveLength(4);
        expect(await recipient.repository.getAllProgress()).toHaveLength(1);

        expect(isUpToDate(await recipient.repository.updateSharedSchedule(importedId, second.schedule))).toBe(true);
    });

    it('imports a separate copy with fresh sync ids, leaving updates aimed at the linked one', async () =>
    {
        const plan = await buildSenderPlan();
        const shared = decodeSchedule(await senderCode(plan.id));
        const linkedId = await recipient.repository.importSchedule(shared.schedule, { activate: true });
        const copyId = await recipient.repository.importSchedule(shared.schedule, { activate: false, linked: false });
        const copy = (await recipient.repository.getSchedule(copyId)) as Schedule;
        expect(copy.syncId).toMatch(/^[0-9a-f]{16}$/);
        expect(copy.syncId).not.toBe(plan.syncId);
        expect(copy.days[0][0].syncId).not.toBe(plan.days[0][0].syncId);
        expect(copy.days[0][0].slots[0].primary.syncId).not.toBe(plan.days[0][0].slots[0].primary.syncId);
        expect((await recipient.repository.findScheduleBySyncId(plan.syncId))?.id).toBe(linkedId);
        expect(await recipient.repository.getAllExercises()).toHaveLength(4);
    });

    // The same Push/Back plan built on the recipient's phone by hand (or restored from the original app), so none of its sync ids match the sender's.
    async function buildRecipientPlan(name : string = 'Plan') : Promise<Schedule>
    {
        const store = async (exercise : Exercise) : Promise<Exercise> => exercise.copy({ id: await recipient.repository.saveExercise(exercise) });
        const bench = await store(Exercise.uniform({ name: 'Bench', sets: 3, value: 8, weight: 100 }));
        const row = await store(Exercise.uniform({ name: 'Row', sets: 3, value: 8, weight: 80 }));
        const push = (await recipient.repository.getRoutine(await recipient.repository.saveRoutine(new Routine({ name: 'Push', slots: [RoutineSlot.single(bench), RoutineSlot.single(row)] })))) as Routine;
        const back = (await recipient.repository.getRoutine(await recipient.repository.saveRoutine(new Routine({ name: 'Back', slots: [RoutineSlot.single(row)] })))) as Routine;
        const id = await recipient.repository.saveSchedule(new Schedule({ name, isActive: true, startDate: today, days: [[push], [], [], [back], [], [], []] }));
        return (await recipient.repository.getSchedule(id)) as Schedule;
    }

    function withoutSyncIds(schedule : Schedule) : Schedule
    {
        return schedule.copy({
            syncId: '',
            days: schedule.days.map((day) => day.map((routine) => routine.copy({
                syncId: '',
                slots: routine.slots.map((slot) => new RoutineSlot(slot.options.map((option) => option.copy({ syncId: '' })), slot.safePreferredIndex))
            })))
        });
    }

    async function expectUniqueSyncIds(repository : WorkoutRepository) : Promise<void>
    {
        const exercises = (await repository.getAllExercises()).map((item) => item.syncId);
        const routines = (await repository.getAllRoutines()).map((item) => item.syncId);
        const schedules = (await repository.getAllSchedules()).map((item) => item.syncId);
        for (const ids of [exercises, routines, schedules])
        {
            expect(new Set(ids).size).toBe(ids.length);
        }
    }

    it('updates a same-named copy that was never linked, keeping its history and trained weights, then links it', async () =>
    {
        // Since the recipient got their copy, the sender lengthened Bench's rest and added Fly to Push.
        const plan = await buildSenderPlan();
        const senderPush = plan.days[0][0];
        const senderBench = senderPush.slots[0].primary;
        await env.repository.saveExercise(senderBench.copy({ restSeconds: 150 }));
        const fly = await saveExercise('Fly', 30);
        const benchNow = (await env.repository.getExercise(senderBench.id)) as Exercise;
        await env.repository.saveRoutine(senderPush.copy({ slots: [RoutineSlot.single(benchNow), RoutineSlot.single(fly), senderPush.slots[1]] }));

        const mine = await buildRecipientPlan();
        const myBench = mine.days[0][0].slots[0].primary;
        const myRow = mine.days[0][0].slots[1].primary;
        const trained = [new ExerciseSet(8, 130), new ExerciseSet(8, 130), new ExerciseSet(7, 135)];
        await recipient.repository.saveExercise(myBench.copy({ sets: trained }));
        await recipient.repository.recordProgress(progress(myBench.id, 1000, trained));

        const code = decodeSchedule(await senderCode(plan.id));
        expect(await recipient.repository.findScheduleBySyncId(code.schedule.syncId)).toBeNull();
        expect((await recipient.repository.findScheduleByName('  plan '))?.id).toBe(mine.id);
        expect(await recipient.repository.isFirstScheduleUpdate(mine.id, code.schedule)).toBe(true);
        const summary = await recipient.repository.updateSharedSchedule(mine.id, code.schedule);
        expect(summary).toEqual({ exercisesChanged: 1, exercisesAdded: 1, routinesChanged: 1, routinesAdded: 0, assignmentsAdded: 0, detailsChanged: false, newlyLinked: true });

        const updated = (await recipient.repository.getSchedule(mine.id)) as Schedule;
        const push = updated.days[0][0];
        expect(push.id).toBe(mine.days[0][0].id);
        expect(push.slots.map((slot) => slot.primary.name)).toEqual(['Bench', 'Fly', 'Row']);
        expect(push.slots[0].primary).toMatchObject({ id: myBench.id, restSeconds: 150, sets: trained });
        expect(push.slots[2].primary.id).toBe(myRow.id);
        expect(updated.days[3][0].slots[0].primary.id).toBe(myRow.id);
        expect(await recipient.repository.getAllExercises()).toHaveLength(3);
        expect(await recipient.repository.getAllRoutines()).toHaveLength(2);
        expect((await recipient.repository.getAllProgress()).map((entry) => entry.exerciseId)).toEqual([myBench.id]);

        // The copy now carries the sender's ids, so the next share finds it directly and merges against this version.
        expect(updated.syncId).toBe(plan.syncId);
        expect(push.syncId).toBe(senderPush.syncId);
        expect((await recipient.repository.findScheduleBySyncId(plan.syncId))?.id).toBe(mine.id);
        expect(await recipient.repository.isFirstScheduleUpdate(mine.id, code.schedule)).toBe(false);
        await recipient.repository.saveExercise(((await recipient.repository.getExercise(myRow.id)) as Exercise).copy({ name: 'My Row' }));
        await env.repository.saveExercise(fly.copy({ restSeconds: 45 }));
        const next = await recipient.repository.updateSharedSchedule(mine.id, decodeSchedule(await senderCode(plan.id)).schedule);
        expect(next).toMatchObject({ exercisesChanged: 1, exercisesAdded: 0, newlyLinked: false });
        const again = (await recipient.repository.getSchedule(mine.id)) as Schedule;
        expect(again.days[0][0].slots.map((slot) => slot.primary.name)).toEqual(['Bench', 'Fly', 'My Row']);
        expect(again.days[0][0].slots[1].primary.restSeconds).toBe(45);
        await expectUniqueSyncIds(recipient.repository);
    });

    it('moves the link to another schedule when the recipient picks it instead', async () =>
    {
        const plan = await buildSenderPlan();
        const shared = decodeSchedule(await senderCode(plan.id));
        const linkedId = await recipient.repository.importSchedule(shared.schedule, { activate: true });
        const picked = await buildRecipientPlan('Old plan');

        const summary = await recipient.repository.updateSharedSchedule(picked.id, shared.schedule);
        expect(summary.newlyLinked).toBe(true);
        expect((await recipient.repository.getSchedule(picked.id))?.name).toBe('Plan');
        expect((await recipient.repository.findScheduleBySyncId(plan.syncId))?.id).toBe(picked.id);
        expect((await recipient.repository.getSchedule(linkedId))?.syncId).not.toBe(plan.syncId);
        expect(await recipient.repository.isFirstScheduleUpdate(linkedId, shared.schedule)).toBe(true);
        await expectUniqueSyncIds(recipient.repository);
    });

    it('updates by name from a code without sync ids, and stays linked by the recipient\'s own ids', async () =>
    {
        const plan = await buildSenderPlan();
        const mine = await buildRecipientPlan();
        const legacy = withoutSyncIds(decodeSchedule(await senderCode(plan.id)).schedule);
        expect(await recipient.repository.findScheduleBySyncId(legacy.syncId)).toBeNull();
        expect((await recipient.repository.findScheduleByName(legacy.name))?.id).toBe(mine.id);

        expect(isUpToDate(await recipient.repository.updateSharedSchedule(mine.id, legacy))).toBe(true);
        expect((await recipient.repository.getSchedule(mine.id))?.syncId).toBe(mine.syncId);
        expect(await recipient.repository.isFirstScheduleUpdate(mine.id, legacy)).toBe(false);

        // A later code from the original app adds Curl to Back; it is added once, beside the recipient's own Row.
        const curl = await saveExercise('Curl', 25);
        const back = plan.days[3][0];
        await env.repository.saveRoutine(back.copy({ slots: [...back.slots, RoutineSlot.single(curl)] }));
        const summary = await recipient.repository.updateSharedSchedule(mine.id, withoutSyncIds(decodeSchedule(await senderCode(plan.id)).schedule));
        expect(summary).toMatchObject({ exercisesAdded: 1, routinesChanged: 1, newlyLinked: false });
        const updated = (await recipient.repository.getSchedule(mine.id)) as Schedule;
        expect(updated.days[3][0].slots.map((slot) => slot.primary.name)).toEqual(['Row', 'Curl']);
        expect(updated.days[3][0].slots[0].primary.id).toBe(mine.days[3][0].slots[0].primary.id);
        expect(await recipient.repository.getAllExercises()).toHaveLength(3);
        await expectUniqueSyncIds(recipient.repository);
    });

    // S2: a code without ids repeats an exercise in every routine that uses it; it is still one exercise.
    it('imports an exercise that a code without ids uses in two routines as one row, and finds the same code up to date', async () =>
    {
        const plan = await buildSenderPlan();
        const legacy = withoutSyncIds(decodeSchedule(await senderCode(plan.id)).schedule);
        const importedId = await recipient.repository.importSchedule(legacy, { activate: true });
        expect((await recipient.repository.getAllExercises()).map((exercise) => exercise.name)).toEqual(['Bench', 'Row']);
        const imported = (await recipient.repository.getSchedule(importedId)) as Schedule;
        expect(imported.days[3][0].slots[0].primary.id).toBe(imported.days[0][0].slots[1].primary.id);
        expect(isUpToDate(await recipient.repository.updateSharedSchedule(importedId, legacy))).toBe(true);
        expect(((await recipient.repository.getSchedule(importedId)) as Schedule).days[3][0].slots.map((slot) => slot.primary.name)).toEqual(['Row']);
        await expectUniqueSyncIds(recipient.repository);
    });

    it('keeps two identical exercises without ids apart inside one routine', async () =>
    {
        const twin = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 20 });
        const id = await recipient.repository.importRoutine(new Routine({ name: 'Arms', slots: [RoutineSlot.single(twin), RoutineSlot.single(twin)] }));
        const stored = (await recipient.repository.getRoutine(id)) as Routine;
        expect(new Set(stored.slots.map((slot) => slot.primary.id)).size).toBe(2);
    });

    // S2: what importing a code without ids used to leave behind, one Row for Push and another for Back.
    it('leaves a routine alone when it already holds the exercise as a separate row', async () =>
    {
        const plan = await buildSenderPlan();
        const mine = await buildRecipientPlan();
        const back = mine.days[3][0];
        const secondRow = await recipient.repository.saveExercise(Exercise.uniform({ name: 'Row', sets: 3, value: 8, weight: 80 }));
        await recipient.repository.saveRoutine(back.copy({ slots: [RoutineSlot.single(((await recipient.repository.getExercise(secondRow)) as Exercise))] }));
        const legacy = withoutSyncIds(decodeSchedule(await senderCode(plan.id)).schedule);
        expect(isUpToDate(await recipient.repository.updateSharedSchedule(mine.id, legacy))).toBe(true);
        const updated = (await recipient.repository.getSchedule(mine.id)) as Schedule;
        expect(updated.days[3][0].slots.map((slot) => slot.primary.id)).toEqual([secondRow]);
        expect(await recipient.repository.getAllExercises()).toHaveLength(3);
    });

    // S3: only the ids adopted in an update are taken away from other rows.
    it('keeps another plan from the same sender linked when an update pairs one of the recipient\'s own exercises', async () =>
    {
        const push = await saveRoutine('Push', [await saveExercise('Bench')], [await saveExercise('Row', 80)]);
        const planA = await env.repository.saveSchedule(new Schedule({ name: 'A', isActive: true, startDate: today, days: weekOf(push) }));
        const planB = await env.repository.saveSchedule(new Schedule({ name: 'B', startDate: today, days: [[], [push], [], [], [], [], []] }));
        const shared = async (planId : number) : Promise<Schedule> => decodeSchedule(await senderCode(planId)).schedule;
        const aId = await recipient.repository.importSchedule(await shared(planA), { activate: true });
        const bId = await recipient.repository.importSchedule(await shared(planB), { activate: false });

        // The recipient adds a Curl of their own to A's Push, and then the sender adds one too.
        const myCurl = (await recipient.repository.getExercise(await recipient.repository.saveExercise(Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 20 })))) as Exercise;
        const aPush = ((await recipient.repository.getSchedule(aId)) as Schedule).days[0][0];
        await recipient.repository.saveRoutine(aPush.copy({ slots: [...aPush.slots, RoutineSlot.single(myCurl)] }));
        const curl = (await env.repository.getExercise((await saveExercise('Curl', 25)).id)) as Exercise;
        await env.repository.saveRoutine(push.copy({ slots: [...push.slots, RoutineSlot.single(curl)] }));

        expect((await recipient.repository.updateSharedSchedule(aId, await shared(planA))).newlyLinked).toBe(true);
        const bPush = ((await recipient.repository.getSchedule(bId)) as Schedule).days[1][0];
        expect(bPush.syncId).toBe(push.syncId);
        expect(bPush.slots.map((slot) => slot.primary.syncId)).toEqual(push.slots.map((slot) => slot.primary.syncId));

        await recipient.repository.updateSharedSchedule(bId, await shared(planB));
        const names = async (scheduleId : number, day : number) : Promise<string[]> => ((await recipient.repository.getSchedule(scheduleId)) as Schedule).days[day][0].slots.map((slot) => slot.primary.name);
        expect(await names(bId, 1)).toEqual(['Bench', 'Row', 'Curl']);
        expect(await names(aId, 0)).toEqual(['Bench', 'Row', 'Curl']);
        expect(await recipient.repository.getAllRoutines()).toHaveLength(2);
    });

    // S4: updating a schedule other than the linked copy must not reach into the linked copy.
    it('gives a picked schedule its own rows and leaves the former linked copy as it was', async () =>
    {
        const plan = await buildSenderPlan();
        const shared = decodeSchedule(await senderCode(plan.id));
        const linkedId = await recipient.repository.importSchedule(shared.schedule, { activate: true });
        const myBench = ((await recipient.repository.getSchedule(linkedId)) as Schedule).days[0][0].slots[0].primary;
        await recipient.repository.saveExercise(myBench.copy({ name: 'My bench', restSeconds: 200 }));
        const otherId = await recipient.repository.saveSchedule(new Schedule({ name: 'Other', startDate: today }));

        expect((await recipient.repository.updateSharedSchedule(otherId, shared.schedule)).newlyLinked).toBe(true);
        const other = (await recipient.repository.getSchedule(otherId)) as Schedule;
        const former = (await recipient.repository.getSchedule(linkedId)) as Schedule;
        expect(former.days[0][0].slots[0].primary).toMatchObject({ id: myBench.id, name: 'My bench', restSeconds: 200 });
        expect(other.days[0][0].id).not.toBe(former.days[0][0].id);
        expect(other.days[0][0].slots.map((slot) => slot.primary.name)).toEqual(['Bench', 'Row']);
        expect(other.days[0][0].slots[0].primary.id).not.toBe(myBench.id);
        expect(other.days[3][0].slots[0].primary.id).toBe(other.days[0][0].slots[1].primary.id);
        expect((await recipient.repository.findScheduleBySyncId(plan.syncId))?.id).toBe(otherId);
        expect(former.syncId).not.toBe(plan.syncId);
        expect(await recipient.repository.isFirstScheduleUpdate(linkedId, shared.schedule)).toBe(true);
        await expectUniqueSyncIds(recipient.repository);
    });

    // S7: the Flutter format carries no dates, so its decoded start is a placeholder.
    it('keeps the recipient\'s dates when updating from a code that carries none', async () =>
    {
        const mine = await buildRecipientPlan();
        await recipient.repository.saveSchedule(mine.copy({ startDate: today.minusDays(30), endDate: today.plusDays(60) }));
        const sets = [[8, 100], [8, 100], [8, 100]];
        const legacyCode = JSON.stringify({
            n: 'Plan',
            r: [{ n: 'Push', e: [{ n: 'Bench', s: sets }, { n: 'Row', s: sets }, { n: 'Fly', s: sets }] }, { n: 'Back', e: [{ n: 'Row', s: sets }] }],
            w: [0, -1, -1, 1, -1, -1, -1]
        });
        const payload = ShareCodec.decode(legacyCode, today.plusDays(5));
        if (payload.kind !== 'schedule')
        {
            throw new Error('Expected a schedule payload');
        }
        expect(payload.dated).toBe(false);
        const summary = await recipient.repository.updateSharedSchedule(mine.id, payload.schedule, { dated: payload.dated });
        expect(summary).toMatchObject({ exercisesAdded: 1, detailsChanged: false });
        const updated = (await recipient.repository.getSchedule(mine.id)) as Schedule;
        expect(updated.startDate).toEqual(today.minusDays(30));
        expect(updated.endDate).toEqual(today.plusDays(60));
        expect(updated.days[0][0].slots.map((slot) => slot.primary.name)).toEqual(['Bench', 'Row', 'Fly']);
    });

    it('finds a plan shared back to the phone it came from already up to date', async () =>
    {
        await SampleData.seed(env.repository, true, today);
        const active = (await env.repository.getActiveSchedule()) as Schedule;
        const trainedId = active.allRoutines[0].slots[0].primary.id;
        await env.repository.recordProgress(progress(trainedId, 1000, [new ExerciseSet(8, 100)]));
        const code = decodeSchedule(ShareCodec.encodeSchedule(active));
        expect(await env.repository.isFirstScheduleUpdate(active.id, code.schedule)).toBe(true);
        expect(isUpToDate(await env.repository.updateSharedSchedule(active.id, code.schedule))).toBe(true);
        expect(await env.repository.getSchedule(active.id)).toEqual(active);
    });
});
