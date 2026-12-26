import { ExerciseSet } from '../model/Exercise';
import { WeightUnit } from '../model/Units';

/*
 * Warmups
 * Suggests the warm-up sets that lead up to a working weight: a few lighter sets with fewer reps as the load climbs, so the lifter arrives at the first working set warm but not tired.
 */

// Share of the working weight and the most reps for each warm-up, lightest first.
const STEPS : readonly { readonly share : number; readonly maxReps : number }[] = [
    { share: 0.5, maxReps: 8 },
    { share: 0.7, maxReps: 5 },
    { share: 0.85, maxReps: 3 }
];

// Plates come in these jumps, so a suggested weight is always one that can be loaded.
function increment(unit : WeightUnit) : number
{
    return unit === WeightUnit.KG ? 2.5 : 5;
}

// Warm-up sets for a working set of `reps` at `weight`. A barbell lift never goes below the empty bar. A step that would be as heavy as the working set, or no heavier than the warm-up before it, is left out, which is why a light working weight gets fewer warm-ups and a very light one gets none.
export function generate(reps : number, weight : number, unit : WeightUnit, barExercise : boolean) : ExerciseSet[]
{
    if (!(reps > 0) || !(weight > 0))
    {
        return [];
    }
    const step = increment(unit);
    const floor = barExercise ? unit.barWeight : step;
    const warmups : ExerciseSet[] = [];
    for (const { share, maxReps } of STEPS)
    {
        const load = Math.max(Math.round((weight * share) / step) * step, floor);
        const previous = warmups[warmups.length - 1]?.weight ?? 0;
        if (load < weight && load > previous)
        {
            warmups.push(new ExerciseSet(Math.min(Math.round(reps), maxReps), load, '', false, null, true));
        }
    }
    return warmups;
}
