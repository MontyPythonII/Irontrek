import { ExerciseSet } from '../model/Exercise';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../model/Units';
import * as UnitConversion from './UnitConversion';

/*
 * Computes the per-set defaults to store after a workout. Performed values carry forward as the next session's targets; skipped sets keep their stored defaults converted into the current display units. Notes always survive because they are author guidance, not results.
 */

// Everything needed to decide one set's next default: its stored default (with the units it was stored in), its note, and what was actually performed in the current display units, or null when the set was skipped.
export interface PostWorkoutSetInput
{
    readonly skipped : boolean;
    readonly defaultValue : number;
    readonly defaultDistanceUnit : DistanceUnit;
    readonly defaultWeight : number;
    readonly defaultWeightUnit : WeightUnit;
    readonly note : string;
    readonly performedValue : number | null;
    readonly performedWeight : number | null;
    // A warm-up stays a warm-up next time, whatever was done in it.
    readonly warmup? : boolean;
}

export function build(metric : ExerciseMetric, sets : readonly PostWorkoutSetInput[], toDistanceUnit : DistanceUnit, toWeightUnit : WeightUnit) : ExerciseSet[]
{
    const isDistance = metric === ExerciseMetric.DISTANCE;
    return sets.map((input) =>
    {
        const convertedDefaultValue = isDistance
            ? UnitConversion.convertDistance(input.defaultValue, input.defaultDistanceUnit, toDistanceUnit)
            : input.defaultValue;
        const convertedDefaultWeight = UnitConversion.convertWeight(input.defaultWeight, input.defaultWeightUnit, toWeightUnit);
        const warmup = input.warmup ?? false;
        if (input.skipped)
        {
            return new ExerciseSet(convertedDefaultValue, convertedDefaultWeight, input.note, false, null, warmup);
        }
        return new ExerciseSet(
            input.performedValue ?? convertedDefaultValue,
            UnitConversion.snapWeightToHalf(input.performedWeight ?? convertedDefaultWeight),
            input.note,
            false,
            null,
            warmup
        );
    });
}
