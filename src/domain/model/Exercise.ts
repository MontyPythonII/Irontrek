import * as UnitConversion from '../logic/UnitConversion';
import { DistanceUnit, ExerciseMetric, WeightUnit } from './Units';

/*
 * ExerciseSet
 * One set's target or performed data. `value` is interpreted through the parent exercise's metric. `note` is author guidance such as "warmup" and `skipped` marks a set the user chose not to perform. `completedAt` is when a performed set was marked done in a workout; planned sets, skipped sets and sets logged before workouts were timed have none.
 */
export class ExerciseSet
{
    constructor(
        readonly value : number,
        readonly weight : number,
        readonly note : string = '',
        readonly skipped : boolean = false,
        readonly completedAt : number | null = null
    )
    {
    }

    copy(changes : Partial<ExerciseSetFields>) : ExerciseSet
    {
        return new ExerciseSet(
            changes.value ?? this.value,
            changes.weight ?? this.weight,
            changes.note ?? this.note,
            changes.skipped ?? this.skipped,
            changes.completedAt !== undefined ? changes.completedAt : this.completedAt
        );
    }
}

export interface ExerciseSetFields
{
    value : number;
    weight : number;
    note : string;
    skipped : boolean;
    completedAt : number | null;
}

/*
 * RepRange
 * Suggested repetition window for a rep-based exercise. It is guidance shown while logging a workout and never limits the reps the user records.
 */
export class RepRange
{
    constructor(readonly min : number, readonly max : number)
    {
    }

    // Stored and imported bounds pass through here so a half-filled, inverted or fractional window shows no suggestion instead of a misleading one.
    static of(min : number | null | undefined, max : number | null | undefined) : RepRange | null
    {
        if (min == null || max == null || !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min)
        {
            return null;
        }
        return new RepRange(min, max);
    }

    get isSingle() : boolean
    {
        return this.min === this.max;
    }
}

export interface ExerciseFields
{
    id : number;
    syncId : string;
    name : string;
    description : string;
    metric : ExerciseMetric;
    uniformSets : boolean;
    barExercise : boolean;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    restSeconds : number;
    repRange : RepRange | null;
    sets : readonly ExerciseSet[];
}

export type ExerciseInit = Partial<ExerciseFields> & { name : string };

export interface UniformExerciseInit
{
    name : string;
    description? : string;
    sets : number;
    value : number;
    weight : number;
    metric? : ExerciseMetric;
    barExercise? : boolean;
    weightUnit? : WeightUnit;
    distanceUnit? : DistanceUnit;
    restSeconds? : number;
    repRange? : RepRange | null;
}

/*
 * Exercise
 * Immutable description of an exercise: identity, how it is measured, its units, inter-set rest, an optional suggested rep range, and the ordered per-set defaults that seed each workout. The syncId is a device-independent identity that travels in share codes so a later share of the same plan can update this exercise instead of duplicating it; an empty syncId means storage assigns one.
 */
export class Exercise implements ExerciseFields
{
    readonly id : number;
    readonly syncId : string;
    readonly name : string;
    readonly description : string;
    readonly metric : ExerciseMetric;
    readonly uniformSets : boolean;
    readonly barExercise : boolean;
    readonly weightUnit : WeightUnit;
    readonly distanceUnit : DistanceUnit;
    readonly restSeconds : number;
    readonly repRange : RepRange | null;
    readonly sets : readonly ExerciseSet[];

    constructor(init : ExerciseInit)
    {
        this.id = init.id ?? 0;
        this.syncId = init.syncId ?? '';
        this.name = init.name;
        this.description = init.description ?? '';
        this.metric = init.metric ?? ExerciseMetric.REPS;
        this.uniformSets = init.uniformSets ?? true;
        this.barExercise = init.barExercise ?? false;
        this.weightUnit = init.weightUnit ?? WeightUnit.LBS;
        this.distanceUnit = init.distanceUnit ?? DistanceUnit.METERS;
        this.restSeconds = init.restSeconds ?? 0;
        this.repRange = init.repRange ?? null;
        this.sets = init.sets ?? [];
    }

    copy(changes : Partial<ExerciseFields>) : Exercise
    {
        return new Exercise({ ...this.fields(), ...changes });
    }

    fields() : ExerciseFields
    {
        return {
            id: this.id,
            syncId: this.syncId,
            name: this.name,
            description: this.description,
            metric: this.metric,
            uniformSets: this.uniformSets,
            barExercise: this.barExercise,
            weightUnit: this.weightUnit,
            distanceUnit: this.distanceUnit,
            restSeconds: this.restSeconds,
            repRange: this.repRange,
            sets: this.sets
        };
    }

    // The range only means something for rep work, so time and distance exercises never surface one even if stale data carries it.
    get suggestedRepRange() : RepRange | null
    {
        return this.metric === ExerciseMetric.REPS ? this.repRange : null;
    }

    get setCount() : number
    {
        return this.sets.length;
    }

    // True when any set carries load, which decides whether weight is shown in summaries.
    get hasWeight() : boolean
    {
        return this.sets.some((set) => set.weight > 0);
    }

    // Volume only makes sense for rep work where load times reps is meaningful.
    get totalVolume() : number
    {
        if (this.metric !== ExerciseMetric.REPS)
        {
            return 0;
        }
        return this.sets.reduce((sum, set) => sum + set.value * set.weight, 0);
    }

    // Builds an exercise whose sets all share one value and weight, the most common authoring case.
    static uniform(init : UniformExerciseInit) : Exercise
    {
        const snapped = UnitConversion.snapWeightToHalf(init.weight);
        return new Exercise({
            name: init.name,
            description: init.description ?? '',
            metric: init.metric ?? ExerciseMetric.REPS,
            uniformSets: true,
            barExercise: init.barExercise ?? false,
            weightUnit: init.weightUnit ?? WeightUnit.LBS,
            distanceUnit: init.distanceUnit ?? DistanceUnit.METERS,
            restSeconds: init.restSeconds ?? 0,
            repRange: init.repRange ?? null,
            sets: Array.from({ length: init.sets }, () => new ExerciseSet(init.value, snapped))
        });
    }
}
