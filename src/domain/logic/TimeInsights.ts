import { LocalDate } from '../model/LocalDate';
import { MuscleGroup } from '../model/MuscleGroup';
import { Routine } from '../model/Routine';
import { DAYS_PER_WEEK } from '../model/Schedule';
import { MuscleSetCount, WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus } from '../model/Units';
import * as Formatters from './Formatters';
import { weekStart } from './WeekSummary';

/*
 * TimeInsights
 * What the workout clock and the set log say about training over time: how long a routine usually takes, how much time went into each week, how each routine's length has moved, and how many sets each muscle group got.
 */

// How many of a routine's latest workouts decide its usual length. Few enough to follow a routine that was changed, enough to ignore one odd day.
const USUAL_SAMPLE : number = 5;

// From this length up, "about" rounds to five minutes; shorter workouts are given to the minute.
const ROUND_FROM_SECONDS : number = 20 * 60;
const ROUND_TO_SECONDS : number = 5 * 60;

export const INSIGHT_WEEKS : number = 8;

/*
 * UsualDuration
 * How long a routine tends to take, and how many timed workouts that is based on.
 */
export interface UsualDuration
{
    readonly seconds : number;
    readonly samples : number;
}

// Only a finished workout says how long a routine takes; one cut short or skipped says how long a bad day lasted.
function isTimedFinish(completion : WorkoutCompletion) : boolean
{
    return completion.status === CompletionStatus.COMPLETED && completion.durationSeconds != null && completion.durationSeconds > 0;
}

// Completions are tied to a routine by id while it exists, and by the name they were logged under once it does not.
function routineKey(completion : WorkoutCompletion) : string
{
    return completion.routineId != null ? `id:${completion.routineId}` : `name:${completion.routineName.toLowerCase()}`;
}

function belongsTo(completion : WorkoutCompletion, routine : Routine) : boolean
{
    return completion.routineId != null ? completion.routineId === routine.id : completion.routineName.toLowerCase() === routine.name.toLowerCase();
}

// Newest workout first: by the day it belongs to, then by when it ended.
function newestFirst(first : WorkoutCompletion, second : WorkoutCompletion) : number
{
    return second.date.compareTo(first.date) || second.completedAt - first.completedAt;
}

// The middle value, so one unusually long or short day does not move the answer.
export function median(values : readonly number[]) : number | null
{
    if (values.length === 0)
    {
        return null;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.trunc(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function usualOf(durations : readonly number[]) : UsualDuration | null
{
    const sample = durations.slice(0, USUAL_SAMPLE);
    const middle = median(sample);
    return middle == null ? null : { seconds: Math.round(middle), samples: sample.length };
}

// How long a routine usually takes, from its latest finished and timed workouts. Null until one exists.
export function usualDuration(routine : Routine, completions : readonly WorkoutCompletion[]) : UsualDuration | null
{
    const durations = completions
        .filter((completion) => isTimedFinish(completion) && belongsTo(completion, routine))
        .sort(newestFirst)
        .map((completion) => completion.durationSeconds ?? 0);
    return usualOf(durations);
}

// A length of time as an estimate: "about 50 min". Rounded to five minutes once it is long enough that the exact minute would be false precision.
export function aboutDuration(seconds : number) : string
{
    const rounded = seconds >= ROUND_FROM_SECONDS ? Math.round(seconds / ROUND_TO_SECONDS) * ROUND_TO_SECONDS : seconds;
    return `about ${Formatters.longDuration(rounded)}`;
}

// What a routine's card says before the workout starts. One timed workout is not a habit yet, so it is reported as what it was.
export function usualLabel(usual : UsualDuration) : string
{
    return usual.samples > 1 ? `Usually ${aboutDuration(usual.seconds)}` : `Last time ${Formatters.longDuration(usual.seconds)}`;
}

/*
 * WeekTime
 * The time trained and the number of workouts done in one week, which starts on the given Sunday.
 */
export interface WeekTime
{
    readonly weekStart : LocalDate;
    readonly seconds : number;
    readonly workouts : number;
}

// Training time for the most recent weeks, oldest first, ending with the week today falls in. A week without a timed workout is listed with zero so the chart keeps one bar per week.
export function weeklyTraining(completions : readonly WorkoutCompletion[], today : LocalDate, weeks : number = INSIGHT_WEEKS) : WeekTime[]
{
    const current = weekStart(today);
    const totals = new Map<string, { seconds : number; workouts : number }>();
    for (const completion of completions)
    {
        if (completion.durationSeconds == null || completion.durationSeconds <= 0)
        {
            continue;
        }
        const key = weekStart(completion.date).toString();
        const total = totals.get(key) ?? { seconds: 0, workouts: 0 };
        totals.set(key, { seconds: total.seconds + completion.durationSeconds, workouts: total.workouts + 1 });
    }
    return Array.from({ length: weeks }, (_, index) : WeekTime =>
    {
        const start = current.minusWeeks(weeks - 1 - index);
        const total = totals.get(start.toString());
        return { weekStart: start, seconds: total?.seconds ?? 0, workouts: total?.workouts ?? 0 };
    });
}

/*
 * TimedWorkout
 * One finished workout of a routine and how long it ran.
 */
export interface TimedWorkout
{
    readonly date : LocalDate;
    readonly seconds : number;
}

/*
 * RoutineTime
 * A routine's finished, timed workouts in the order they were done, with its usual length. The name is the one its latest workout was logged under.
 */
export interface RoutineTime
{
    readonly key : string;
    readonly name : string;
    readonly workouts : readonly TimedWorkout[];
    readonly usual : UsualDuration;
    readonly lastSeconds : number;
}

// One entry per routine that has a finished, timed workout, the most recently trained first.
export function routineTimes(completions : readonly WorkoutCompletion[]) : RoutineTime[]
{
    const groups = new Map<string, WorkoutCompletion[]>();
    for (const completion of completions.filter(isTimedFinish).sort(newestFirst))
    {
        const key = routineKey(completion);
        const list = groups.get(key);
        if (list == null)
        {
            groups.set(key, [completion]);
        }
        else
        {
            list.push(completion);
        }
    }
    const result : RoutineTime[] = [];
    for (const [key, list] of groups)
    {
        const durations = list.map((completion) => completion.durationSeconds ?? 0);
        const usual = usualOf(durations);
        if (usual != null)
        {
            result.push({
                key,
                name: list[0].routineName,
                workouts: [...list].reverse().map((completion) => ({ date: completion.date, seconds: completion.durationSeconds ?? 0 })),
                usual,
                lastSeconds: durations[0]
            });
        }
    }
    return result;
}

/*
 * MuscleSets
 * Working sets a muscle group got this week and the week before.
 */
export interface MuscleSets
{
    readonly group : MuscleGroup;
    readonly thisWeek : number;
    readonly lastWeek : number;
}

// Sets per muscle group for the week today falls in and the one before it, in the groups' own order. An exercise tagged with several groups counts toward each. Groups with no sets in either week are left out.
export function weeklyMuscleSets(counts : readonly MuscleSetCount[], today : LocalDate) : MuscleSets[]
{
    const current = weekStart(today);
    const previous = current.minusWeeks(1);
    const thisWeek = new Map<MuscleGroup, number>();
    const lastWeek = new Map<MuscleGroup, number>();
    for (const count of counts)
    {
        const start = weekStart(count.date);
        const target = start.equals(current) ? thisWeek : (start.equals(previous) ? lastWeek : null);
        if (target == null)
        {
            continue;
        }
        for (const group of count.groups)
        {
            target.set(group, (target.get(group) ?? 0) + count.sets);
        }
    }
    return MuscleGroup.entries
        .map((group) : MuscleSets => ({ group, thisWeek: thisWeek.get(group) ?? 0, lastWeek: lastWeek.get(group) ?? 0 }))
        .filter((row) => row.thisWeek > 0 || row.lastWeek > 0);
}

// The first and last day of the two weeks weeklyMuscleSets looks at, for the query that feeds it.
export function muscleWindow(today : LocalDate) : { from : LocalDate; to : LocalDate }
{
    const current = weekStart(today);
    return { from: current.minusWeeks(1), to: current.plusDays(DAYS_PER_WEEK - 1) };
}
