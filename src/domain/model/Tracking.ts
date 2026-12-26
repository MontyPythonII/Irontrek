import { ExerciseSet } from './Exercise';
import { LocalDate } from './LocalDate';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from './Units';

export interface WorkoutCompletionFields
{
    id : number;
    date : LocalDate;
    scheduleId : number | null;
    routineId : number | null;
    routineName : string;
    status : CompletionStatus;
    completedAt : number;
}

/*
 * WorkoutCompletion
 * Outcome of one routine on one calendar day. The routine id is kept for exact attribution and the name is snapshotted so history survives renames and deletions.
 */
export class WorkoutCompletion implements WorkoutCompletionFields
{
    readonly id : number;
    readonly date : LocalDate;
    readonly scheduleId : number | null;
    readonly routineId : number | null;
    readonly routineName : string;
    readonly status : CompletionStatus;
    readonly completedAt : number;

    constructor(init : Omit<WorkoutCompletionFields, 'id'> & { id? : number })
    {
        this.id = init.id ?? 0;
        this.date = init.date;
        this.scheduleId = init.scheduleId;
        this.routineId = init.routineId;
        this.routineName = init.routineName;
        this.status = init.status;
        this.completedAt = init.completedAt;
    }
}

export interface ProgressEntryFields
{
    id : number;
    exerciseId : number;
    routineId : number | null;
    scheduleId : number | null;
    date : LocalDate;
    completedAt : number;
    metric : ExerciseMetric;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    sets : readonly ExerciseSet[];
}

/*
 * ProgressEntry
 * One logged performance of an exercise with its per-set results. Metric and units are snapshotted at log time so later edits to the exercise cannot relabel old history.
 */
export class ProgressEntry implements ProgressEntryFields
{
    readonly id : number;
    readonly exerciseId : number;
    readonly routineId : number | null;
    readonly scheduleId : number | null;
    readonly date : LocalDate;
    readonly completedAt : number;
    readonly metric : ExerciseMetric;
    readonly weightUnit : WeightUnit;
    readonly distanceUnit : DistanceUnit;
    readonly sets : readonly ExerciseSet[];

    constructor(init : Omit<ProgressEntryFields, 'id'> & { id? : number })
    {
        this.id = init.id ?? 0;
        this.exerciseId = init.exerciseId;
        this.routineId = init.routineId;
        this.scheduleId = init.scheduleId;
        this.date = init.date;
        this.completedAt = init.completedAt;
        this.metric = init.metric;
        this.weightUnit = init.weightUnit;
        this.distanceUnit = init.distanceUnit;
        this.sets = init.sets;
    }

    copy(changes : Partial<ProgressEntryFields>) : ProgressEntry
    {
        return new ProgressEntry({
            id: this.id,
            exerciseId: this.exerciseId,
            routineId: this.routineId,
            scheduleId: this.scheduleId,
            date: this.date,
            completedAt: this.completedAt,
            metric: this.metric,
            weightUnit: this.weightUnit,
            distanceUnit: this.distanceUnit,
            sets: this.sets,
            ...changes
        });
    }

    // Only sets the user actually performed contribute to statistics; skipped sets keep their placeholder values.
    get performedSets() : ExerciseSet[]
    {
        return this.sets.filter((set) => !set.skipped);
    }
}

// The logged sessions and day outcomes that belong to one schedule's exercises and routines, as sent along when a schedule is shared with progress.
export interface ScheduleHistory
{
    readonly progress : readonly ProgressEntry[];
    readonly completions : readonly WorkoutCompletion[];
}

// Per-exercise aggregate used by the progress grid: how many sessions were logged, when the latest was saved, and the latest day one belongs to. The two differ for a back-filled session, which is saved long after its day.
export interface ProgressSummary
{
    readonly exerciseId : number;
    readonly sessionCount : number;
    readonly lastCompletedAt : number | null;
    readonly lastDate : LocalDate | null;
}

// Peak load of one logged session, already converted into the owning exercise's current unit so the grid sparkline stays on one scale.
export interface SparklinePoint
{
    readonly completedAt : number;
    readonly maxWeight : number;
}
