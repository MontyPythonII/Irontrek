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

// What a clock had reached by a moment earlier than now, for a workout or exercise that is being closed late. The clock may have gone on running past that moment, so the reading is capped at the time between the start and the moment.
export function readingAt(clock : Stopwatch, startedAt : number, moment : number) : number
{
    return Math.max(Math.min(clock.totalSeconds(moment), Math.floor((moment - startedAt) / MILLIS_PER_SECOND)), 0);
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

// Seconds rested before each set, lined up with the sets given; null where it cannot be known (the first set performed, skipped sets, and sets logged without a time). Rest runs from the previous set being marked done to this one being marked done. A timed set's own length is taken out, since its clock says how long the work took. For reps and distance the app only sees the two taps, so the figure includes doing the set. neighbourTimes are the times sets of other exercises were marked done in the same workout: in a superset the set before this one belongs to another exercise, and the rest runs from that one, not from this exercise's own previous set.
export function restsBefore(metric : ExerciseMetric, sets : readonly ExerciseSet[], neighbourTimes : readonly number[] = []) : (number | null)[]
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
        const doneAt = current.set.completedAt as number;
        const previous = stamped[position - 1].set.completedAt as number;
        const restFrom = Math.max(previous, ...neighbourTimes.filter((time) => time > previous && time < doneAt));
        const workSeconds = metric === ExerciseMetric.TIME ? current.set.value : 0;
        rests[current.index] = Math.max(Math.round((doneAt - restFrom) / MILLIS_PER_SECOND - workSeconds), 0);
    }
    return rests;
}

// Mean rest between sets in whole seconds, or null when fewer than two sets carry a time.
export function averageRest(metric : ExerciseMetric, sets : readonly ExerciseSet[], neighbourTimes : readonly number[] = []) : number | null
{
    const known = restsBefore(metric, sets, neighbourTimes).filter((rest) : rest is number => rest != null);
    return known.length === 0 ? null : Math.round(known.reduce((sum, rest) => sum + rest, 0) / known.length);
}

/*
 * MovedEnd
 * A finished workout's end after it was corrected, with the length that goes with it.
 */
export interface MovedEnd
{
    readonly completedAt : number;
    readonly durationSeconds : number;
}

// Where a finished workout's end lands when it is set to a time of day, and how long the workout then ran. The time is taken on the day the workout started. One earlier than the start can only mean the next day, which is accepted only up to the end already recorded, so a slip of the finger cannot turn an evening workout into one that ran all night. Moving the end earlier keeps the length and trims it to fit between start and end: time away from the workout was never on the clock, so what is cut off is taken from that first. Moving it later adds the difference. Null when the workout was not timed, or the time is before its start or still in the future.
export function movedEnd(startedAt : number | null, durationSeconds : number | null, completedAt : number, hour : number, minute : number, now : number) : MovedEnd | null
{
    if (startedAt == null || durationSeconds == null)
    {
        return null;
    }
    const end = new Date(startedAt);
    end.setHours(hour, minute, 0, 0);
    if (end.getTime() < startedAt)
    {
        end.setDate(end.getDate() + 1);
        if (end.getTime() > completedAt)
        {
            return null;
        }
    }
    const chosen = end.getTime();
    if (chosen > now)
    {
        return null;
    }
    const span = Math.floor((chosen - startedAt) / MILLIS_PER_SECOND);
    const length = chosen < completedAt ? durationSeconds : durationSeconds + Math.round((chosen - completedAt) / MILLIS_PER_SECOND);
    return { completedAt: chosen, durationSeconds: Math.max(Math.min(length, span), 0) };
}

/*
 * LoggedSpan
 * When a workout began and ended and how long that was, read off what was logged in it.
 */
export interface LoggedSpan
{
    readonly startedAt : number;
    readonly completedAt : number;
    readonly durationSeconds : number;
}

// The span of a workout that was never marked finished, from its logged exercises: from the first exercise being started (or the first set, where the start was not kept) to the last set being marked done. The workout's own clock is gone by the time this is needed, so the length is the whole span, pauses included. Null when nothing in it carries a time.
export function loggedSpan(entries : readonly { readonly startedAt : number | null; readonly sets : readonly ExerciseSet[] }[]) : LoggedSpan | null
{
    const setTimes = entries.flatMap((entry) => entry.sets.filter((set) => !set.skipped && set.completedAt != null).map((set) => set.completedAt as number));
    if (setTimes.length === 0)
    {
        return null;
    }
    const starts = entries.map((entry) => entry.startedAt).filter((time) : time is number => time != null);
    const completedAt = Math.max(...setTimes);
    const startedAt = Math.min(...starts, ...setTimes);
    return { startedAt, completedAt, durationSeconds: Math.max(Math.round((completedAt - startedAt) / MILLIS_PER_SECOND), 0) };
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
