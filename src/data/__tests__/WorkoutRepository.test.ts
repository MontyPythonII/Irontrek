import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { NodeSqlExecutor } from '../../testSupport/NodeSqlExecutor';
import { createTestEnvironment, firstValue, flush, TestEnvironment } from '../../testSupport/TestDatabase';
import { AppDatabase } from '../db/AppDatabase';
import { CREATE_STATEMENTS, SCHEMA_VERSION } from '../db/Schema';
import { WorkoutRepository } from '../repository/WorkoutRepository';
import * as BackupCodec from '../share/BackupCodec';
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
        const id = await env.repository.importSchedule(new Schedule({ name: 'Shared', startDate: today, days: [[push], [pushCopy], [], [], [], [], []] }), true);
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
    it('upserts sessions treating a null schedule as a value', async () =>
    {
        const routine = await saveRoutine('Push', [await saveExercise('Bench')]);
        await env.repository.saveSession(routine.id, null, today, 'first');
        await env.repository.saveSession(routine.id, null, today, 'second');
        expect(await env.repository.loadSession(routine.id, null, today)).toBe('second');
        expect(await env.executor.all('SELECT * FROM workout_sessions')).toHaveLength(1);
        const ids = await firstValue(env.repository.observeSessionRoutineIds(today));
        expect([...ids]).toEqual([routine.id]);
        await env.repository.saveSession(routine.id, null, today.minusDays(2), 'old');
        await env.repository.pruneSessionsBefore(today.minusDays(1));
        expect(await env.repository.loadSession(routine.id, null, today.minusDays(2))).toBeNull();
        await env.repository.clearSession(routine.id, null, today);
        expect(await env.repository.loadSession(routine.id, null, today)).toBeNull();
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

    it('records progress and exposes summaries, sparklines, and dates', async () =>
    {
        const bench = await saveExercise('Bench');
        const firstId = await env.repository.recordProgress(progress(bench.id, 1000, [new ExerciseSet(8, 100), new ExerciseSet(8, 400, '', true)]));
        await env.repository.recordProgress(progress(bench.id, 2000, [new ExerciseSet(5, 50)], WeightUnit.KG, today.plusDays(1)));
        const entries = await firstValue(env.repository.observeProgressForExercise(bench.id));
        expect(entries.map((entry) => entry.completedAt)).toEqual([1000, 2000]);
        expect(entries[0].sets[1].skipped).toBe(true);
        const summaries = await firstValue(env.repository.observeProgressSummaries());
        expect(summaries.get(bench.id)).toEqual({ exerciseId: bench.id, sessionCount: 2, lastCompletedAt: 2000 });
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
        expect(await env.repository.loadSession(routine.id, null, today)).toBeNull();
        expect(await env.repository.getAllRoutines()).toHaveLength(1);
    });
});

describe('Backup and startup', () =>
{
    it('round-trips the whole database through a backup file', async () =>
    {
        await runStartupTasks(env.repository, env.settings, today);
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

    it('rejects files that are not backups', () =>
    {
        expect(() => BackupCodec.decode('nope')).toThrow('This file is not an IronTrek backup.');
        expect(() => BackupCodec.decode('{"type":"routine"}')).toThrow('This file is not an IronTrek backup.');
        const empty = BackupCodec.decode('{"type":"backup"}');
        expect(empty.exercises).toHaveLength(0);
    });

    it('seeds the sample plan once and only into an empty database', async () =>
    {
        await runStartupTasks(env.repository, env.settings, today);
        expect(env.settings.current().sampleSeeded).toBe(true);
        const active = (await env.repository.getActiveSchedule()) as Schedule;
        expect(active.startDate.toString()).toBe('2026-10-04');
        expect(active.activeDayCount).toBe(5);
        expect((await env.repository.getAllRoutines()).length).toBe(5);
        expect((await env.repository.getAllExercises()).length).toBe(25);
        await env.repository.deleteEverything();
        await runStartupTasks(env.repository, env.settings, today);
        expect(await env.repository.isEmpty()).toBe(true);
    });

    it('skips seeding when data already exists', async () =>
    {
        await saveExercise('Mine');
        await runStartupTasks(env.repository, env.settings, today);
        expect(await env.repository.getAllExercises()).toHaveLength(1);
        expect(env.settings.current().sampleSeeded).toBe(true);
    });
});

describe('Schema migration', () =>
{
    // The exercises table exactly as schema version 1 created it, before rep ranges existed.
    const V1_EXERCISES : string = 'CREATE TABLE IF NOT EXISTS `exercises` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `name` TEXT NOT NULL, `description` TEXT NOT NULL, `metric` TEXT NOT NULL, `uniformSets` INTEGER NOT NULL, `barExercise` INTEGER NOT NULL, `weightUnit` TEXT NOT NULL, `distanceUnit` TEXT NOT NULL, `restSeconds` INTEGER NOT NULL, `createdAt` INTEGER NOT NULL)';

    async function createVersionOneDatabase(executor : NodeSqlExecutor) : Promise<void>
    {
        for (const statement of CREATE_STATEMENTS)
        {
            await executor.exec(statement.startsWith('CREATE TABLE IF NOT EXISTS `exercises`') ? V1_EXERCISES : statement);
        }
        await executor.run(
            'INSERT INTO exercises (name, description, metric, uniformSets, barExercise, weightUnit, distanceUnit, restSeconds, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ['Squat', 'Low bar', 'reps', 1, 1, 'lbs', 'm', 90, 1]
        );
        await executor.run('INSERT INTO exercise_sets (exerciseId, setNumber, value, weight, note) VALUES (1, 0, 5, 225, ?)', ['top']);
        await executor.exec('PRAGMA user_version = 1');
    }

    it('upgrades a version 1 database in place, keeping its exercises', async () =>
    {
        const executor = new NodeSqlExecutor();
        try
        {
            await createVersionOneDatabase(executor);
            const repository = new WorkoutRepository(await AppDatabase.open(executor));
            const [squat] = await repository.getAllExercises();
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

    it('reopens a current database without replaying migrations', async () =>
    {
        await env.repository.saveExercise(Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 30, repRange: new RepRange(8, 12) }));
        const reopened = new WorkoutRepository(await AppDatabase.open(env.executor));
        expect((await reopened.getAllExercises())[0].repRange).toEqual(new RepRange(8, 12));
    });
});
