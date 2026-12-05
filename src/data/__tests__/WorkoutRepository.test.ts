import { isUpToDate } from '../../domain/logic/ScheduleSync';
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
    // Schema version 1 as Room created it: today's tables without the columns later migrations added.
    function versionOneStatement(statement : string) : string
    {
        return statement.replace(/, `(repRangeMin|repRangeMax|syncId|syncBase)` [A-Z]+/g, '');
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
