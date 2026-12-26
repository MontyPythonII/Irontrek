import { ExerciseSet } from '../model/Exercise';
import { ExerciseMetric } from '../model/Units';

/*
 * Time bookkeeping for a workout: the stopwatch behind the elapsed clock and exercise durations, and the rest taken between sets.
 */

const MILLIS_PER_SECOND : number = 1000;

/*
 * Stopwatch
 * A clock that runs only while something is in progress. Time already banked is kept apart from the moment the current run began, so closing the workout stops the clock and resuming continues it. A stopwatch that was still running when the app died simply carries on from its start, because nobody stopped it.
 */
export class Stopwatch
{
    static readonly ZERO : Stopwatch = new Stopwatch(0, null);

    constructor(readonly elapsedMillis : number, readonly runningSince : number | null)
    {
    }

    static startingAt(now : number) : Stopwatch
    {
        return new Stopwatch(0, now);
    }

    get running() : boolean
    {
        return this.runningSince != null;
    }

    // A phone clock that was set back must not take time away.
    totalMillis(now : number) : number
    {
        return this.elapsedMillis + (this.runningSince == null ? 0 : Math.max(now - this.runningSince, 0));
    }

    // Whole seconds, rounded down, so a stored duration matches what the on-screen clock last showed.
    totalSeconds(now : number) : number
    {
        return Math.floor(this.totalMillis(now) / MILLIS_PER_SECOND);
    }

    start(now : number) : Stopwatch
    {
        return this.running ? this : new Stopwatch(this.elapsedMillis, now);
    }

    stop(now : number) : Stopwatch
    {
        return this.running ? new Stopwatch(this.totalMillis(now), null) : this;
    }
}

// The time a set gets when it is marked done. A set being marked done again keeps its first time once the workout has moved on past it (a later set was done, or its exercise was already completed): that is a correction of what was logged, not a new performance. Without that it is stamped now, which is what puts right a set that was ticked off too early.
export function stampFor(previous : number | null, others : readonly (number | null)[], exerciseFinishedAt : number | null, now : number) : number
{
    if (previous == null)
    {
        return now;
    }
    const movedOn = exerciseFinishedAt != null || others.some((time) => time != null && time > previous);
    return movedOn ? previous : now;
}

// Seconds rested before each set, lined up with the sets given; null where it cannot be known (the first set performed, skipped sets, and sets logged without a time). Rest runs from the previous set being marked done to this one being marked done. A timed set's own length is taken out, since its clock says how long the work took. For reps and distance the app only sees the two taps, so the figure includes doing the set.
export function restsBefore(metric : ExerciseMetric, sets : readonly ExerciseSet[]) : (number | null)[]
{
    const rests : (number | null)[] = sets.map(() => null);
    // Ordered by when they were done, not by their position: sets can be ticked off out of order.
    const stamped = sets
        .map((set, index) => ({ set, index }))
        .filter((item) => !item.set.skipped && item.set.completedAt != null)
        .sort((a, b) => (a.set.completedAt as number) - (b.set.completedAt as number) || a.index - b.index);
    for (let position = 1; position < stamped.length; position++)
    {
        const current = stamped[position];
        const gapSeconds = ((current.set.completedAt as number) - (stamped[position - 1].set.completedAt as number)) / MILLIS_PER_SECOND;
        const workSeconds = metric === ExerciseMetric.TIME ? current.set.value : 0;
        rests[current.index] = Math.max(Math.round(gapSeconds - workSeconds), 0);
    }
    return rests;
}

// Mean rest between sets in whole seconds, or null when fewer than two sets carry a time.
export function averageRest(metric : ExerciseMetric, sets : readonly ExerciseSet[]) : number | null
{
    const known = restsBefore(metric, sets).filter((rest) : rest is number => rest != null);
    return known.length === 0 ? null : Math.round(known.reduce((sum, rest) => sum + rest, 0) / known.length);
}

// When the exercise counts as completed. Completing it again after it was reopened keeps the first time unless a set was done since, so fixing a typo an hour later does not move the exercise in the day's history.
export function completionTime(firstFinishedAt : number | null, setTimes : readonly (number | null)[], now : number) : number
{
    if (firstFinishedAt == null)
    {
        return now;
    }
    return setTimes.some((time) => time != null && time > firstFinishedAt) ? now : firstFinishedAt;
}
