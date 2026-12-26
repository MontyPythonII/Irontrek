import { LocalDate } from '../model/LocalDate';
import { Routine } from '../model/Routine';
import { WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus } from '../model/Units';

/*
 * DayState
 * What the calendar shows for one date after combining the plan with what was logged.
 */
export class DayState
{
    static readonly COMPLETED : DayState = new DayState('COMPLETED', 'Completed');
    static readonly PARTIAL : DayState = new DayState('PARTIAL', 'Partial');
    static readonly SKIPPED : DayState = new DayState('SKIPPED', 'Skipped');
    static readonly NOT_DONE : DayState = new DayState('NOT_DONE', 'Not done');
    static readonly UPCOMING : DayState = new DayState('UPCOMING', 'Upcoming');
    static readonly REST : DayState = new DayState('REST', 'Rest day');

    private constructor(readonly key : string, readonly label : string)
    {
    }

    toString() : string
    {
        return this.key;
    }
}

/*
 * Resolves a date's state from its scheduled routines and recorded completions. Partial and skipped submissions are honoured, routines are matched by id before name, and a missed past day only counts as skipped inside the schedule's date range.
 */

// The recorded outcome of a routine among one day's completions: by id while the routine exists, otherwise by the name it was logged under.
export function completionFor(routine : Routine, completions : readonly WorkoutCompletion[]) : WorkoutCompletion | null
{
    const byId = completions.find((completion) => completion.routineId != null && completion.routineId === routine.id);
    if (byId != null)
    {
        return byId;
    }
    const target = routine.name.toLowerCase();
    return completions.find((completion) => completion.routineId == null && completion.routineName.toLowerCase() === target) ?? null;
}

export function statusFor(routine : Routine, completions : readonly WorkoutCompletion[]) : CompletionStatus | null
{
    return completionFor(routine, completions)?.status ?? null;
}

export function resolve(date : LocalDate, scheduled : readonly Routine[], completions : readonly WorkoutCompletion[], today : LocalDate, inScheduleRange : boolean) : DayState
{
    if (scheduled.length === 0)
    {
        return completions.length === 0 ? DayState.REST : aggregate(completions.map((completion) => completion.status));
    }
    const statuses = scheduled.map((routine) => statusFor(routine, completions));
    const recorded = statuses.filter((status) : status is CompletionStatus => status != null);
    if (recorded.length === 0)
    {
        if (date.isAfter(today))
        {
            return DayState.UPCOMING;
        }
        return date.isBefore(today) && inScheduleRange ? DayState.SKIPPED : DayState.NOT_DONE;
    }
    const allRecorded = recorded.length === statuses.length;
    if (allRecorded && recorded.every((status) => status === CompletionStatus.COMPLETED))
    {
        return DayState.COMPLETED;
    }
    if (recorded.some((status) => status === CompletionStatus.COMPLETED || status === CompletionStatus.PARTIAL))
    {
        return DayState.PARTIAL;
    }
    // Everything recorded so far was skipped; unrecorded routines on a past day count as skipped too.
    return allRecorded || date.isBefore(today) ? DayState.SKIPPED : DayState.NOT_DONE;
}

function aggregate(statuses : readonly CompletionStatus[]) : DayState
{
    if (statuses.every((status) => status === CompletionStatus.COMPLETED))
    {
        return DayState.COMPLETED;
    }
    if (statuses.some((status) => status === CompletionStatus.COMPLETED || status === CompletionStatus.PARTIAL))
    {
        return DayState.PARTIAL;
    }
    return DayState.SKIPPED;
}
