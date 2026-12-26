import { ExerciseSet } from './Exercise';
import { LocalDate } from './LocalDate';
import { MuscleGroup } from './MuscleGroup';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from './Units';

/*
 * WorkoutTimes
 * When a routine or an exercise was started and how long it ran on the workout clock, which stops while the workout is closed. Both are null for anything logged before workouts were timed.
 */
export interface WorkoutTimes
{
    readonly startedAt : number | null;
    readonly durationSeconds : number | null;
}

export const UNTIMED : WorkoutTimes = { startedAt: null, durationSeconds: null };

export interface WorkoutCompletionFields
{
    id : number;
    date : LocalDate;
    scheduleId : number | null;
    routineId : number | null;
    routineName : string;
    status : CompletionStatus;
    completedAt : number;
    startedAt : number | null;
    durationSeconds : number | null;
}

type TimedInit<Fields> = Omit<Fields, 'id' | 'startedAt' | 'durationSeconds'> & { id? : number; startedAt? : number | null; durationSeconds? : number | null };

/*
 * WorkoutCompletion
 * Outcome of one routine on one calendar day. The routine id is kept for exact attribution and the name is snapshotted so history survives renames and deletions. completedAt is when the workout was finished; startedAt and durationSeconds say when it began and how long it ran.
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
    readonly startedAt : number | null;
    readonly durationSeconds : number | null;

    constructor(init : TimedInit<WorkoutCompletionFields>)
    {
        this.id = init.id ?? 0;
        this.date = init.date;
        this.scheduleId = init.scheduleId;
        this.routineId = init.routineId;
        this.routineName = init.routineName;
        this.status = init.status;
        this.completedAt = init.completedAt;
        this.startedAt = init.startedAt ?? null;
        this.durationSeconds = init.durationSeconds ?? null;
    }

    copy(changes : Partial<WorkoutCompletionFields>) : WorkoutCompletion
    {
        return new WorkoutCompletion({
            id: this.id,
            date: this.date,
            scheduleId: this.scheduleId,
            routineId: this.routineId,
            routineName: this.routineName,
            status: this.status,
            completedAt: this.completedAt,
            startedAt: this.startedAt,
            durationSeconds: this.durationSeconds,
            ...changes
        });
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
    startedAt : number | null;
    durationSeconds : number | null;
}

/*
 * ProgressEntry
 * One logged performance of an exercise with its per-set results. Metric and units are snapshotted at log time so later edits to the exercise cannot relabel old history. completedAt is when the exercise was completed; startedAt and durationSeconds say when it was begun and how long it was the exercise in progress.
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
    readonly startedAt : number | null;
    readonly durationSeconds : number | null;

    constructor(init : TimedInit<ProgressEntryFields>)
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
        this.startedAt = init.startedAt ?? null;
        this.durationSeconds = init.durationSeconds ?? null;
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
            startedAt: this.startedAt,
            durationSeconds: this.durationSeconds,
            ...changes
        });
    }

    // Every set the user actually did, warm-ups included; skipped sets keep their placeholder values.
    get performedSets() : ExerciseSet[]
    {
        return this.sets.filter((set) => !set.skipped);
    }

    // The performed sets that count toward statistics. Warm-ups are logged so the day reads as it happened, but they would drag averages down and pad the set count.
    get workingSets() : ExerciseSet[]
    {
        return this.sets.filter((set) => !set.skipped && !set.warmup);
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

// How many working sets of one exercise were performed on one day, with the muscle groups the exercise is tagged with now. Retagging an exercise therefore moves its past sets as well.
export interface MuscleSetCount
{
    readonly date : LocalDate;
    readonly groups : readonly MuscleGroup[];
    readonly sets : number;
}

// Peak load of one logged session, already converted into the owning exercise's current unit so the grid sparkline stays on one scale.
export interface SparklinePoint
{
    readonly completedAt : number;
    readonly maxWeight : number;
}
