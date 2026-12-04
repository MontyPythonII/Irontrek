import { ExerciseSet } from '../model/Exercise';
import { ProgressEntry } from '../model/Tracking';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../model/Units';
import { roundToInt } from './NumberFormat';
import * as UnitConversion from './UnitConversion';

/*
 * Pure statistics over logged sessions. Every aggregate ignores skipped sets so placeholder values never inflate records, and entries logged in other units are normalised before comparison.
 */

export function maxWeight(entry : ProgressEntry) : number
{
    const performed = entry.performedSets;
    return performed.length === 0 ? 0 : Math.max(...performed.map((set) => set.weight));
}

export function averageWeight(entry : ProgressEntry) : number
{
    const performed = entry.performedSets;
    if (performed.length === 0)
    {
        return 0;
    }
    return performed.reduce((sum, set) => sum + set.weight, 0) / performed.length;
}

export function maxValue(entry : ProgressEntry) : number
{
    const performed = entry.performedSets;
    return performed.length === 0 ? 0 : Math.max(...performed.map((set) => set.value));
}

export function totalValue(entry : ProgressEntry) : number
{
    return entry.performedSets.reduce((sum, set) => sum + set.value, 0);
}

export function totalVolume(entry : ProgressEntry) : number
{
    if (entry.metric !== ExerciseMetric.REPS)
    {
        return 0;
    }
    return entry.performedSets.reduce((sum, set) => sum + set.value * set.weight, 0);
}

export function performedSetCount(entry : ProgressEntry) : number
{
    return entry.performedSets.length;
}

// Epley estimate: weight × (1 + reps / 30). A single rep is the lift itself.
export function epleyOneRepMax(set : ExerciseSet) : number
{
    const reps = roundToInt(set.value);
    if (reps <= 0 || set.weight <= 0)
    {
        return 0;
    }
    if (reps === 1)
    {
        return set.weight;
    }
    return set.weight * (1 + reps / 30);
}

export function bestOneRepMax(entry : ProgressEntry) : number
{
    if (entry.metric !== ExerciseMetric.REPS)
    {
        return 0;
    }
    const performed = entry.performedSets;
    return performed.length === 0 ? 0 : Math.max(...performed.map(epleyOneRepMax));
}

export function hasWeightData(entries : readonly ProgressEntry[]) : boolean
{
    return entries.some((entry) => entry.performedSets.some((set) => set.weight > 0));
}

// Rewrites every entry into the target units so sessions logged before a unit change still line up on one axis.
export function normalise(entries : readonly ProgressEntry[], weightUnit : WeightUnit, distanceUnit : DistanceUnit) : ProgressEntry[]
{
    return entries.map((entry) =>
    {
        const isDistance = entry.metric === ExerciseMetric.DISTANCE;
        const sameUnits = entry.weightUnit === weightUnit && (!isDistance || entry.distanceUnit === distanceUnit);
        if (sameUnits)
        {
            return entry;
        }
        return entry.copy({
            weightUnit,
            distanceUnit: isDistance ? distanceUnit : entry.distanceUnit,
            sets: entry.sets.map((set) => set.copy({
                weight: UnitConversion.convertWeight(set.weight, entry.weightUnit, weightUnit),
                value: isDistance ? UnitConversion.convertDistance(set.value, entry.distanceUnit, distanceUnit) : set.value
            }))
        });
    });
}

// Percentage change from first to last point, or null when the baseline is zero.
export function percentChange(first : number, last : number) : number | null
{
    if (first <= 0)
    {
        return null;
    }
    return roundToInt(((last - first) / first) * 100);
}

// Grid step that yields roughly five lines: 1, 2, or 5 times a power of ten.
export function niceInterval(range : number) : number
{
    if (range <= 0 || Number.isNaN(range))
    {
        return 1;
    }
    const rough = range / 5;
    const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
    const normalized = rough / magnitude;
    let nice : number;
    if (normalized <= 1)
    {
        nice = 1;
    }
    else if (normalized <= 2)
    {
        nice = 2;
    }
    else if (normalized <= 5)
    {
        nice = 5;
    }
    else
    {
        nice = 10;
    }
    return nice * magnitude;
}

// Axis bounds padded so the line never touches the frame, snapped to the grid step.
export function axisBounds(values : readonly number[], minimumPadding : number) : [number, number]
{
    if (values.length === 0)
    {
        return [0, 1];
    }
    const low = Math.min(...values);
    const high = Math.max(...values);
    const padding = Math.max((high - low) * 0.15, minimumPadding);
    const step = niceInterval(high - low + padding * 2);
    const lower = Math.floor((low - padding) / step) * step;
    const upper = Math.ceil((high + padding) / step) * step;
    return [low >= 0 ? Math.max(lower, 0) : lower, upper <= lower ? lower + step : upper];
}

// How many points to skip between x-axis labels so they never overlap.
export function labelStride(pointCount : number) : number
{
    if (pointCount <= 6)
    {
        return 1;
    }
    if (pointCount <= 12)
    {
        return 2;
    }
    if (pointCount <= 24)
    {
        return 4;
    }
    return Math.ceil(pointCount / 6);
}
