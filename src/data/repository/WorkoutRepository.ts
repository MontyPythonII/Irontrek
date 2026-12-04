import * as UnitConversion from '../../domain/logic/UnitConversion';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, SparklinePoint, WorkoutCompletion } from '../../domain/model/Tracking';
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
import { TableName } from '../db/Schema';
import { SqlExecutor, SqlParams, toSqlBoolean } from '../db/SqlDriver';
import { Observable } from '../Observable';

const EXERCISE_TABLES : readonly TableName[] = ['exercises', 'exercise_sets'];
const ROUTINE_TABLES : readonly TableName[] = ['routines', 'routine_exercises', ...EXERCISE_TABLES];
const SCHEDULE_TABLES : readonly TableName[] = ['schedules', 'schedule_routines', ...ROUTINE_TABLES];
const PROGRESS_TABLES : readonly TableName[] = ['exercise_progress', 'progress_sets'];
const ALL_TABLES : readonly TableName[] = [...SCHEDULE_TABLES, ...PROGRESS_TABLES, 'workout_sessions', 'workout_completions'];

const BY_NAME : string = 'ORDER BY name COLLATE NOCASE ASC';

interface SparklineRow
{
    exerciseId : number;
    completedAt : number;
    weightUnit : string;
    maxWeight : number;
}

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
        await this.db.write(EXERCISE_TABLES, async (sql) =>
        {
            await sql.run('UPDATE exercises SET weightUnit = ?, distanceUnit = ? WHERE id = ?', [weightUnit.storageKey, distanceUnit.storageKey, exerciseId]);
            await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [exerciseId]);
            await this.insertExerciseSets(sql, exerciseId, sets);
        });
    }

    async updateExerciseRest(exerciseId : number, restSeconds : number) : Promise<void>
    {
        await this.db.write(['exercises'], (sql) => sql.run('UPDATE exercises SET restSeconds = ? WHERE id = ?', [Math.max(restSeconds, 0), exerciseId]));
    }

    // Collapses every exercise back to uniform sets using its first set's values.
    async resetExerciseDefaults() : Promise<void>
    {
        await this.db.write(EXERCISE_TABLES, async (sql) =>
        {
            for (const exercise of await this.loadExercises(sql, '1', [], BY_NAME))
            {
                const first = exercise.sets[0];
                if (first == null)
                {
                    continue;
                }
                await sql.run('DELETE FROM exercise_sets WHERE exerciseId = ?', [exercise.id]);
                const uniform = exercise.sets.map(() => new ExerciseSet(first.value, first.weight, first.note));
                await this.insertExerciseSets(sql, exercise.id, uniform);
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

    // Remembers which option of a slot the user chose during a workout so the next session starts on it.
    async setPreferredOption(routineId : number, slotIndex : number, exerciseId : number) : Promise<void>
    {
        await this.db.write(['routine_exercises'], (sql) => sql.run(
            'UPDATE routine_exercises SET preferred = CASE WHEN exerciseId = ? THEN 1 ELSE 0 END WHERE routineId = ? AND slotOrder = ?',
            [exerciseId, routineId, slotIndex]
        ));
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

    loadSession(routineId : number, scheduleId : number | null, date : LocalDate) : Promise<string | null>
    {
        return this.db.read(async (sql) => (await this.findSession(sql, routineId, scheduleId, date.toString()))?.payload ?? null);
    }

    async saveSession(routineId : number, scheduleId : number | null, date : LocalDate, payload : string) : Promise<void>
    {
        await this.db.write(['workout_sessions'], async (sql) =>
        {
            const key = date.toString();
            const existing = await this.findSession(sql, routineId, scheduleId, key);
            const now = this.clock();
            if (existing == null)
            {
                await sql.run('INSERT INTO workout_sessions (routineId, scheduleId, dateKey, payload, updatedAt) VALUES (?, ?, ?, ?, ?)', [routineId, scheduleId, key, payload, now]);
            }
            else
            {
                await sql.run('UPDATE workout_sessions SET payload = ?, updatedAt = ? WHERE id = ?', [payload, now, existing.id]);
            }
        });
    }

    async clearSession(routineId : number, scheduleId : number | null, date : LocalDate) : Promise<void>
    {
        await this.db.write(['workout_sessions'], async (sql) =>
        {
            const existing = await this.findSession(sql, routineId, scheduleId, date.toString());
            if (existing != null)
            {
                await sql.run('DELETE FROM workout_sessions WHERE id = ?', [existing.id]);
            }
        });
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

    // Records the outcome of a routine for a day, replacing any earlier outcome for the same routine on that day.
    async recordCompletion(date : LocalDate, scheduleId : number | null, routineId : number | null, routineName : string, status : CompletionStatus) : Promise<void>
    {
        await this.db.write(['workout_completions'], (sql) => this.recordCompletionTx(sql, date, scheduleId, routineId, routineName, status));
    }

    // --- Progress ---

    recordProgress(entry : ProgressEntry) : Promise<number>
    {
        return this.db.write(PROGRESS_TABLES, (sql) => this.recordProgressTx(sql, entry));
    }

    observeProgressForExercise(exerciseId : number) : Observable<ProgressEntry[]>
    {
        return this.db.observe(PROGRESS_TABLES, (sql) => this.loadProgress(sql, 'exerciseId = ?', [exerciseId], 'ORDER BY completedAt ASC'));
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
            (await this.loadProgress(sql, 'exerciseId = ?', [exerciseId], 'ORDER BY completedAt DESC LIMIT 1'))[0] ?? null);
    }

    observeProgressSummaries() : Observable<ReadonlyMap<number, ProgressSummary>>
    {
        return this.db.observe(PROGRESS_TABLES, async (sql) =>
        {
            const rows = await sql.all<ProgressSummary>('SELECT exerciseId, COUNT(id) AS sessionCount, MAX(completedAt) AS lastCompletedAt FROM exercise_progress GROUP BY exerciseId');
            return new Map(rows.map((row) => [row.exerciseId, { exerciseId: row.exerciseId, sessionCount: row.sessionCount, lastCompletedAt: row.lastCompletedAt }]));
        });
    }

    // Sparkline points per exercise, normalised into each exercise's current weight unit so sessions logged in different units chart on one scale.
    observeSparklines() : Observable<ReadonlyMap<number, SparklinePoint[]>>
    {
        return this.db.observe([...PROGRESS_TABLES, 'exercises'], async (sql) =>
        {
            const rows = await sql.all<SparklineRow>(
                'SELECT p.exerciseId AS exerciseId, p.id AS entryId, p.completedAt AS completedAt, p.weightUnit AS weightUnit, MAX(s.weight) AS maxWeight FROM exercise_progress p JOIN progress_sets s ON s.progressId = p.id WHERE s.skipped = 0 GROUP BY p.id ORDER BY p.exerciseId ASC, p.completedAt ASC'
            );
            const units = await sql.all<{ id : number; weightUnit : string }>('SELECT id, weightUnit FROM exercises');
            const unitByExercise = new Map(units.map((row) => [row.id, WeightUnit.fromKey(row.weightUnit)]));
            const result = new Map<number, SparklinePoint[]>();
            for (const [exerciseId, points] of groupBy(rows, (row) => row.exerciseId))
            {
                const target = unitByExercise.get(exerciseId) ?? WeightUnit.LBS;
                result.set(exerciseId, [...points]
                    .sort((a, b) => a.completedAt - b.completedAt)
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

    async deleteProgressEntry(entryId : number) : Promise<void>
    {
        await this.db.write(PROGRESS_TABLES, (sql) => sql.run('DELETE FROM exercise_progress WHERE id = ?', [entryId]));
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

    // Persists a routine whose exercises are not yet stored, creating every option as a fresh exercise row.
    importRoutine(routine : Routine) : Promise<number>
    {
        return this.db.write(ROUTINE_TABLES, (sql) => this.importRoutineTx(sql, routine));
    }

    // Persists a shared schedule, creating its routines (deduplicated by structural identity within the payload) and exercises as new rows.
    importSchedule(schedule : Schedule, activate : boolean) : Promise<number>
    {
        return this.db.write(SCHEDULE_TABLES, (sql) => this.importScheduleTx(sql, schedule, activate));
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
                        return options.length === 0 ? null : new RoutineSlot(options, Math.min(slot.safePreferredIndex, options.length - 1));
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
                await this.recordCompletionTx(sql, completion.date, null, routineId, completion.routineName, completion.status);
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
            exercise.repRange?.max ?? null
        ];
        if (exercise.id === 0)
        {
            const result = await sql.run(
                'INSERT INTO exercises (name, description, metric, uniformSets, barExercise, weightUnit, distanceUnit, restSeconds, repRangeMin, repRangeMax, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [...columns, this.clock()]
            );
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run(
                'UPDATE exercises SET name = ?, description = ?, metric = ?, uniformSets = ?, barExercise = ?, weightUnit = ?, distanceUnit = ?, restSeconds = ?, repRangeMin = ?, repRangeMax = ? WHERE id = ?',
                [...columns, exercise.id]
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
            await sql.run('INSERT INTO exercise_sets (exerciseId, setNumber, value, weight, note) VALUES (?, ?, ?, ?, ?)', [exerciseId, index, set.value, set.weight, set.note]);
        }
    }

    private async saveRoutineTx(sql : SqlExecutor, routine : Routine) : Promise<number>
    {
        let id : number;
        if (routine.id === 0)
        {
            const result = await sql.run('INSERT INTO routines (name, description, createdAt) VALUES (?, ?, ?)', [routine.name.trim(), routine.description.trim(), this.clock()]);
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run('UPDATE routines SET name = ?, description = ? WHERE id = ?', [routine.name.trim(), routine.description.trim(), routine.id]);
            await sql.run('DELETE FROM routine_exercises WHERE routineId = ?', [routine.id]);
            id = routine.id;
        }
        for (let slotIndex = 0; slotIndex < routine.slots.length; slotIndex++)
        {
            const slot = routine.slots[slotIndex];
            for (let altIndex = 0; altIndex < slot.options.length; altIndex++)
            {
                await sql.run(
                    'INSERT INTO routine_exercises (routineId, exerciseId, slotOrder, altOrder, preferred) VALUES (?, ?, ?, ?, ?)',
                    [id, slot.options[altIndex].id, slotIndex, altIndex, toSqlBoolean(altIndex === slot.safePreferredIndex)]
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
            const result = await sql.run('INSERT INTO schedules (name, isActive, startDate, endDate, createdAt) VALUES (?, ?, ?, ?, ?)', [...columns, this.clock()]);
            id = result.lastInsertRowId;
        }
        else
        {
            await sql.run('UPDATE schedules SET name = ?, isActive = ?, startDate = ?, endDate = ? WHERE id = ?', [...columns, schedule.id]);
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

    private async recordCompletionTx(sql : SqlExecutor, date : LocalDate, scheduleId : number | null, routineId : number | null, routineName : string, status : CompletionStatus) : Promise<void>
    {
        const key = date.toString();
        // A routine is matched by id when it still exists, otherwise by its name snapshot, so re-submitting replaces instead of duplicating.
        const existing = await sql.first<CompletionRow>(
            'SELECT * FROM workout_completions WHERE dateKey = ? AND ((? IS NOT NULL AND routineId = ?) OR (? IS NULL AND routineId IS NULL AND routineName = ?)) LIMIT 1',
            [key, routineId, routineId, routineId, routineName]
        );
        const now = this.clock();
        if (existing == null)
        {
            await sql.run(
                'INSERT INTO workout_completions (dateKey, scheduleId, routineId, routineName, status, completedAt) VALUES (?, ?, ?, ?, ?, ?)',
                [key, scheduleId, routineId, routineName, status.storageKey, now]
            );
        }
        else
        {
            await sql.run('UPDATE workout_completions SET scheduleId = ?, routineName = ?, status = ?, completedAt = ? WHERE id = ?', [scheduleId, routineName, status.storageKey, now, existing.id]);
        }
    }

    private async recordProgressTx(sql : SqlExecutor, entry : ProgressEntry) : Promise<number>
    {
        const result = await sql.run(
            'INSERT INTO exercise_progress (exerciseId, routineId, scheduleId, dateKey, completedAt, metric, weightUnit, distanceUnit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [entry.exerciseId, entry.routineId, entry.scheduleId, entry.date.toString(), entry.completedAt, entry.metric.storageKey, entry.weightUnit.storageKey, entry.distanceUnit.storageKey]
        );
        const id = result.lastInsertRowId;
        for (let index = 0; index < entry.sets.length; index++)
        {
            const set = entry.sets[index];
            await sql.run('INSERT INTO progress_sets (progressId, setNumber, value, weight, skipped) VALUES (?, ?, ?, ?, ?)', [id, index, set.value, set.weight, toSqlBoolean(set.skipped)]);
        }
        return id;
    }

    private async importRoutineTx(sql : SqlExecutor, routine : Routine) : Promise<number>
    {
        const slots : RoutineSlot[] = [];
        for (const slot of routine.slots)
        {
            const stored : Exercise[] = [];
            for (const option of slot.options)
            {
                const id = await this.saveExerciseTx(sql, option.copy({ id: 0 }));
                stored.push(option.copy({ id }));
            }
            slots.push(new RoutineSlot(stored, slot.safePreferredIndex));
        }
        return this.saveRoutineTx(sql, routine.copy({ id: 0, slots }));
    }

    private async importScheduleTx(sql : SqlExecutor, schedule : Schedule, activate : boolean) : Promise<number>
    {
        const storedByKey = new Map<string, Routine>();
        const week : Routine[][] = [];
        for (const day of schedule.days)
        {
            const stored : Routine[] = [];
            for (const routine of day)
            {
                const key = JSON.stringify(routine);
                let persisted = storedByKey.get(key);
                if (persisted == null)
                {
                    const id = await this.importRoutineTx(sql, routine);
                    persisted = routine.copy({ id });
                    storedByKey.set(key, persisted);
                }
                stored.push(persisted);
            }
            week.push(stored);
        }
        return this.saveScheduleTx(sql, schedule.copy({ id: 0, isActive: activate, days: week }));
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

    private findSession(sql : SqlExecutor, routineId : number, scheduleId : number | null, dateKey : string) : Promise<SessionRow | null>
    {
        // scheduleId may be null for an unscheduled workout, so the match treats NULL as a value.
        return sql.first<SessionRow>(
            'SELECT * FROM workout_sessions WHERE routineId = ? AND dateKey = ? AND ((? IS NULL AND scheduleId IS NULL) OR scheduleId = ?) LIMIT 1',
            [routineId, dateKey, scheduleId, scheduleId]
        );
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
