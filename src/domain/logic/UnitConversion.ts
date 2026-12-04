import { DistanceUnit, WeightUnit } from '../model/Units';

/*
 * Pure conversion helpers. Every committed weight sits on a 0.5 grid in its own unit so toggling units back and forth cannot accumulate drift, and distances round to one decimal for tidy display.
 */

const LBS_PER_KG : number = 2.2046226218;

export function snapWeightToHalf(value : number) : number
{
    if (!Number.isFinite(value))
    {
        return 0;
    }
    return Math.round(value * 2) / 2;
}

export function convertWeight(value : number, from : WeightUnit, to : WeightUnit) : number
{
    if (from === to)
    {
        return snapWeightToHalf(value);
    }
    const converted = from === WeightUnit.KG ? value * LBS_PER_KG : value / LBS_PER_KG;
    return snapWeightToHalf(converted);
}

export function convertDistance(value : number, from : DistanceUnit, to : DistanceUnit) : number
{
    if (from === to)
    {
        return value;
    }
    const meters = value * from.metersPerUnit;
    return Math.round((meters / to.metersPerUnit) * 10) / 10;
}
