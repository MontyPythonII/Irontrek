import { combineObservables, distinctObservable, mapObservable, Observable, switchMapObservable } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import * as DayStatus from '../../domain/logic/DayStatus';
import * as TimeInsights from '../../domain/logic/TimeInsights';
import { UsualDuration } from '../../domain/logic/TimeInsights';
import * as WeekSummaries from '../../domain/logic/WeekSummary';
import { EMPTY_WEEK, WeekSummary } from '../../domain/logic/WeekSummary';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus } from '../../domain/model/Units';
import { Disposable } from '../common/AppContext';

/*
 * TodayRoutine
 * One of today's scheduled routines together with its recorded outcome, how long the workout ran when that was timed, how long the routine usually takes, and whether a paused session is waiting to be resumed.
 */
export interface TodayRoutine
{
    routine : Routine;
    status : CompletionStatus | null;
    durationSeconds : number | null;
    usual : UsualDuration | null;
    inProgress : boolean;
}

/*
 * UpcomingDay
 * A future day in the current week with the routines planned for it.
 */
export interface UpcomingDay
{
    date : LocalDate;
    routines : Routine[];
}

/*
 * HomeUiState
 * Everything the dashboard renders, derived reactively from the active schedule, the logged workouts, and settings. usualByRoutine holds how long each routine usually takes, by routine id, for the ones that have been timed.
 */
export interface HomeUiState
{
    loading : boolean;
    schedule : Schedule | null;
    today : LocalDate;
    todayRoutines : TodayRoutine[];
    extraCompletions : WorkoutCompletion[];
    upcoming : UpcomingDay[];
    allRoutines : Routine[];
    week : WeekSummary;
    usualByRoutine : ReadonlyMap<number, UsualDuration>;
    dateOverridden : boolean;
    showDescriptions : boolean;
}

export function initialHomeState() : HomeUiState
{
    return {
        loading: true,
        schedule: null,
        today: LocalDate.now(),
        todayRoutines: [],
        extraCompletions: [],
        upcoming: [],
        allRoutines: [],
        week: EMPTY_WEEK,
        usualByRoutine: new Map(),
        dateOverridden: false,
        showDescriptions: true
    };
}

// How long each routine usually takes, for the routines that have a finished, timed workout.
export function usualDurations(routines : readonly Routine[], completions : readonly WorkoutCompletion[]) : Map<number, UsualDuration>
{
    const result = new Map<number, UsualDuration>();
    for (const routine of routines)
    {
        const usual = TimeInsights.usualDuration(routine, completions);
        if (usual != null)
        {
            result.set(routine.id, usual);
        }
    }
    return result;
}

interface HomeInputs
{
    today : LocalDate;
    dateOverridden : boolean;
    showDescriptions : boolean;
}

/*
 * HomeViewModel
 * Combines the active schedule, completions, sessions, and settings into the dashboard state. Everything is observed so the screen updates the moment a workout is submitted or the active schedule changes.
 */
export class HomeViewModel implements Disposable
{
    readonly uiState : Observable<HomeUiState>;

    constructor(private readonly repository : WorkoutRepository, settings : SettingsRepository)
    {
        const inputs = distinctObservable(
            mapObservable(settings.settings, (value) : HomeInputs => ({ today: value.effectiveDate, dateOverridden: value.dateOverride != null, showDescriptions: value.showDescriptions })),
            (a, b) => a.today.equals(b.today) && a.dateOverridden === b.dateOverridden && a.showDescriptions === b.showDescriptions
        );
        this.uiState = switchMapObservable(inputs, (input) => this.observeDay(input));
    }

    dispose() : void
    {
    }

    private observeDay(input : HomeInputs) : Observable<HomeUiState>
    {
        const { today } = input;
        return combineObservables(
            [
                this.repository.observeActiveSchedule(),
                this.repository.observeCompletions(),
                this.repository.observeSessionRoutineIds(today),
                this.repository.observeRoutines()
            ] as const,
            (schedule, allCompletions, sessionRoutineIds, routines) : HomeUiState =>
            {
                const completions = allCompletions.filter((completion) => completion.date.equals(today));
                const scheduledToday = schedule?.routinesFor(today) ?? [];
                // Today's routines come from the schedule and the quick-start list from the library, so the usual times cover both.
                const usualByRoutine = usualDurations([...routines, ...scheduledToday], allCompletions);
                const todayRoutines = scheduledToday.map((routine) : TodayRoutine =>
                {
                    const completion = DayStatus.completionFor(routine, completions);
                    return {
                        routine,
                        status: completion?.status ?? null,
                        durationSeconds: completion?.durationSeconds ?? null,
                        usual: usualByRoutine.get(routine.id) ?? null,
                        inProgress: sessionRoutineIds.has(routine.id)
                    };
                });
                return {
                    loading: false,
                    schedule,
                    today,
                    todayRoutines,
                    extraCompletions: unplannedCompletions(completions, scheduledToday),
                    upcoming: buildUpcoming(schedule, today),
                    allRoutines: routines,
                    week: WeekSummaries.summarise(schedule, allCompletions, today),
                    usualByRoutine,
                    dateOverridden: input.dateOverridden,
                    showDescriptions: input.showDescriptions
                };
            }
        );
    }
}

// Workouts logged today that were not on the plan (started from the quick-start list) still deserve a place on the dashboard.
export function unplannedCompletions(completions : readonly WorkoutCompletion[], scheduledToday : readonly Routine[]) : WorkoutCompletion[]
{
    return completions.filter((completion) => !scheduledToday.some((routine) =>
        (completion.routineId != null && completion.routineId === routine.id) ||
        (completion.routineId == null && completion.routineName.toLowerCase() === routine.name.toLowerCase())));
}

// The next six days, keeping tomorrow even when it is a rest day so the strip always has an anchor.
export function buildUpcoming(schedule : Schedule | null, today : LocalDate) : UpcomingDay[]
{
    if (schedule == null)
    {
        return [];
    }
    const days : UpcomingDay[] = [];
    for (let offset = 1; offset <= 6; offset++)
    {
        const date = today.plusDays(offset);
        const routines = schedule.routinesFor(date).filter((routine) => !routine.isEmpty);
        if (routines.length > 0 || offset === 1)
        {
            days.push({ date, routines });
        }
    }
    return days;
}
