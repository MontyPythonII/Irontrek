import { Exercise, ExerciseSet, RepRange } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../model/Units';
import { formatFixed, roundToInt } from './NumberFormat';

/*
 * Display formatting shared by every screen so numbers, durations, and dates read identically everywhere.
 */

const MONTH_NAMES : readonly string[] = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_NAMES_ISO : readonly string[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// "1 exercise" / "3 exercises"; the plural defaults to adding an s.
export function count(amount : number, singular : string, plural : string = singular + 's') : string
{
    return `${amount} ${amount === 1 ? singular : plural}`;
}

// Drops a trailing ".0" so whole numbers never show a decimal.
export function number(value : number) : string
{
    if (Number.isInteger(value))
    {
        return String(value === 0 ? 0 : value);
    }
    return formatFixed(value, 1);
}

export function weight(value : number, unit? : WeightUnit) : string
{
    return unit == null ? number(value) : `${number(value)} ${unit.label}`;
}

// Rep counts are whole, durations use seconds or m:ss, distances carry their unit and roll over to km when metric.
export function metricValue(metric : ExerciseMetric, value : number, distanceUnit : DistanceUnit = DistanceUnit.METERS) : string
{
    if (metric === ExerciseMetric.REPS)
    {
        return String(roundToInt(value));
    }
    if (metric === ExerciseMetric.TIME)
    {
        return duration(roundToInt(value));
    }
    if (distanceUnit === DistanceUnit.METERS && value >= 1000)
    {
        return `${formatFixed(value / 1000, 2)} km`;
    }
    return `${number(value)} ${distanceUnit.label}`;
}

// Suffix label for a metric value field: "reps", "sec", or the distance unit.
export function metricUnitLabel(metric : ExerciseMetric, distanceUnit : DistanceUnit) : string
{
    if (metric === ExerciseMetric.REPS)
    {
        return 'reps';
    }
    return metric === ExerciseMetric.TIME ? 'sec' : distanceUnit.label;
}

// "8–12 reps", or "8 reps" when both bounds match.
export function repRange(range : RepRange) : string
{
    return range.isSingle ? count(range.min, 'rep') : `${range.min}–${range.max} reps`;
}

// Short durations read as "45s"; anything a minute or longer reads as "1:30".
export function duration(seconds : number) : string
{
    const safe = Math.max(seconds, 0);
    return safe < 60 ? `${safe}s` : clock(safe);
}

// Always m:ss, used by live countdowns so the width never jumps.
export function clock(seconds : number) : string
{
    const safe = Math.max(Math.trunc(seconds), 0);
    return `${Math.trunc(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

// How long a workout or an exercise has run: m:ss, growing to h:mm:ss past the hour.
export function elapsed(seconds : number) : string
{
    const safe = Math.max(Math.trunc(seconds), 0);
    if (safe < 3600)
    {
        return clock(safe);
    }
    const minutes = Math.trunc((safe % 3600) / 60);
    return `${Math.trunc(safe / 3600)}:${String(minutes).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

// How an exercise went on the clock as short phrases, such as "took 6:12" and "avg rest 1:40". Empty when nothing was timed.
export function timingParts(durationSeconds : number | null, averageRestSeconds : number | null) : string[]
{
    const parts : string[] = [];
    if (durationSeconds != null)
    {
        parts.push(`took ${elapsed(durationSeconds)}`);
    }
    if (averageRestSeconds != null)
    {
        parts.push(`avg rest ${elapsed(averageRestSeconds)}`);
    }
    return parts;
}

// Joins phrases into one caption that starts with a capital, such as "Took 6:12 · avg rest 1:40". Null when there is nothing to say.
export function captionLine(parts : readonly string[]) : string | null
{
    const line = parts.join(' · ');
    return line.length === 0 ? null : line.charAt(0).toUpperCase() + line.slice(1);
}

// "6:02 PM", in the phone's own time zone.
export function timeOfDay(epochMillis : number) : string
{
    const date = new Date(epochMillis);
    const hours = date.getHours();
    return `${hours % 12 === 0 ? 12 : hours % 12}:${String(date.getMinutes()).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

// Rest durations read naturally: "Off", "45s", "1m", "1m 30s".
export function restLabel(seconds : number) : string
{
    if (seconds <= 0)
    {
        return 'Off';
    }
    const minutes = Math.trunc(seconds / 60);
    const remainder = seconds % 60;
    if (minutes === 0)
    {
        return `${remainder}s`;
    }
    return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

// Card summary such as "3 sets × 10 · 135 lbs" or a range when sets differ.
export function setsSummary(exercise : Exercise) : string
{
    const sets = exercise.sets;
    if (sets.length === 0)
    {
        return '0 sets';
    }
    const showWeight = exercise.hasWeight;
    const format = (value : number) : string => metricValue(exercise.metric, value, exercise.distanceUnit);
    const first = sets[0];
    // The sets themselves decide, not the exercise's uniform flag: defaults carried over from a workout can differ per set while an older database still has the flag on.
    if (sets.every((set) => set.value === first.value && set.weight === first.weight))
    {
        const base = `${sets.length} sets × ${format(first.value)}`;
        return showWeight ? `${base} · ${weight(first.weight, exercise.weightUnit)}` : base;
    }
    const values = sets.map((set) => set.value);
    const minValue = Math.min(...values);
    const maxValue = Math.max(...values);
    const valueText = minValue === maxValue ? format(minValue) : `${format(minValue)}–${format(maxValue)}`;
    if (!showWeight)
    {
        return `${sets.length} sets · ${valueText}`;
    }
    const weights = sets.map((set) => set.weight);
    const minWeight = Math.min(...weights);
    const maxWeight = Math.max(...weights);
    const weightText = minWeight === maxWeight ? weight(minWeight) : `${weight(minWeight)}–${weight(maxWeight)}`;
    return `${sets.length} sets · ${valueText} · ${weightText} ${exercise.weightUnit.label}`;
}

// Compact performed summary for a finished exercise card, excluding skipped sets.
export function performedSummary(metric : ExerciseMetric, sets : readonly ExerciseSet[], weightUnit : WeightUnit, distanceUnit : DistanceUnit) : string
{
    const performed = sets.filter((set) => !set.skipped);
    if (performed.length === 0)
    {
        return 'No sets performed';
    }
    const showWeight = performed.some((set) => set.weight > 0);
    const first = performed[0];
    const allSame = performed.every((set) => set.value === first.value && set.weight === first.weight);
    if (allSame)
    {
        const base = `${performed.length} sets × ${metricValue(metric, first.value, distanceUnit)}`;
        return showWeight ? `${base} · ${weight(first.weight, weightUnit)}` : base;
    }
    return performed
        .map((set) =>
        {
            const value = metricValue(metric, set.value, distanceUnit);
            return showWeight ? `${value} × ${weight(set.weight)}` : value;
        })
        .join(' · ');
}

// Calendar-day based relative label so a late-night session still reads as "Yesterday" the next morning.
export function relativeDay(date : LocalDate, today : LocalDate) : string
{
    const days = date.daysUntil(today);
    if (days < 0)
    {
        return shortDate(date);
    }
    if (days === 0)
    {
        return 'Today';
    }
    if (days === 1)
    {
        return 'Yesterday';
    }
    if (days < 7)
    {
        return `${days} days ago`;
    }
    if (days < 30)
    {
        return `${Math.trunc(days / 7)} wk ago`;
    }
    if (days < 365)
    {
        return `${Math.trunc(days / 30)} mo ago`;
    }
    return shortDate(date);
}

// "Dec 4"
export function shortDate(date : LocalDate) : string
{
    return `${shortMonth(date)} ${date.day}`;
}

// "Friday, Dec 4"
export function longDate(date : LocalDate) : string
{
    return `${DAY_NAMES_ISO[date.dayOfWeekIso - 1]}, ${shortMonth(date)} ${date.day}`;
}

// "December 2026"
export function monthYear(date : LocalDate) : string
{
    return `${MONTH_NAMES[date.month - 1]} ${date.year}`;
}

// "Dec 4, 2026"
export function fullDate(date : LocalDate) : string
{
    return `${shortMonth(date)} ${date.day}, ${date.year}`;
}

// Signed percentage such as "+12%" for progress badges.
export function signedPercent(percent : number) : string
{
    return percent >= 0 ? `+${percent}%` : `-${Math.abs(percent)}%`;
}

// Large volumes read as "1.2k" on compact axes.
export function compactNumber(value : number) : string
{
    if (Math.abs(value) >= 1000)
    {
        return `${formatFixed(value / 1000, 1)}k`;
    }
    return number(value);
}

function shortMonth(date : LocalDate) : string
{
    return MONTH_NAMES[date.month - 1].slice(0, 3);
}
