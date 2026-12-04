/*
 * ExerciseMetric
 * How an exercise's per-set value is measured. The metric decides how a set's `value` is interpreted: a rep count, a duration in seconds, or a distance in the exercise's distance unit.
 */
export class ExerciseMetric
{
    static readonly REPS : ExerciseMetric = new ExerciseMetric('reps', 'Reps', 0);
    static readonly TIME : ExerciseMetric = new ExerciseMetric('time', 'Time', 1);
    static readonly DISTANCE : ExerciseMetric = new ExerciseMetric('distance', 'Distance', 2);
    static readonly entries : readonly ExerciseMetric[] = [ExerciseMetric.REPS, ExerciseMetric.TIME, ExerciseMetric.DISTANCE];

    private constructor(readonly storageKey : string, readonly displayName : string, readonly ordinal : number)
    {
    }

    // Unknown keys fall back to reps so data from older share payloads still loads.
    static fromKey(key : string | null | undefined) : ExerciseMetric
    {
        return ExerciseMetric.entries.find((entry) => entry.storageKey === key) ?? ExerciseMetric.REPS;
    }

    toJSON() : string
    {
        return this.storageKey;
    }

    toString() : string
    {
        return this.storageKey;
    }
}

/*
 * DistanceUnit
 * Unit a distance-metric exercise is measured in. Conversion factors are NIST-exact metres per unit.
 */
export class DistanceUnit
{
    static readonly METERS : DistanceUnit = new DistanceUnit('m', 'm', 'Meters', 1.0, 0);
    static readonly YARDS : DistanceUnit = new DistanceUnit('yd', 'yd', 'Yards', 0.9144, 1);
    static readonly FEET : DistanceUnit = new DistanceUnit('ft', 'ft', 'Feet', 0.3048, 2);
    static readonly entries : readonly DistanceUnit[] = [DistanceUnit.METERS, DistanceUnit.YARDS, DistanceUnit.FEET];

    private constructor(readonly storageKey : string, readonly label : string, readonly displayName : string, readonly metersPerUnit : number, readonly ordinal : number)
    {
    }

    // Cycles meters -> yards -> feet -> meters for the in-workout unit toggle.
    next() : DistanceUnit
    {
        return DistanceUnit.entries[(this.ordinal + 1) % DistanceUnit.entries.length];
    }

    static fromKey(key : string | null | undefined) : DistanceUnit
    {
        return DistanceUnit.entries.find((entry) => entry.storageKey === key) ?? DistanceUnit.METERS;
    }

    toJSON() : string
    {
        return this.storageKey;
    }

    toString() : string
    {
        return this.storageKey;
    }
}

/*
 * WeightUnit
 * Unit for per-set load. Each unit knows the standard barbell weight used by the "per side" helper so a kg exercise does not subtract a 45 lb bar.
 */
export class WeightUnit
{
    static readonly LBS : WeightUnit = new WeightUnit('lbs', 'lbs', 45.0, 0);
    static readonly KG : WeightUnit = new WeightUnit('kg', 'kg', 20.0, 1);
    static readonly entries : readonly WeightUnit[] = [WeightUnit.LBS, WeightUnit.KG];

    private constructor(readonly storageKey : string, readonly label : string, readonly barWeight : number, readonly ordinal : number)
    {
    }

    other() : WeightUnit
    {
        return this === WeightUnit.LBS ? WeightUnit.KG : WeightUnit.LBS;
    }

    // Plates on one side of a standard bar for a given total; a total lighter than the bar means no plates rather than a negative load.
    perSide(total : number) : number
    {
        return Math.max((total - this.barWeight) / 2, 0);
    }

    totalFromPerSide(perSide : number) : number
    {
        return this.barWeight + Math.max(perSide, 0) * 2;
    }

    static fromKey(key : string | null | undefined) : WeightUnit
    {
        return WeightUnit.entries.find((entry) => entry.storageKey === key) ?? WeightUnit.LBS;
    }

    toJSON() : string
    {
        return this.storageKey;
    }

    toString() : string
    {
        return this.storageKey;
    }
}

/*
 * CompletionStatus
 * Outcome recorded when a routine is submitted: every exercise done, some done, or none done.
 */
export class CompletionStatus
{
    static readonly COMPLETED : CompletionStatus = new CompletionStatus('completed', 'Completed');
    static readonly PARTIAL : CompletionStatus = new CompletionStatus('partial', 'Partial');
    static readonly SKIPPED : CompletionStatus = new CompletionStatus('skipped', 'Skipped');
    static readonly entries : readonly CompletionStatus[] = [CompletionStatus.COMPLETED, CompletionStatus.PARTIAL, CompletionStatus.SKIPPED];

    private constructor(readonly storageKey : string, readonly displayName : string)
    {
    }

    static fromKey(key : string | null | undefined) : CompletionStatus | null
    {
        return CompletionStatus.entries.find((entry) => entry.storageKey === key) ?? null;
    }

    toJSON() : string
    {
        return this.storageKey;
    }

    toString() : string
    {
        return this.storageKey;
    }
}
