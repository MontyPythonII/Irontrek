import { LocalDate } from '../model/LocalDate';
import { Routine } from '../model/Routine';
import { DayIndex, DAYS_PER_WEEK, Schedule } from '../model/Schedule';
import { WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus } from '../model/Units';
import * as DayStatus from './DayStatus';
import { DayState } from './DayStatus';

/*
 * WeekSummary
 * What Home says about the week in progress and the run of training behind it. The week runs Sunday to Saturday, like the schedule's own days.
 */
export interface WeekSummary
{
    // Workouts planned for this week that were done, in full or in part, on their own day or on another day of the week.
    readonly done : number;
    // Workouts the active schedule plans for this week; 0 without one.
    readonly planned : number;
    // Workouts done this week beyond the plan: a routine it does not ask for, or one it does ask for done again.
    readonly extra : number;
    // Time on the workout clock this week. Workouts logged without a clock add nothing.
    readonly trainingSeconds : number;
    // Workout days in a row without a planned workout being missed. Null when there is no active schedule, because then nothing can be missed.
    readonly streak : number | null;
}

export const EMPTY_WEEK : WeekSummary = { done: 0, planned: 0, extra: 0, trainingSeconds: 0, streak: null };

// Logged workouts under the text form of their date.
type CompletionsByDate = ReadonlyMap<string, readonly WorkoutCompletion[]>;

/*
 * PlannedWorkout
 * One routine the schedule asks for on one date.
 */
interface PlannedWorkout
{
    readonly date : LocalDate;
    readonly routine : Routine;
}

/*
 * WeekPlan
 * One week's planned workouts set against what was trained in it. A workout counts on whichever day of the week it was done, because doing leg day on Tuesday instead of Thursday is still doing leg day.
 */
interface WeekPlan
{
    readonly planned : number;
    readonly done : number;
    readonly extra : number;
    // The dates, as text, that have a planned workout which was trained on some day of the week.
    readonly keptDates : ReadonlySet<string>;
}

// The Sunday that starts the week a date falls in.
export function weekStart(date : LocalDate) : LocalDate
{
    return date.minusDays(DayIndex.of(date));
}

// A workout counts as done when it was finished or cut short; a skipped one was not trained.
export function wasTrained(completion : WorkoutCompletion) : boolean
{
    return completion.status === CompletionStatus.COMPLETED || completion.status === CompletionStatus.PARTIAL;
}

export function completionsByDate(completions : readonly WorkoutCompletion[]) : Map<string, WorkoutCompletion[]>
{
    const grouped = new Map<string, WorkoutCompletion[]>();
    for (const completion of completions)
    {
        const key = completion.date.toString();
        const list = grouped.get(key);
        if (list == null)
        {
            grouped.set(key, [completion]);
        }
        else
        {
            list.push(completion);
        }
    }
    return grouped;
}

// The workouts a schedule asks for on a date. Nothing is planned outside its date range, and a routine without exercises cannot be trained, so neither can be missed.
export function plannedOn(schedule : Schedule | null, date : LocalDate) : Routine[]
{
    return schedule == null || !schedule.covers(date) ? [] : schedule.routinesFor(date).filter((routine) => !routine.isEmpty);
}

// Everything logged in the week that starts on a Sunday, in date order.
function loggedInWeek(byDate : CompletionsByDate, start : LocalDate) : WorkoutCompletion[]
{
    return datesOfWeek(start).flatMap((date) => byDate.get(date.toString()) ?? []);
}

function datesOfWeek(start : LocalDate) : LocalDate[]
{
    return Array.from({ length: DAYS_PER_WEEK }, (_, offset) => start.plusDays(offset));
}

// Pairs a week's planned workouts with the ones trained in it, each trained workout answering for one planned one. Workouts done on their own day are paired first and the rest in date order, so a workout moved to another day of the week still counts and a second go at the same routine does not.
function pairWithTrained(planned : readonly PlannedWorkout[], trained : readonly WorkoutCompletion[]) : Set<PlannedWorkout>
{
    const unclaimed = [...trained];
    const paired = new Set<PlannedWorkout>();
    const claim = (workout : PlannedWorkout, candidates : readonly WorkoutCompletion[]) : void =>
    {
        const completion = paired.has(workout) ? null : DayStatus.completionFor(workout.routine, candidates);
        if (completion != null)
        {
            unclaimed.splice(unclaimed.indexOf(completion), 1);
            paired.add(workout);
        }
    };
    planned.forEach((workout) => claim(workout, unclaimed.filter((completion) => completion.date.equals(workout.date))));
    planned.forEach((workout) => claim(workout, unclaimed));
    return paired;
}

// What the schedule asks for in the week that starts on a Sunday, against what was trained in it.
function weekPlan(schedule : Schedule | null, byDate : CompletionsByDate, start : LocalDate) : WeekPlan
{
    const planned = datesOfWeek(start).flatMap((date) => plannedOn(schedule, date).map((routine) : PlannedWorkout => ({ date, routine })));
    const trained = loggedInWeek(byDate, start).filter(wasTrained);
    const paired = pairWithTrained(planned, trained);
    return { planned: planned.length, done: paired.size, extra: trained.length - paired.size, keptDates: new Set([...paired].map((workout) => workout.date.toString())) };
}

// Looks up the plan of the week a date falls in, working each week out once however many of its days are asked about.
function weekPlanLookup(schedule : Schedule, byDate : CompletionsByDate) : (date : LocalDate) => WeekPlan
{
    const plans = new Map<string, WeekPlan>();
    return (date) =>
    {
        const start = weekStart(date);
        const plan = plans.get(start.toString()) ?? weekPlan(schedule, byDate, start);
        plans.set(start.toString(), plan);
        return plan;
    };
}

// Whether a day on which nothing was trained let its plan down: a past day that had one, or today once every workout planned for it was skipped.
function leftUndone(planned : readonly Routine[], logged : readonly WorkoutCompletion[], date : LocalDate, today : LocalDate) : boolean
{
    return planned.length > 0 && DayStatus.resolve(date, planned, logged, today, true) === DayState.SKIPPED;
}

// Workout days in a row, counted back from today. A day counts when any workout was done on it, in full or in part, planned or not: training something else that day is still training. Rest days and a today whose workout is still open leave the run as it is. It ends at the first day that had a plan and went untrained, unless a workout planned for that day was done on another day of the same week, because a workout that was moved was not missed.
export function streak(schedule : Schedule, byDate : CompletionsByDate, today : LocalDate) : number
{
    // Nothing before the first logged workout can add to the run, so the walk stops there instead of going back to the schedule's start.
    const earliest = [...byDate.keys()].sort()[0];
    const first = earliest == null ? null : LocalDate.tryParse(earliest);
    if (first == null)
    {
        return 0;
    }
    const planOfWeek = weekPlanLookup(schedule, byDate);
    let days = 0;
    for (let date = today; !date.isBefore(first) && !date.isBefore(schedule.startDate); date = date.minusDays(1))
    {
        const logged = byDate.get(date.toString()) ?? [];
        if (logged.some(wasTrained))
        {
            days += 1;
        }
        else if (leftUndone(plannedOn(schedule, date), logged, date, today) && !planOfWeek(date).keptDates.has(date.toString()))
        {
            break;
        }
    }
    return days;
}

export function summarise(schedule : Schedule | null, completions : readonly WorkoutCompletion[], today : LocalDate) : WeekSummary
{
    const start = weekStart(today);
    const byDate = completionsByDate(completions);
    const plan = weekPlan(schedule, byDate, start);
    const trainingSeconds = loggedInWeek(byDate, start).reduce((sum, completion) => sum + (completion.durationSeconds ?? 0), 0);
    return { done: plan.done, planned: plan.planned, extra: plan.extra, trainingSeconds, streak: schedule == null ? null : streak(schedule, byDate, today) };
}

// "3 of 4" against a plan, or just the number trained when nothing is planned this week.
export function workoutsLabel(summary : WeekSummary) : string
{
    return summary.planned > 0 ? `${summary.done} of ${summary.planned}` : String(summary.done + summary.extra);
}

// Whether there is anything worth showing: a plan to measure against, or training that happened.
export function hasContent(summary : WeekSummary) : boolean
{
    return summary.streak != null || summary.done + summary.extra > 0 || summary.trainingSeconds > 0;
}
