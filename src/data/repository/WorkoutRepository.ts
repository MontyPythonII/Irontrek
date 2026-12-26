import { AdoptedSyncIds, planScheduleUpdate, ScheduleUpdatePlan, ScheduleUpdateSummary, SyncContext } from '../../domain/logic/ScheduleSync';
import { isFirstUpdate } from '../../domain/logic/SyncIdAlignment';
import * as UnitConversion from '../../domain/logic/UnitConversion';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, ScheduleHistory, SparklinePoint, UNTIMED, WorkoutCompletion, WorkoutTimes } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, WeightUnit } from '../../domain/model/Units';
import { AppDatabase } from '../db/AppDatabase';
import {
    CompletionRow,
    ExerciseRow,
    ExerciseSetRow,
    ProgressRow,
    ProgressSetRow,
    RoutineExerciseRow,
    RoutineRow,
    ScheduleRoutineRow,
    ScheduleRow,
    SessionRow,
    completionToDomain,
    exerciseToDomain,
    groupBy,
    progressToDomain,
    routineToDomain,
    scheduleToDomain
} from '../db/Mappers';
import { NEW_SYNC_ID_SQL, TableName } from '../db/Schema';
import { SqlExecutor, SqlParams, toSqlBoolean } from '../db/SqlDriver';
import { Observable } from '../Observable';
import { scheduleFromText, scheduleToJson, SharedHistory } from '../share/ShareCodec';

const EXERCISE_TABLES : readonly TableName[] = ['exercises', 'exercise_sets'];
const ROUTINE_TABLES : readonly TableName[] = ['routines', 'routine_exercises', ...EXERCISE_TABLES];
const SCHEDULE_TABLES : readonly TableName[] = ['schedules', 'schedule_routines', ...ROUTINE_TABLES];
const PROGRESS_TABLES : readonly TableName[] = ['exercise_progress', 'progress_sets'];
const ALL_TABLES : readonly TableName[] = [...SCHEDULE_TABLES, ...PROGRESS_TABLES, 'workout_sessions', 'workout_completions'];

const BY_NAME : string = 'ORDER BY name COLLATE NOCASE ASC';

// A new row keeps the sync id it arrived with (an import or restore) or gets a fresh one; an update never clears an existing id, because editors build their models without one.
const INSERT_SYNC_ID : string = `COALESCE(NULLIF(?, ''), ${NEW_SYNC_ID_SQL})`;
const KEEP_SYNC_ID : string = 'COALESCE(NULLIF(?, \'\'), syncId)';

/*
 * ScheduleImportOptions
 * How a shared schedule is stored: whether it becomes the active plan, the sender's history to attach, and whether it stays linked to the sender's copy so a later share can update it. An unlinked import gets fresh sync ids so it can never be mistaken for the linked copy.
 */
export interface ScheduleImportOptions
{
    readonly activate : boolean;
    readonly history? : SharedHistory | null;
    readonly linked? : boolean;
}

/*
 * ScheduleUpdateOptions
 * What the repository needs to know about a re-shared code beyond the schedule it decodes to. dated is false for codes that carry no start or end date, so the recipient's dates are kept.
 */
export interface ScheduleUpdateOptions
{
    readonly dated? : boolean;
}

/*
 * ExerciseResult
 * Everything completing an exercise in a workout stores: the logged session, the defaults the next session starts from, and, for a slot with alternatives, the position of the slot whose choice should be remembered (null to leave it alone).
 */
export interface ExerciseResult
{
    readonly entry : ProgressEntry;
    readonly defaults : readonly ExerciseSet[];
    readonly rememberSlot : number | null;
}

function placeholders(values : readonly unknown[]) : string
{
    return values.map(() => '?').join(', ');
}

// An exercise in a code is identified by its sync id, or by its content when the code carries none, which is how such codes repeat one exercise across routines.
function importKey(exercise : Exercise) : string
{
    return exercise.syncId.length > 0 ? exercise.syncId : `content:${JSON.stringify(exercise)}`;
}

// "Same values for all sets" is about the working sets: warm-ups lead up to them and are expected to differ.
function sameValues(sets : readonly ExerciseSet[]) : boolean
{
    const working = sets.filter((set) => !set.warmup);
    return working.every((set) => set.value === working[0].value && set.weight === working[0].weight);
}

/*
 * MuscleSetCount
 * How many working sets of one exercise were performed on one day, with the muscle groups the exercise is tagged with now.
 */
export interface MuscleSetCount
{
    readonly date : LocalDate;
    readonly groups : readonly MuscleGroup[];
    readonly sets : number;
}

interface MuscleSetRow
{
    dateKey : string;
    muscleGroups : string;
    sets : number;
}

interface SparklineRow
{
    exerciseId : number;
    dateKey : string;
    completedAt : number;
    weightUnit : string;
    maxWeight : number;
}

interface SummaryRow
{
    exerciseId : number;
    sessionCount : number;
    lastCompletedAt : number | null;
    lastDateKey : string | null;
}

// Sessions run in the order of the days they belong to; the save time only orders sessions within a day, because a back-filled session is saved long after its date.
const BY_SESSION_DATE : string = 'ORDER BY dateKey ASC, completedAt ASC';

/*
 * WorkoutRepository
 * Single entry point for all persistence. Exposes live queries of domain models for the UI and coordinates multi-table writes inside transactions so partial writes can never leave a routine or schedule half-saved. Methods ending in Tx run on an already-open transaction so composite operations such as imports and restores stay atomic.
 */
export class WorkoutRepository
{
    constructor(private readonly db : AppDatabase, private readonly clock : () => number = Date.now)
    {
    }

    // --- Exercises ---

    observeExercises() : Observable<Exercise[]>
    {
        return this.db.observe(EXERCISE_TABLES, (sql) => this.loadExercises(sql, '1', [], BY_NAME));
    }

    observeExercise(id : number) : Observable<Exercise | null>
    {
        return this.db.observe(EXERCISE_TABLES, async (sql) => (await this.loadExercises(sql, 'id = ?', [id]))[0] ?? null);
    }

    getExercise(id : number) : Promise<Exercise | null>
    {
        return this.db.read(async (sql) => (await this.loadExercises(sql, 'id = ?', [id]))[0] ?? null);
    }

    getAllExercises() : Promise<Exercise[]>
    {
        return this.db.read((sql) => this.loadExercises(sql, '1', [], BY_NAME));
    }

    // Inserts a new exercise or replaces an existing one together with its set list. Returns the persisted id.
    saveExercise(exercise : Exercise) : Promise<number>
    {
        return this.db.write(EXERCISE_TABLES, (sql) => this.saveExerciseTx(sql, exercise));
    }

    async deleteExercise(id : number) : Promise<void>
    {
        await this.db.write(['exercises'], (sql) => sql.run('DELETE FROM exercises WHERE id = ?', [id]));
    }

    // Replaces only the per-set defaults after a workout and records the units they are expressed in.
    async updateExerciseDefaults(exerciseId : number, sets : readonly ExerciseSet[], weightUnit : WeightUnit, distanceUnit : DistanceUnit) : Promise<void>
    {
        await this.db.write(EXERCISE_TABLES, (sql) => this.updateExerciseDefaultsTx(sql, exerciseId, sets, weightUnit, distanceUnit));
    }

    // Stores a completed exercise in one transaction, so a failure part-way cannot leave a logged session that a retry would log a second time. Returns the id of the logged session.
    recordExerciseResult(result : ExerciseResult) : Promise<number>
    {
        return this.db.write([...PROGRESS_TABLES, ...EXERCISE_TABLES, 'routine_exercises'], async (sql) =>
        {
            const entry = result.entry;
            const progressId = await this.recordProgressTx(sql, entry);
            await this.updateExerciseDefaultsTx(sql, entry.exerciseId, result.defaults, entry.weightUnit, entry.distanceUnit);
            if (result.rememberSlot != null && entry.routineId != null)
            {
                await this.setPreferredOptionTx(sql, entry.routineId, result.rememberSlot, entry.exerciseId);
            }
            return progressId;
        });
    }

    // Undoes recordExerciseResult in one transaction: the logged session goes and the exercise gets back the defaults it had before. The remembered alternative stays, since the user did choose it.
    async revertExerciseResult(progressEntryId : number | null, original : Exercise) : Promise<void>
    {
        await this.db.write([...PROGRESS_TABLES, ...EXERCISE_TABLES], async (sql) =>
        {
            if (progressEntryId != null)
            {
                await sql.run('DELETE FROM exercise_progress WHERE id = ?', [progressEntryId]);
            }
            await sql.run(
                'UPDATE exercises SET weightUnit = ?, distanceUnit = ?, uniformSets = ? WHERE id = ?',
                [original.weightUnit.storageKey, original.distanceUnit.storageKey, toSqlBoolean(original.uniformSets), original.id]
            );
            await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [original.id]);
            await this.insertExerciseSets(sql, original.id, original.sets);
        });
    }

    async updateExerciseRest(exerciseId : number, restSeconds : number) : Promise<void>
    {
        await this.db.write(['exercises'], (sql) => sql.run('UPDATE exercises SET restSeconds = ? WHERE id = ?', [Math.max(restSeconds, 0), exerciseId]));
    }

    // Collapses every exercise's working sets back to the first one's values. Warm-ups are part of how the exercise is set up, not of how the last workout went, so they stay as they are.
    async resetExerciseDefaults() : Promise<void>
    {
        await this.db.write(EXERCISE_TABLES, async (sql) =>
        {
            for (const exercise of await this.loadExercises(sql, '1', [], BY_NAME))
            {
                const first = exercise.workingSets[0];
                if (first == null)
                {
                    continue;
                }
                await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [exercise.id]);
                const collapsed = exercise.sets.map((set) => (set.warmup ? set : new ExerciseSet(first.value, first.weight, first.note)));
                await this.insertExerciseSets(sql, exercise.id, collapsed);
                await sql.run('UPDATE exercises SET uniformSets = 1 WHERE id = ?', [exercise.id]);
            }
        });
    }

    // --- Routines ---

    observeRoutines() : Observable<Routine[]>
    {
        return this.db.observe(ROUTINE_TABLES, (sql) => this.loadRoutines(sql, '1', [], BY_NAME));
    }

    observeRoutine(id : number) : Observable<Routine | null>
    {
        return this.db.observe(ROUTINE_TABLES, async (sql) => (await this.loadRoutines(sql, 'id = ?', [id]))[0] ?? null);
    }

    getRoutine(id : number) : Promise<Routine | null>
    {
        return this.db.read(async (sql) => (await this.loadRoutines(sql, 'id = ?', [id]))[0] ?? null);
    }

    getAllRoutines() : Promise<Routine[]>
    {
        return this.db.read((sql) => this.loadRoutines(sql, '1', [], BY_NAME));
    }

    // Inserts or replaces a routine and rewrites its slot rows. Exercises must already be persisted.
    saveRoutine(routine : Routine) : Promise<number>
    {
        return this.db.write(['routines', 'routine_exercises'], (sql) => this.saveRoutineTx(sql, routine));
    }

    async deleteRoutine(id : number) : Promise<void>
    {
        await this.db.write(['routines'], (sql) => sql.run('DELETE FROM routines WHERE id = ?', [id]));
    }

    // Remembers which option of a slot the user chose during a workout so the next session starts on it. slotIndex is the slot's position in the routine as loaded.
    async setPreferredOption(routineId : number, slotIndex : number, exerciseId : number) : Promise<void>
    {
        await this.db.write(['routine_exercises'], (sql) => this.setPreferredOptionTx(sql, routineId, slotIndex, exerciseId));
    }

    // --- Schedules ---

    observeSchedules() : Observable<Schedule[]>
    {
        return this.db.observe(SCHEDULE_TABLES, (sql) => this.loadSchedules(sql, '1', [], 'ORDER BY isActive DESC, name COLLATE NOCASE ASC'));
    }

    observeActiveSchedule() : Observable<Schedule | null>
    {
        return this.db.observe(SCHEDULE_TABLES, (sql) => this.loadActiveSchedule(sql));
    }

    getActiveSchedule() : Promise<Schedule | null>
    {
        return this.db.read((sql) => this.loadActiveSchedule(sql));
    }

    getSchedule(id : number) : Promise<Schedule | null>
    {
        return this.db.read(async (sql) => (await this.loadSchedules(sql, 'id = ?', [id]))[0] ?? null);
    }

    getAllSchedules() : Promise<Schedule[]>
    {
        return this.db.read((sql) => this.loadSchedules(sql, '1', [], 'ORDER BY isActive DESC, name COLLATE NOCASE ASC'));
    }

    saveSchedule(schedule : Schedule) : Promise<number>
    {
        return this.db.write(['schedules', 'schedule_routines'], (sql) => this.saveScheduleTx(sql, schedule));
    }

    // Deletes a schedule; when requested also removes routines and exercises that nothing else references.
    async deleteSchedule(id : number, deleteUnusedContent : boolean) : Promise<void>
    {
        await this.db.write(['schedules', 'routines', 'exercises'], async (sql) =>
        {
            if (deleteUnusedContent)
            {
                const usedElsewhere = new Set(await this.selectIds(sql, 'SELECT DISTINCT routineId AS id FROM schedule_routines WHERE scheduleId != ?', [id]));
                const candidates = (await this.selectIds(sql, 'SELECT DISTINCT routineId AS id FROM schedule_routines WHERE scheduleId = ?', [id]))
                    .filter((routineId) => !usedElsewhere.has(routineId));
                const exerciseCandidates = new Set<number>();
                for (const routineId of candidates)
                {
                    for (const exerciseId of await this.selectIds(sql, 'SELECT exerciseId AS id FROM routine_exercises WHERE routineId = ?', [routineId]))
                    {
                        exerciseCandidates.add(exerciseId);
                    }
                }
                for (const routineId of candidates)
                {
                    await sql.run('DELETE FROM routines WHERE id = ?', [routineId]);
                }
                const stillReferenced = new Set(await this.selectIds(sql, 'SELECT DISTINCT exerciseId AS id FROM routine_exercises'));
                for (const exerciseId of exerciseCandidates)
                {
                    if (!stillReferenced.has(exerciseId))
                    {
                        await sql.run('DELETE FROM exercises WHERE id = ?', [exerciseId]);
                    }
                }
            }
            await sql.run('DELETE FROM schedules WHERE id = ?', [id]);
        });
    }

    async setActiveSchedule(id : number | null) : Promise<void>
    {
        await this.db.write(['schedules'], (sql) => id == null
            ? sql.run('UPDATE schedules SET isActive = 0')
            : sql.run('UPDATE schedules SET isActive = CASE WHEN id = ? THEN 1 ELSE 0 END', [id]));
    }

    // --- Workout sessions ---

    // A routine has one paused session per day, whichever schedule it was started under. That is how the dashboard offers "Resume" and how day outcomes are recorded, so a session started before the active schedule changed is still the one that resumes.
    loadSession(routineId : number, date : LocalDate) : Promise<string | null>
    {
        return this.db.read(async (sql) => (await this.findSession(sql, routineId, date.toString()))?.payload ?? null);
    }

    // The schedule is stored with the session for reference; saving under another schedule takes the session over instead of starting a second one.
    async saveSession(routineId : number, scheduleId : number | null, date : LocalDate, payload : string) : Promise<void>
    {
        await this.db.write(['workout_sessions'], async (sql) =>
        {
            const key = date.toString();
            const existing = await this.findSession(sql, routineId, key);
            const now = this.clock();
            if (existing == null)
            {
                await sql.run('INSERT INTO workout_sessions (routineId, scheduleId, dateKey, payload, updatedAt) VALUES (?, ?, ?, ?, ?)', [routineId, scheduleId, key, payload, now]);
            }
            else
            {
                await sql.run('UPDATE workout_sessions SET scheduleId = ?, payload = ?, updatedAt = ? WHERE id = ?', [scheduleId, payload, now, existing.id]);
            }
        });
    }

    async clearSession(routineId : number, date : LocalDate) : Promise<void>
    {
        await this.db.write(['workout_sessions'], (sql) => sql.run('DELETE FROM workout_sessions WHERE routineId = ? AND dateKey = ?', [routineId, date.toString()]));
    }

    // Sessions from earlier days can never be resumed, so they are pruned on each app start.
    async pruneSessionsBefore(date : LocalDate) : Promise<void>
    {
        await this.db.write(['workout_sessions'], (sql) => sql.run('DELETE FROM workout_sessions WHERE dateKey < ?', [date.toString()]));
    }

    // Routines with a paused session on the date, so the dashboard can offer "Resume" instead of "Start".
    observeSessionRoutineIds(date : LocalDate) : Observable<ReadonlySet<number>>
    {
        return this.db.observe(['workout_sessions'], async (sql) =>
            new Set(await this.selectIds(sql, 'SELECT routineId AS id FROM workout_sessions WHERE dateKey = ?', [date.toString()])));
    }

    // --- Completions ---

    observeCompletions() : Observable<WorkoutCompletion[]>
    {
        return this.db.observe(['workout_completions'], (sql) => this.loadCompletions(sql, '1', []));
    }

    observeCompletionsForDate(date : LocalDate) : Observable<WorkoutCompletion[]>
    {
        return this.db.observe(['workout_completions'], (sql) => this.loadCompletions(sql, 'dateKey = ?', [date.toString()]));
    }

    getCompletionsForDate(date : LocalDate) : Promise<WorkoutCompletion[]>
    {
        return this.db.read((sql) => this.loadCompletions(sql, 'dateKey = ?', [date.toString()]));
    }

    // Records the outcome of a routine for a day, replacing any earlier outcome for the same routine on that day. times says when the workout began and how long it ran. The outcome is stamped with the current time as the moment it stopped, unless endedAt names an earlier one for a workout that was marked done late.
    async recordCompletion(
        date : LocalDate,
        scheduleId : number | null,
        routineId : number | null,
        routineName : string,
        status : CompletionStatus,
        times : WorkoutTimes = UNTIMED,
        endedAt : number | null = null
    ) : Promise<void>
    {
        const completion = new WorkoutCompletion({ date, scheduleId, routineId, routineName, status, completedAt: endedAt ?? this.clock(), startedAt: times.startedAt, durationSeconds: times.durationSeconds });
        await this.db.write(['workout_completions'], (sql) => this.recordCompletionTx(sql, completion));
    }

    // Moves the moment a finished workout ended, with the length that goes with it. Used to correct a workout that was marked done long after it was over.
    async updateCompletionEnd(completionId : number, completedAt : number, durationSeconds : number | null) : Promise<void>
    {
        await this.db.write(['workout_completions'], (sql) =>
            sql.run('UPDATE workout_completions SET completedAt = ?, durationSeconds = ? WHERE id = ?', [completedAt, durationSeconds, completionId]));
    }

    // --- Progress ---

    recordProgress(entry : ProgressEntry) : Promise<number>
    {
        return this.db.write(PROGRESS_TABLES, (sql) => this.recordProgressTx(sql, entry));
    }

    observeProgressForExercise(exerciseId : number) : Observable<ProgressEntry[]>
    {
        return this.db.observe(PROGRESS_TABLES, (sql) => this.loadProgress(sql, 'exerciseId = ?', [exerciseId], BY_SESSION_DATE));
    }

    observeProgressForDate(date : LocalDate) : Observable<ProgressEntry[]>
    {
        return this.db.observe(PROGRESS_TABLES, (sql) => this.loadProgress(sql, 'dateKey = ?', [date.toString()], 'ORDER BY completedAt ASC'));
    }

    getProgressForDate(date : LocalDate) : Promise<ProgressEntry[]>
    {
        return this.db.read((sql) => this.loadProgress(sql, 'dateKey = ?', [date.toString()], 'ORDER BY completedAt ASC'));
    }

    getLatestProgress(exerciseId : number) : Promise<ProgressEntry | null>
    {
        return this.db.read(async (sql) =>
            (await this.loadProgress(sql, 'exerciseId = ?', [exerciseId], 'ORDER BY dateKey DESC, completedAt DESC LIMIT 1'))[0] ?? null);
    }

    observeProgressSummaries() : Observable<ReadonlyMap<number, ProgressSummary>>
    {
        return this.db.observe(PROGRESS_TABLES, async (sql) =>
        {
            const rows = await sql.all<SummaryRow>('SELECT exerciseId, COUNT(id) AS sessionCount, MAX(completedAt) AS lastCompletedAt, MAX(dateKey) AS lastDateKey FROM exercise_progress GROUP BY exerciseId');
            return new Map(rows.map((row) => [row.exerciseId, {
                exerciseId: row.exerciseId,
                sessionCount: row.sessionCount,
                lastCompletedAt: row.lastCompletedAt,
                lastDate: LocalDate.tryParse(row.lastDateKey)
            }]));
        });
    }

    // Completion times of the sets logged for other exercises on the days this exercise was trained, by ISO date key. An exercise done in a superset is rested from its partner's set, not from its own previous one, so the rest between its sets cannot be worked out from its own times alone.
    observeNeighbourSetTimes(exerciseId : number) : Observable<ReadonlyMap<string, number[]>>
    {
        return this.db.observe(PROGRESS_TABLES, async (sql) =>
        {
            const rows = await sql.all<{ dateKey : string; completedAt : number }>(
                'SELECT p.dateKey AS dateKey, s.completedAt AS completedAt FROM progress_sets s JOIN exercise_progress p ON p.id = s.progressId WHERE s.skipped = 0 AND s.completedAt IS NOT NULL AND p.exerciseId != ? AND p.dateKey IN (SELECT dateKey FROM exercise_progress WHERE exerciseId = ?)',
                [exerciseId, exerciseId]
            );
            const result = new Map<string, number[]>();
            for (const [dateKey, sets] of groupBy(rows, (row) => row.dateKey))
            {
                result.set(dateKey, sets.map((set) => set.completedAt));
            }
            return result;
        });
    }

    // Working sets performed between two days (both included), one row per exercise and day. Exercises without a muscle group are left out, since there is nothing to count them under.
    observeMuscleSetCounts(from : LocalDate, to : LocalDate) : Observable<MuscleSetCount[]>
    {
        return this.db.observe([...PROGRESS_TABLES, 'exercises'], async (sql) =>
        {
            const rows = await sql.all<MuscleSetRow>(
                'SELECT p.dateKey AS dateKey, e.muscleGroups AS muscleGroups, COUNT(s.id) AS sets FROM progress_sets s JOIN exercise_progress p ON p.id = s.progressId JOIN exercises e ON e.id = p.exerciseId WHERE s.skipped = 0 AND s.warmup = 0 AND e.muscleGroups != \'\' AND p.dateKey >= ? AND p.dateKey <= ? GROUP BY p.dateKey, e.id',
                [from.toString(), to.toString()]
            );
            return rows.flatMap((row) : MuscleSetCount[] =>
            {
                const date = LocalDate.tryParse(row.dateKey);
                const groups = MuscleGroup.parseList(row.muscleGroups);
                return date == null || groups.length === 0 ? [] : [{ date, groups, sets: row.sets }];
            });
        });
    }

    // Sparkline points per exercise, normalised into each exercise's current weight unit so sessions logged in different units chart on one scale. Warm-up sets are left out, so a session shows its best working weight.
    observeSparklines() : Observable<ReadonlyMap<number, SparklinePoint[]>>
    {
        return this.db.observe([...PROGRESS_TABLES, 'exercises'], async (sql) =>
        {
            const rows = await sql.all<SparklineRow>(
                'SELECT p.exerciseId AS exerciseId, p.id AS entryId, p.dateKey AS dateKey, p.completedAt AS completedAt, p.weightUnit AS weightUnit, MAX(s.weight) AS maxWeight FROM exercise_progress p JOIN progress_sets s ON s.progressId = p.id WHERE s.skipped = 0 AND s.warmup = 0 GROUP BY p.id ORDER BY p.exerciseId ASC, p.dateKey ASC, p.completedAt ASC'
            );
            const units = await sql.all<{ id : number; weightUnit : string }>('SELECT id, weightUnit FROM exercises');
            const unitByExercise = new Map(units.map((row) => [row.id, WeightUnit.fromKey(row.weightUnit)]));
            const result = new Map<number, SparklinePoint[]>();
            for (const [exerciseId, points] of groupBy(rows, (row) => row.exerciseId))
            {
                const target = unitByExercise.get(exerciseId) ?? WeightUnit.LBS;
                result.set(exerciseId, [...points]
                    .sort((a, b) => a.dateKey === b.dateKey ? a.completedAt - b.completedAt : (a.dateKey < b.dateKey ? -1 : 1))
                    .map((row) => ({ completedAt: row.completedAt, maxWeight: UnitConversion.convertWeight(row.maxWeight, WeightUnit.fromKey(row.weightUnit), target) })));
            }
            return result;
        });
    }

    // ISO date keys of every day with logged progress; unparseable keys are dropped.
    observeProgressDates() : Observable<ReadonlySet<string>>
    {
        return this.db.observe(['exercise_progress'], async (sql) =>
        {
            const rows = await sql.all<{ dateKey : string }>('SELECT DISTINCT dateKey FROM exercise_progress');
            return new Set(rows.map((row) => LocalDate.tryParse(row.dateKey)?.toString()).filter((key) : key is string => key != null));
        });
    }

    async clearProgressForExercise(exerciseId : number) : Promise<void>
    {
        await this.db.write(PROGRESS_TABLES, (sql) => sql.run('DELETE FROM exercise_progress WHERE exerciseId = ?', [exerciseId]));
    }

    // The routine's outcome for the day follows what is still logged for it. With nothing left the outcome goes too, otherwise an accidental workout could never be taken out of the calendar; with something left a routine that counted as completed is now only partly done.
    async deleteProgressEntry(entryId : number) : Promise<void>
    {
        await this.db.write([...PROGRESS_TABLES, 'workout_completions'], async (sql) =>
        {
            const entry = await sql.first<{ dateKey : string; routineId : number | null }>('SELECT dateKey, routineId FROM exercise_progress WHERE id = ?', [entryId]);
            await sql.run('DELETE FROM exercise_progress WHERE id = ?', [entryId]);
            if (entry?.routineId == null)
            {
                return;
            }
            const day = [entry.dateKey, entry.routineId];
            const remaining = await sql.first<{ total : number }>('SELECT COUNT(id) AS total FROM exercise_progress WHERE dateKey = ? AND routineId = ?', day);
            if ((remaining?.total ?? 0) === 0)
            {
                await sql.run('DELETE FROM workout_completions WHERE dateKey = ? AND routineId = ?', day);
            }
            else
            {
                await sql.run(
                    'UPDATE workout_completions SET status = ? WHERE dateKey = ? AND routineId = ? AND status = ?',
                    [CompletionStatus.PARTIAL.storageKey, ...day, CompletionStatus.COMPLETED.storageKey]
                );
            }
        });
    }

    async clearAllProgress() : Promise<void>
    {
        await this.db.write([...PROGRESS_TABLES, 'workout_completions', 'workout_sessions'], async (sql) =>
        {
            await sql.run('DELETE FROM exercise_progress');
            await sql.run('DELETE FROM workout_completions');
            await sql.run('DELETE FROM workout_sessions');
        });
    }

    // --- Import helpers ---

    // Persists a routine whose exercises are not yet stored, creating every option as a fresh exercise row (one per sync id, so an exercise used twice stays one exercise).
    importRoutine(routine : Routine) : Promise<number>
    {
        return this.db.write(ROUTINE_TABLES, (sql) => this.importRoutineTx(sql, routine, new Map(), true));
    }

    // Persists a shared schedule as new rows: routines deduplicated by sync id (structural identity for legacy codes), exercises by sync id, and the sender's history attached when the code carries it.
    importSchedule(schedule : Schedule, options : ScheduleImportOptions) : Promise<number>
    {
        return this.db.write([...SCHEDULE_TABLES, ...PROGRESS_TABLES, 'workout_completions'], (sql) => this.importScheduleTx(sql, schedule, options));
    }

    // The copy of a shared schedule this phone already holds, so a re-scanned code can update it instead of adding a duplicate.
    findScheduleBySyncId(syncId : string) : Promise<Schedule | null>
    {
        if (syncId.length === 0)
        {
            return Promise.resolve(null);
        }
        return this.db.read(async (sql) => (await this.loadSchedules(sql, 'syncId = ?', [syncId], 'ORDER BY id ASC'))[0] ?? null);
    }

    // A schedule with the same name, for copies that were never linked (restored from the original app, or built separately on each phone). The active one wins a tie.
    findScheduleByName(name : string) : Promise<Schedule | null>
    {
        const trimmed = name.trim();
        if (trimmed.length === 0)
        {
            return Promise.resolve(null);
        }
        return this.db.read(async (sql) => (await this.loadSchedules(sql, 'name = ? COLLATE NOCASE', [trimmed], 'ORDER BY isActive DESC, id ASC'))[0] ?? null);
    }

    // Whether updating this copy from the given code would be its first update from that sender, where the sender's plan wins, rather than a three-way merge against the version received last time.
    isFirstScheduleUpdate(scheduleId : number, incoming : Schedule) : Promise<boolean>
    {
        return this.db.read(async (sql) =>
        {
            const row = await sql.first<{ syncId : string | null }>('SELECT syncId FROM schedules WHERE id = ?', [scheduleId]);
            const base = await this.loadSyncBase(sql, scheduleId);
            return isFirstUpdate(base?.syncId ?? null, row?.syncId ?? '', incoming.syncId);
        });
    }

    // Merges a re-shared schedule into the chosen copy in one transaction (see ScheduleSync for the rules) and remembers it as the new base for the next update.
    updateSharedSchedule(scheduleId : number, incoming : Schedule, options : ScheduleUpdateOptions = {}) : Promise<ScheduleUpdateSummary>
    {
        return this.db.write(SCHEDULE_TABLES, async (sql) =>
        {
            const local = (await this.loadSchedules(sql, 'id = ?', [scheduleId]))[0];
            if (local == null)
            {
                throw new Error('Schedule not found');
            }
            const base = await this.loadSyncBase(sql, scheduleId);
            const otherCopies = incoming.syncId.length === 0 ? [] : await this.loadSchedules(sql, 'syncId = ? AND id != ?', [incoming.syncId, scheduleId]);
            const context = await this.loadSyncContextTx(sql, local, otherCopies, options.dated ?? true);
            const plan = planScheduleUpdate(local, incoming, base, context);
            await this.applyUpdatePlanTx(sql, plan);
            await this.releaseSyncIdsTx(sql, scheduleId, plan.adopted, otherCopies.map((copy) => copy.id));
            await this.storeSyncBaseTx(sql, scheduleId, plan.received);
            return plan.summary;
        });
    }

    // Logged sessions of the schedule's exercises and day outcomes of its routines, for sharing a schedule with progress.
    getScheduleHistory(schedule : Schedule) : Promise<ScheduleHistory>
    {
        const routineIds = schedule.allRoutines.map((routine) => routine.id);
        const exerciseIds = [...new Set(schedule.allRoutines.flatMap((routine) => routine.allExercises).map((exercise) => exercise.id))];
        return this.db.read(async (sql) => ({
            progress: exerciseIds.length === 0 ? [] : await this.loadProgress(sql, `exerciseId IN (${placeholders(exerciseIds)})`, exerciseIds, 'ORDER BY completedAt ASC'),
            completions: routineIds.length === 0 ? [] : await this.loadCompletions(sql, `routineId IN (${placeholders(routineIds)})`, routineIds)
        }));
    }

    // --- Whole-database snapshot for backup ---

    isEmpty() : Promise<boolean>
    {
        return this.db.read(async (sql) =>
        {
            const exercises = await this.count(sql, 'exercises');
            const routines = await this.count(sql, 'routines');
            const schedules = await this.count(sql, 'schedules');
            return exercises === 0 && routines === 0 && schedules === 0;
        });
    }

    getAllProgress() : Promise<ProgressEntry[]>
    {
        return this.db.read((sql) => this.loadProgress(sql, '1', [], 'ORDER BY completedAt ASC'));
    }

    getAllCompletions() : Promise<WorkoutCompletion[]>
    {
        return this.db.read((sql) => this.loadCompletions(sql, '1', []));
    }

    async deleteEverything() : Promise<void>
    {
        await this.db.write(ALL_TABLES, (sql) => this.deleteEverythingTx(sql));
    }

    // Replaces the whole database with a backup, remapping ids so references stay consistent.
    async restoreEverything(
        exercises : readonly Exercise[],
        routines : readonly Routine[],
        schedules : readonly Schedule[],
        completions : readonly WorkoutCompletion[],
        progress : readonly ProgressEntry[]
    ) : Promise<void>
    {
        await this.db.write(ALL_TABLES, async (sql) =>
        {
            await this.deleteEverythingTx(sql);
            const exerciseIds = new Map<number, number>();
            for (const exercise of exercises)
            {
                exerciseIds.set(exercise.id, await this.saveExerciseTx(sql, exercise.copy({ id: 0 })));
            }
            const routineIds = new Map<number, number>();
            for (const routine of routines)
            {
                const slots = routine.slots
                    .map((slot) =>
                    {
                        const options = slot.options
                            .filter((option) => exerciseIds.has(option.id))
                            .map((option) => option.copy({ id: exerciseIds.get(option.id) as number }));
                        return options.length === 0 ? null : slot.copy({ options, preferredIndex: Math.min(slot.safePreferredIndex, options.length - 1) });
                    })
                    .filter((slot) : slot is RoutineSlot => slot != null);
                routineIds.set(routine.id, await this.saveRoutineTx(sql, routine.copy({ id: 0, slots })));
            }
            for (const schedule of schedules)
            {
                const week = schedule.days.map((day) => day
                    .filter((routine) => routineIds.has(routine.id))
                    .map((routine) => routine.copy({ id: routineIds.get(routine.id) as number })));
                await this.saveScheduleTx(sql, schedule.copy({ id: 0, days: week }));
            }
            for (const completion of completions)
            {
                const routineId = completion.routineId == null ? null : (routineIds.get(completion.routineId) ?? null);
                // A backup that predates the field carries no time, in which case the restore time is the best there is.
                const completedAt = completion.completedAt > 0 ? completion.completedAt : this.clock();
                await this.recordCompletionTx(sql, completion.copy({ id: 0, scheduleId: null, routineId, completedAt }));
            }
            for (const entry of progress)
            {
                const exerciseId = exerciseIds.get(entry.exerciseId);
                if (exerciseId == null)
                {
                    continue;
                }
                const routineId = entry.routineId == null ? null : (routineIds.get(entry.routineId) ?? null);
                await this.recordProgressTx(sql, entry.copy({ id: 0, exerciseId, routineId, scheduleId: null }));
            }
        });
    }

    // --- Transaction-scoped writers ---

    private async saveExerciseTx(sql : SqlExecutor, exercise : Exercise) : Promise<number>
    {
        const snappedSets = exercise.sets.map((set) => set.copy({ weight: UnitConversion.snapWeightToHalf(set.weight) }));
        let id : number;
        const columns = [
            exercise.name.trim(),
            exercise.description.trim(),
            exercise.metric.storageKey,
            toSqlBoolean(exercise.uniformSets),
            toSqlBoolean(exercise.barExercise),
            exercise.weightUnit.storageKey,
            exercise.distanceUnit.storageKey,
            exercise.restSeconds,
            exercise.repRange?.min ?? null,
            exercise.repRange?.max ?? null,
            toSqlBoolean(exercise.bodyweight),
            MuscleGroup.formatList(exercise.muscleGroups)
        ];
        if (exercise.id === 0)
        {
            const result = await sql.run(
                `INSERT INTO exercises (name, description, metric, uniformSets, barExercise, weightUnit, distanceUnit, restSeconds, repRangeMin, repRangeMax, bodyweight, muscleGroups, syncId, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${INSERT_SYNC_ID}, ?)`,
                [...columns, exercise.syncId, this.clock()]
            );
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run(
                `UPDATE exercises SET name = ?, description = ?, metric = ?, uniformSets = ?, barExercise = ?, weightUnit = ?, distanceUnit = ?, restSeconds = ?, repRangeMin = ?, repRangeMax = ?, bodyweight = ?, muscleGroups = ?, syncId = ${KEEP_SYNC_ID} WHERE id = ?`,
                [...columns, exercise.syncId, exercise.id]
            );
            await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [exercise.id]);
            id = exercise.id;
        }
        await this.insertExerciseSets(sql, id, snappedSets);
        return id;
    }

    private async insertExerciseSets(sql : SqlExecutor, exerciseId : number, sets : readonly ExerciseSet[]) : Promise<void>
    {
        for (let index = 0; index < sets.length; index++)
        {
            const set = sets[index];
            await sql.run(
                'INSERT INTO exercise_sets (exerciseId, setNumber, value, weight, note, warmup) VALUES (?, ?, ?, ?, ?, ?)',
                [exerciseId, index, set.value, set.weight, set.note, toSqlBoolean(set.warmup)]
            );
        }
    }

    // Sets that no longer share one value and weight end "same values for all sets"; left on, summaries and the editor would describe every set by the first and saving the editor would flatten them.
    private async updateExerciseDefaultsTx(sql : SqlExecutor, exerciseId : number, sets : readonly ExerciseSet[], weightUnit : WeightUnit, distanceUnit : DistanceUnit) : Promise<void>
    {
        const keepUniform = sameValues(sets) ? '' : ', uniformSets = 0';
        await sql.run(`UPDATE exercises SET weightUnit = ?, distanceUnit = ?${keepUniform} WHERE id = ?`, [weightUnit.storageKey, distanceUnit.storageKey, exerciseId]);
        await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [exerciseId]);
        await this.insertExerciseSets(sql, exerciseId, sets);
    }

    // Stored slot numbers keep gaps where a deleted exercise's slot used to be, while a loaded routine numbers its slots without gaps, so the position is resolved against the slots that still exist. The slot must actually hold the exercise; anything else would reset another slot's choice.
    private async setPreferredOptionTx(sql : SqlExecutor, routineId : number, slotIndex : number, exerciseId : number) : Promise<void>
    {
        const slots = await sql.all<{ slotOrder : number }>('SELECT DISTINCT slotOrder FROM routine_exercises WHERE routineId = ? ORDER BY slotOrder ASC', [routineId]);
        const holding = await sql.all<{ slotOrder : number }>('SELECT slotOrder FROM routine_exercises WHERE routineId = ? AND exerciseId = ? ORDER BY slotOrder ASC', [routineId, exerciseId]);
        const expected = slots[slotIndex]?.slotOrder;
        const slotOrder = holding.some((row) => row.slotOrder === expected) ? expected : holding[0]?.slotOrder;
        if (slotOrder == null)
        {
            return;
        }
        await sql.run(
            'UPDATE routine_exercises SET preferred = CASE WHEN exerciseId = ? THEN 1 ELSE 0 END WHERE routineId = ? AND slotOrder = ?',
            [exerciseId, routineId, slotOrder]
        );
    }

    private async saveRoutineTx(sql : SqlExecutor, routine : Routine) : Promise<number>
    {
        let id : number;
        if (routine.id === 0)
        {
            const result = await sql.run(
                `INSERT INTO routines (name, description, syncId, createdAt) VALUES (?, ?, ${INSERT_SYNC_ID}, ?)`,
                [routine.name.trim(), routine.description.trim(), routine.syncId, this.clock()]
            );
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run(`UPDATE routines SET name = ?, description = ?, syncId = ${KEEP_SYNC_ID} WHERE id = ?`, [routine.name.trim(), routine.description.trim(), routine.syncId, routine.id]);
            await sql.run('DELETE FROM routine_exercises WHERE routineId = ?', [routine.id]);
            id = routine.id;
        }
        for (let slotIndex = 0; slotIndex < routine.slots.length; slotIndex++)
        {
            const slot = routine.slots[slotIndex];
            for (let altIndex = 0; altIndex < slot.options.length; altIndex++)
            {
                await sql.run(
                    'INSERT INTO routine_exercises (routineId, exerciseId, slotOrder, altOrder, preferred, supersetGroup) VALUES (?, ?, ?, ?, ?, ?)',
                    [id, slot.options[altIndex].id, slotIndex, altIndex, toSqlBoolean(altIndex === slot.safePreferredIndex), slot.group]
                );
            }
        }
        return id;
    }

    private async saveScheduleTx(sql : SqlExecutor, schedule : Schedule) : Promise<number>
    {
        let id : number;
        const columns = [schedule.name.trim(), toSqlBoolean(schedule.isActive), schedule.startDate.toString(), schedule.endDate?.toString() ?? null];
        if (schedule.id === 0)
        {
            const result = await sql.run(
                `INSERT INTO schedules (name, isActive, startDate, endDate, syncId, createdAt) VALUES (?, ?, ?, ?, ${INSERT_SYNC_ID}, ?)`,
                [...columns, schedule.syncId, this.clock()]
            );
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run(`UPDATE schedules SET name = ?, isActive = ?, startDate = ?, endDate = ?, syncId = ${KEEP_SYNC_ID} WHERE id = ?`, [...columns, schedule.syncId, schedule.id]);
            await sql.run('DELETE FROM schedule_routines WHERE scheduleId = ?', [schedule.id]);
            id = schedule.id;
        }
        for (let dayIndex = 0; dayIndex < schedule.days.length; dayIndex++)
        {
            const routines = schedule.days[dayIndex];
            for (let order = 0; order < routines.length; order++)
            {
                await sql.run('INSERT INTO schedule_routines (scheduleId, dayOfWeek, routineId, sortOrder) VALUES (?, ?, ?, ?)', [id, dayIndex, routines[order].id, order]);
            }
        }
        if (schedule.isActive)
        {
            await sql.run('UPDATE schedules SET isActive = CASE WHEN id = ? THEN 1 ELSE 0 END', [id]);
        }
        return id;
    }

    // Stores the outcome exactly as given, times included, so imported and restored history keeps the sender's. The completion's own id is ignored: the row it replaces is found by day and routine.
    private async recordCompletionTx(sql : SqlExecutor, completion : WorkoutCompletion) : Promise<void>
    {
        const key = completion.date.toString();
        const routineId = completion.routineId;
        // A routine is matched by id when it still exists, otherwise by its name snapshot, so re-submitting replaces instead of duplicating.
        const existing = await sql.first<CompletionRow>(
            'SELECT * FROM workout_completions WHERE dateKey = ? AND ((? IS NOT NULL AND routineId = ?) OR (? IS NULL AND routineId IS NULL AND routineName = ?)) LIMIT 1',
            [key, routineId, routineId, routineId, completion.routineName]
        );
        const outcome = [completion.scheduleId, completion.routineName, completion.status.storageKey, completion.completedAt, completion.startedAt, completion.durationSeconds];
        if (existing == null)
        {
            await sql.run(
                'INSERT INTO workout_completions (dateKey, routineId, scheduleId, routineName, status, completedAt, startedAt, durationSeconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [key, routineId, ...outcome]
            );
        }
        else
        {
            await sql.run(
                'UPDATE workout_completions SET scheduleId = ?, routineName = ?, status = ?, completedAt = ?, startedAt = ?, durationSeconds = ? WHERE id = ?',
                [...outcome, existing.id]
            );
        }
    }

    private async recordProgressTx(sql : SqlExecutor, entry : ProgressEntry) : Promise<number>
    {
        const result = await sql.run(
            'INSERT INTO exercise_progress (exerciseId, routineId, scheduleId, dateKey, completedAt, metric, weightUnit, distanceUnit, startedAt, durationSeconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
                entry.exerciseId,
                entry.routineId,
                entry.scheduleId,
                entry.date.toString(),
                entry.completedAt,
                entry.metric.storageKey,
                entry.weightUnit.storageKey,
                entry.distanceUnit.storageKey,
                entry.startedAt,
                entry.durationSeconds
            ]
        );
        const id = result.lastInsertRowId;
        for (let index = 0; index < entry.sets.length; index++)
        {
            const set = entry.sets[index];
            await sql.run(
                'INSERT INTO progress_sets (progressId, setNumber, value, weight, skipped, completedAt, warmup) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [id, index, set.value, set.weight, toSqlBoolean(set.skipped), set.completedAt, toSqlBoolean(set.warmup)]
            );
        }
        return id;
    }

    // exerciseIds maps the exercises already stored by this import (see importKey) to their rows, so an exercise used by several routines becomes one row, as it is on the sender's phone. An unlinked import drops the sender's sync ids so storage assigns fresh ones.
    private async importRoutineTx(sql : SqlExecutor, routine : Routine, exerciseIds : Map<string, number>, linked : boolean) : Promise<number>
    {
        const slots : RoutineSlot[] = [];
        const usedHere = new Set<number>();
        for (const slot of routine.slots)
        {
            const stored : Exercise[] = [];
            for (const option of slot.options)
            {
                const key = importKey(option);
                let id = exerciseIds.get(key);
                // Two identical exercises without ids inside one routine are kept apart: nothing says they are the same exercise, and a routine holds an exercise once.
                if (id == null || (option.syncId.length === 0 && usedHere.has(id)))
                {
                    id = await this.saveExerciseTx(sql, option.copy({ id: 0, syncId: linked ? option.syncId : '' }));
                    if (!exerciseIds.has(key))
                    {
                        exerciseIds.set(key, id);
                    }
                }
                usedHere.add(id);
                stored.push(option.copy({ id }));
            }
            slots.push(slot.copy({ options: stored, preferredIndex: slot.safePreferredIndex }));
        }
        return this.saveRoutineTx(sql, routine.copy({ id: 0, syncId: linked ? routine.syncId : '', slots }));
    }

    private async importScheduleTx(sql : SqlExecutor, schedule : Schedule, options : ScheduleImportOptions) : Promise<number>
    {
        const linked = options.linked ?? true;
        const exerciseIds = new Map<string, number>();
        const routineIds = new Map<string, number>();
        const storedByKey = new Map<string, Routine>();
        const week : Routine[][] = [];
        for (const day of schedule.days)
        {
            const stored : Routine[] = [];
            for (const routine of day)
            {
                const key = routine.syncId.length > 0 ? routine.syncId : JSON.stringify(routine);
                let persisted = storedByKey.get(key);
                if (persisted == null)
                {
                    const id = await this.importRoutineTx(sql, routine, exerciseIds, linked);
                    persisted = routine.copy({ id });
                    storedByKey.set(key, persisted);
                    if (routine.syncId.length > 0)
                    {
                        routineIds.set(routine.syncId, id);
                    }
                }
                stored.push(persisted);
            }
            week.push(stored);
        }
        const scheduleId = await this.saveScheduleTx(sql, schedule.copy({ id: 0, syncId: linked ? schedule.syncId : '', isActive: options.activate, days: week }));
        if (linked && schedule.syncId.length > 0)
        {
            await this.storeSyncBaseTx(sql, scheduleId, schedule);
        }
        if (options.history != null)
        {
            await this.importHistoryTx(sql, options.history, scheduleId, exerciseIds, routineIds);
        }
        return scheduleId;
    }

    // Reattaches the sender's sessions and day outcomes to the rows this import created; anything naming an item that was not imported is dropped.
    private async importHistoryTx(sql : SqlExecutor, history : SharedHistory, scheduleId : number, exerciseIds : ReadonlyMap<string, number>, routineIds : ReadonlyMap<string, number>) : Promise<void>
    {
        for (const shared of history.progress)
        {
            const exerciseId = exerciseIds.get(shared.exerciseSyncId);
            if (exerciseId == null)
            {
                continue;
            }
            const routineId = shared.routineSyncId == null ? null : (routineIds.get(shared.routineSyncId) ?? null);
            await this.recordProgressTx(sql, shared.entry.copy({ id: 0, exerciseId, routineId, scheduleId: routineId == null ? null : scheduleId }));
        }
        for (const shared of history.completions)
        {
            const routineId = routineIds.get(shared.routineSyncId);
            if (routineId != null)
            {
                await this.recordCompletionTx(sql, shared.completion.copy({ id: 0, scheduleId, routineId }));
            }
        }
    }

    // The version just received becomes what the next update is compared against.
    private async storeSyncBaseTx(sql : SqlExecutor, scheduleId : number, received : Schedule) : Promise<void>
    {
        await sql.run('UPDATE schedules SET syncBase = ? WHERE id = ?', [JSON.stringify(scheduleToJson(received)), scheduleId]);
    }

    private async loadSyncBase(sql : SqlExecutor, scheduleId : number) : Promise<Schedule | null>
    {
        const row = await sql.first<{ syncBase : string | null }>('SELECT syncBase FROM schedules WHERE id = ?', [scheduleId]);
        return row?.syncBase == null ? null : scheduleFromText(row.syncBase, LocalDate.now(this.clock));
    }

    // What the merge may look at besides the copy being updated. Rows that belong only to another copy of the same shared plan are left out: updating the copy the user picked must neither rewrite that other copy nor end up sharing its rows.
    private async loadSyncContextTx(sql : SqlExecutor, local : Schedule, otherCopies : readonly Schedule[], dated : boolean) : Promise<SyncContext>
    {
        const ownRoutines = local.allRoutines;
        const ownRoutineIds = new Set(ownRoutines.map((routine) => routine.id));
        const ownExerciseIds = new Set(ownRoutines.flatMap((routine) => routine.allExercises).map((exercise) => exercise.id));
        const foreignRoutines = otherCopies.flatMap((copy) => copy.allRoutines).filter((routine) => !ownRoutineIds.has(routine.id));
        const foreignRoutineIds = new Set(foreignRoutines.map((routine) => routine.id));
        const foreignExerciseIds = new Set(foreignRoutines.flatMap((routine) => routine.allExercises).map((exercise) => exercise.id).filter((id) => !ownExerciseIds.has(id)));
        return {
            exercises: (await this.loadExercises(sql, '1', [])).filter((exercise) => !foreignExerciseIds.has(exercise.id)),
            routines: (await this.loadRoutines(sql, '1', [])).filter((routine) => !foreignRoutineIds.has(routine.id)),
            trainedExerciseIds: new Set(await this.selectIds(sql, 'SELECT DISTINCT exerciseId AS id FROM exercise_progress')),
            keepLocalDates: !dated
        };
    }

    // A link belongs to one copy. The sync ids this copy adopted in the update are taken away from any other row still carrying them, and when the link itself moved here, the copies it moved away from lose it together with every id they share with this copy, so a later update can only land here. Other plans from the same sender keep their ids: they are separate rows that update on their own.
    private async releaseSyncIdsTx(sql : SqlExecutor, scheduleId : number, adopted : AdoptedSyncIds, otherCopyIds : readonly number[]) : Promise<void>
    {
        const routinesHere = 'SELECT routineId FROM schedule_routines WHERE scheduleId = ?';
        const exercisesHere = `SELECT exerciseId FROM routine_exercises WHERE routineId IN (${routinesHere})`;
        const routineIds = [...adopted.routines];
        const exerciseIds = [...adopted.exercises];
        if (routineIds.length > 0)
        {
            await sql.run(`UPDATE routines SET syncId = ${NEW_SYNC_ID_SQL} WHERE id NOT IN (${routinesHere}) AND syncId IN (${placeholders(routineIds)})`, [scheduleId, ...routineIds]);
        }
        if (exerciseIds.length > 0)
        {
            await sql.run(`UPDATE exercises SET syncId = ${NEW_SYNC_ID_SQL} WHERE id NOT IN (${exercisesHere}) AND syncId IN (${placeholders(exerciseIds)})`, [scheduleId, ...exerciseIds]);
        }
        if (!adopted.schedule || otherCopyIds.length === 0)
        {
            return;
        }
        const routinesThere = `SELECT routineId FROM schedule_routines WHERE scheduleId IN (${placeholders(otherCopyIds)})`;
        const exercisesThere = `SELECT exerciseId FROM routine_exercises WHERE routineId IN (${routinesThere})`;
        await sql.run(`UPDATE schedules SET syncId = ${NEW_SYNC_ID_SQL}, syncBase = NULL WHERE id IN (${placeholders(otherCopyIds)})`, [...otherCopyIds]);
        await sql.run(
            `UPDATE routines SET syncId = ${NEW_SYNC_ID_SQL} WHERE id IN (${routinesThere}) AND id NOT IN (${routinesHere}) AND syncId IN (SELECT syncId FROM routines WHERE id IN (${routinesHere}))`,
            [...otherCopyIds, scheduleId, scheduleId]
        );
        await sql.run(
            `UPDATE exercises SET syncId = ${NEW_SYNC_ID_SQL} WHERE id IN (${exercisesThere}) AND id NOT IN (${exercisesHere}) AND syncId IN (SELECT syncId FROM exercises WHERE id IN (${exercisesHere}))`,
            [...otherCopyIds, scheduleId, scheduleId]
        );
    }

    // New items are stored first so the routines and days that reference them, matched by object identity, can be given their new ids.
    private async applyUpdatePlanTx(sql : SqlExecutor, plan : ScheduleUpdatePlan) : Promise<void>
    {
        const exerciseIds = new Map<Exercise, number>();
        for (const exercise of plan.newExercises)
        {
            exerciseIds.set(exercise, await this.saveExerciseTx(sql, exercise));
        }
        for (const exercise of plan.changedExercises)
        {
            await this.saveExerciseTx(sql, exercise);
        }
        const stored = (exercise : Exercise) : Exercise => exercise.id !== 0 ? exercise : exercise.copy({ id: exerciseIds.get(exercise) as number });
        const routineIds = new Map<Routine, number>();
        for (const routine of [...plan.newRoutines, ...plan.changedRoutines])
        {
            const slots = routine.slots.map((slot) => slot.copy({ options: slot.options.map(stored), preferredIndex: slot.safePreferredIndex }));
            routineIds.set(routine, await this.saveRoutineTx(sql, routine.copy({ slots })));
        }
        const days = plan.schedule.days.map((day) => day.map((routine) => routine.id !== 0 ? routine : routine.copy({ id: routineIds.get(routine) as number })));
        await this.saveScheduleTx(sql, plan.schedule.copy({ days }));
    }

    private async deleteEverythingTx(sql : SqlExecutor) : Promise<void>
    {
        await sql.run('DELETE FROM workout_sessions');
        await sql.run('DELETE FROM workout_completions');
        await sql.run('DELETE FROM exercise_progress');
        await sql.run('DELETE FROM schedules');
        await sql.run('DELETE FROM routines');
        await sql.run('DELETE FROM exercises');
    }

    // --- Loaders ---

    private async loadExercises(sql : SqlExecutor, clause : string, params : SqlParams, order : string = '') : Promise<Exercise[]>
    {
        const rows = await sql.all<ExerciseRow>(`SELECT * FROM exercises WHERE ${clause} ${order}`, params);
        if (rows.length === 0)
        {
            return [];
        }
        const sets = await sql.all<ExerciseSetRow>(`SELECT * FROM exercise_sets WHERE exerciseId IN (SELECT id FROM exercises WHERE ${clause})`, params);
        const setsByExercise = groupBy(sets, (set) => set.exerciseId);
        return rows.map((row) => exerciseToDomain(row, setsByExercise.get(row.id) ?? []));
    }

    private async loadRoutines(sql : SqlExecutor, clause : string, params : SqlParams, order : string = '') : Promise<Routine[]>
    {
        const rows = await sql.all<RoutineRow>(`SELECT * FROM routines WHERE ${clause} ${order}`, params);
        if (rows.length === 0)
        {
            return [];
        }
        const routineScope = `SELECT id FROM routines WHERE ${clause}`;
        const entries = await sql.all<RoutineExerciseRow>(`SELECT * FROM routine_exercises WHERE routineId IN (${routineScope})`, params);
        const exercises = await this.loadExercises(sql, `id IN (SELECT exerciseId FROM routine_exercises WHERE routineId IN (${routineScope}))`, params);
        const exercisesById = new Map(exercises.map((exercise) => [exercise.id, exercise]));
        const entriesByRoutine = groupBy(entries, (entry) => entry.routineId);
        return rows.map((row) => routineToDomain(row, entriesByRoutine.get(row.id) ?? [], exercisesById));
    }

    private async loadSchedules(sql : SqlExecutor, clause : string, params : SqlParams, order : string = '') : Promise<Schedule[]>
    {
        const rows = await sql.all<ScheduleRow>(`SELECT * FROM schedules WHERE ${clause} ${order}`, params);
        if (rows.length === 0)
        {
            return [];
        }
        const scheduleScope = `SELECT id FROM schedules WHERE ${clause}`;
        const assignments = await sql.all<ScheduleRoutineRow>(`SELECT * FROM schedule_routines WHERE scheduleId IN (${scheduleScope})`, params);
        const routines = await this.loadRoutines(sql, `id IN (SELECT routineId FROM schedule_routines WHERE scheduleId IN (${scheduleScope}))`, params);
        const routinesById = new Map(routines.map((routine) => [routine.id, routine]));
        const assignmentsBySchedule = groupBy(assignments, (assignment) => assignment.scheduleId);
        const today = LocalDate.now(this.clock);
        return rows.map((row) => scheduleToDomain(row, assignmentsBySchedule.get(row.id) ?? [], routinesById, today));
    }

    private async loadActiveSchedule(sql : SqlExecutor) : Promise<Schedule | null>
    {
        const active = await sql.first<{ id : number }>('SELECT id FROM schedules WHERE isActive = 1 LIMIT 1');
        if (active == null)
        {
            return null;
        }
        return (await this.loadSchedules(sql, 'id = ?', [active.id]))[0] ?? null;
    }

    private async loadCompletions(sql : SqlExecutor, clause : string, params : SqlParams) : Promise<WorkoutCompletion[]>
    {
        const rows = await sql.all<CompletionRow>(`SELECT * FROM workout_completions WHERE ${clause} ORDER BY dateKey ASC`, params);
        const today = LocalDate.now(this.clock);
        return rows.map((row) => completionToDomain(row, today));
    }

    private async loadProgress(sql : SqlExecutor, clause : string, params : SqlParams, order : string) : Promise<ProgressEntry[]>
    {
        const rows = await sql.all<ProgressRow>(`SELECT * FROM exercise_progress WHERE ${clause} ${order}`, params);
        if (rows.length === 0)
        {
            return [];
        }
        const sets = await sql.all<ProgressSetRow>(`SELECT * FROM progress_sets WHERE progressId IN (SELECT id FROM exercise_progress WHERE ${clause})`, params);
        const setsByEntry = groupBy(sets, (set) => set.progressId);
        const today = LocalDate.now(this.clock);
        return rows.map((row) => progressToDomain(row, setsByEntry.get(row.id) ?? [], today));
    }

    // Databases written before sessions stopped being per schedule can hold several rows for one routine and day; the one touched last is the workout the user was in.
    private findSession(sql : SqlExecutor, routineId : number, dateKey : string) : Promise<SessionRow | null>
    {
        return sql.first<SessionRow>('SELECT * FROM workout_sessions WHERE routineId = ? AND dateKey = ? ORDER BY updatedAt DESC, id DESC LIMIT 1', [routineId, dateKey]);
    }

    private async selectIds(sql : SqlExecutor, query : string, params : SqlParams = []) : Promise<number[]>
    {
        const rows = await sql.all<{ id : number }>(query, params);
        return rows.map((row) => row.id);
    }

    private async count(sql : SqlExecutor, table : TableName) : Promise<number>
    {
        const row = await sql.first<{ total : number }>(`SELECT COUNT(id) AS total FROM ${table}`);
        return row?.total ?? 0;
    }
}
