import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { DAYS_PER_WEEK, Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { fromSqlBoolean } from './SqlDriver';

/*
 * Row shapes returned by SQLite and their translation to immutable domain models. All ordering of child rows happens here so callers never depend on query order, mirroring the original Room mappers.
 */

export interface ExerciseRow
{
    id : number;
    name : string;
    description : string;
    metric : string;
    uniformSets : number;
    barExercise : number;
    weightUnit : string;
    distanceUnit : string;
    restSeconds : number;
    createdAt : number;
    repRangeMin : number | null;
    repRangeMax : number | null;
    syncId : string | null;
    bodyweight : number;
    muscleGroups : string;
}

export interface ExerciseSetRow
{
    id : number;
    exerciseId : number;
    setNumber : number;
    value : number;
    weight : number;
    note : string;
    warmup : number;
}

export interface RoutineRow
{
    id : number;
    name : string;
    description : string;
    createdAt : number;
    syncId : string | null;
}

export interface RoutineExerciseRow
{
    id : number;
    routineId : number;
    exerciseId : number;
    slotOrder : number;
    altOrder : number;
    preferred : number;
    supersetGroup : number;
}

export interface ScheduleRow
{
    id : number;
    name : string;
    isActive : number;
    startDate : string;
    endDate : string | null;
    createdAt : number;
    syncId : string | null;
    syncBase : string | null;
}

export interface ScheduleRoutineRow
{
    id : number;
    scheduleId : number;
    dayOfWeek : number;
    routineId : number;
    sortOrder : number;
}

export interface SessionRow
{
    id : number;
    routineId : number;
    scheduleId : number | null;
    dateKey : string;
    payload : string;
    updatedAt : number;
}

export interface CompletionRow
{
    id : number;
    dateKey : string;
    scheduleId : number | null;
    routineId : number | null;
    routineName : string;
    status : string;
    completedAt : number;
    startedAt : number | null;
    durationSeconds : number | null;
}

export interface ProgressRow
{
    id : number;
    exerciseId : number;
    routineId : number | null;
    scheduleId : number | null;
    dateKey : string;
    completedAt : number;
    metric : string;
    weightUnit : string;
    distanceUnit : string;
    startedAt : number | null;
    durationSeconds : number | null;
}

export interface ProgressSetRow
{
    id : number;
    progressId : number;
    setNumber : number;
    value : number;
    weight : number;
    skipped : number;
    completedAt : number | null;
    warmup : number;
}

export function groupBy<T, K>(items : readonly T[], key : (item : T) => K) : Map<K, T[]>
{
    const groups = new Map<K, T[]>();
    for (const item of items)
    {
        const groupKey = key(item);
        const group = groups.get(groupKey);
        if (group == null)
        {
            groups.set(groupKey, [item]);
        }
        else
        {
            group.push(item);
        }
    }
    return groups;
}

function sortedBy<T>(items : readonly T[], key : (item : T) => number) : T[]
{
    return [...items].sort((a, b) => key(a) - key(b));
}

export function exerciseToDomain(row : ExerciseRow, sets : readonly ExerciseSetRow[]) : Exercise
{
    return new Exercise({
        id: row.id,
        syncId: row.syncId ?? '',
        name: row.name,
        description: row.description,
        metric: ExerciseMetric.fromKey(row.metric),
        uniformSets: fromSqlBoolean(row.uniformSets),
        barExercise: fromSqlBoolean(row.barExercise),
        bodyweight: fromSqlBoolean(row.bodyweight),
        weightUnit: WeightUnit.fromKey(row.weightUnit),
        distanceUnit: DistanceUnit.fromKey(row.distanceUnit),
        restSeconds: row.restSeconds,
        repRange: RepRange.of(row.repRangeMin, row.repRangeMax),
        muscleGroups: MuscleGroup.parseList(row.muscleGroups),
        sets: sortedBy(sets, (set) => set.setNumber).map((set) => new ExerciseSet(set.value, set.weight, set.note, false, null, fromSqlBoolean(set.warmup)))
    });
}

// Groups slot rows by slot order, orders options by alternative order, and drops options whose exercise no longer exists. Every row of a slot carries the slot's superset group, so the first surviving row is as good as any.
export function routineToDomain(row : RoutineRow, entries : readonly RoutineExerciseRow[], exercisesById : ReadonlyMap<number, Exercise>) : Routine
{
    const bySlot = groupBy(entries, (entry) => entry.slotOrder);
    const slots : RoutineSlot[] = [];
    for (const slotOrder of [...bySlot.keys()].sort((a, b) => a - b))
    {
        const ordered = sortedBy(bySlot.get(slotOrder) ?? [], (entry) => entry.altOrder)
            .filter((entry) => exercisesById.has(entry.exerciseId));
        if (ordered.length === 0)
        {
            continue;
        }
        const preferred = Math.max(ordered.findIndex((entry) => fromSqlBoolean(entry.preferred)), 0);
        slots.push(new RoutineSlot(ordered.map((entry) => exercisesById.get(entry.exerciseId) as Exercise), preferred, ordered[0].supersetGroup ?? 0));
    }
    return new Routine({ id: row.id, syncId: row.syncId ?? '', name: row.name, description: row.description, slots });
}

export function scheduleToDomain(row : ScheduleRow, assignments : readonly ScheduleRoutineRow[], routinesById : ReadonlyMap<number, Routine>, today : LocalDate) : Schedule
{
    const week : Routine[][] = Array.from({ length: DAYS_PER_WEEK }, () => []);
    for (const [dayIndex, rows] of groupBy(assignments, (assignment) => assignment.dayOfWeek))
    {
        if (dayIndex >= 0 && dayIndex < DAYS_PER_WEEK)
        {
            week[dayIndex] = sortedBy(rows, (assignment) => assignment.sortOrder)
                .map((assignment) => routinesById.get(assignment.routineId))
                .filter((routine) : routine is Routine => routine != null);
        }
    }
    return new Schedule({
        id: row.id,
        syncId: row.syncId ?? '',
        name: row.name,
        isActive: fromSqlBoolean(row.isActive),
        startDate: LocalDate.tryParse(row.startDate) ?? today,
        endDate: LocalDate.tryParse(row.endDate),
        days: week
    });
}

export function completionToDomain(row : CompletionRow, today : LocalDate) : WorkoutCompletion
{
    return new WorkoutCompletion({
        id: row.id,
        date: LocalDate.tryParse(row.dateKey) ?? today,
        scheduleId: row.scheduleId,
        routineId: row.routineId,
        routineName: row.routineName,
        status: CompletionStatus.fromKey(row.status) ?? CompletionStatus.SKIPPED,
        completedAt: row.completedAt,
        startedAt: row.startedAt ?? null,
        durationSeconds: row.durationSeconds ?? null
    });
}

export function progressToDomain(row : ProgressRow, sets : readonly ProgressSetRow[], today : LocalDate) : ProgressEntry
{
    return new ProgressEntry({
        id: row.id,
        exerciseId: row.exerciseId,
        routineId: row.routineId,
        scheduleId: row.scheduleId,
        date: LocalDate.tryParse(row.dateKey) ?? today,
        completedAt: row.completedAt,
        metric: ExerciseMetric.fromKey(row.metric),
        weightUnit: WeightUnit.fromKey(row.weightUnit),
        distanceUnit: DistanceUnit.fromKey(row.distanceUnit),
        sets: sortedBy(sets, (set) => set.setNumber).map((set) => new ExerciseSet(set.value, set.weight, '', fromSqlBoolean(set.skipped), set.completedAt ?? null, fromSqlBoolean(set.warmup))),
        startedAt: row.startedAt ?? null,
        durationSeconds: row.durationSeconds ?? null
    });
}
