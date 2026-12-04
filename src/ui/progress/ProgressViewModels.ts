import { combineObservables, Observable } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import * as DayStatus from '../../domain/logic/DayStatus';
import * as ProgressStats from '../../domain/logic/ProgressStats';
import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, SparklinePoint, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus } from '../../domain/model/Units';
import { Disposable } from '../common/AppContext';

/*
 * WorkoutLogUiState
 * Everything the calendar needs: the active schedule for the weekly pattern and every completion grouped by ISO date.
 */
export interface WorkoutLogUiState
{
    loading : boolean;
    schedule : Schedule | null;
    today : LocalDate;
    completionsByDate : ReadonlyMap<string, WorkoutCompletion[]>;
}

export function initialWorkoutLogState() : WorkoutLogUiState
{
    return { loading: true, schedule: null, today: LocalDate.now(), completionsByDate: new Map() };
}

export function groupByDate(completions : readonly WorkoutCompletion[]) : Map<string, WorkoutCompletion[]>
{
    const grouped = new Map<string, WorkoutCompletion[]>();
    for (const completion of completions)
    {
        const key = completion.date.toString();
        grouped.set(key, [...(grouped.get(key) ?? []), completion]);
    }
    return grouped;
}

/*
 * WorkoutLogViewModel
 * Feeds the month and week calendars.
 */
export class WorkoutLogViewModel implements Disposable
{
    readonly uiState : Observable<WorkoutLogUiState>;

    constructor(repository : WorkoutRepository, settings : SettingsRepository)
    {
        this.uiState = combineObservables(
            [repository.observeActiveSchedule(), repository.observeCompletions(), settings.settings] as const,
            (schedule, completions, userSettings) : WorkoutLogUiState => ({
                loading: false,
                schedule,
                today: userSettings.effectiveDate,
                completionsByDate: groupByDate(completions)
            })
        );
    }

    dispose() : void
    {
    }
}

/*
 * ProgressCard
 * One exercise tile on the progress grid.
 */
export interface ProgressCard
{
    exercise : Exercise;
    sessionCount : number;
    lastCompletedAt : number | null;
    lastDate : LocalDate | null;
    sparkline : number[];
    peakWeight : number | null;
    percentChange : number | null;
}

/*
 * ProgressGridUiState
 * Exercise tiles ordered by most recent activity, exercises without history last.
 */
export interface ProgressGridUiState
{
    loading : boolean;
    today : LocalDate;
    cards : ProgressCard[];
}

export function initialProgressGridState() : ProgressGridUiState
{
    return { loading: true, today: LocalDate.now(), cards: [] };
}

export function buildProgressCards(exercises : readonly Exercise[], summaries : ReadonlyMap<number, ProgressSummary>, sparklines : ReadonlyMap<number, SparklinePoint[]>) : ProgressCard[]
{
    const cards = exercises.map((exercise) : ProgressCard =>
    {
        const summary = summaries.get(exercise.id);
        const points = (sparklines.get(exercise.id) ?? []).map((point) => point.maxWeight);
        const peak = points.length > 0 ? Math.max(...points) : null;
        const lastCompletedAt = summary?.lastCompletedAt ?? null;
        return {
            exercise,
            sessionCount: summary?.sessionCount ?? 0,
            lastCompletedAt,
            lastDate: lastCompletedAt != null ? LocalDate.fromEpochMillis(lastCompletedAt) : null,
            sparkline: points,
            peakWeight: peak != null && peak > 0 ? peak : null,
            percentChange: points.length >= 2 ? ProgressStats.percentChange(points[0] ?? 0, points[points.length - 1] ?? 0) : null
        };
    });
    return cards.sort((a, b) =>
    {
        const byRecent = (b.lastCompletedAt ?? Number.MIN_SAFE_INTEGER) - (a.lastCompletedAt ?? Number.MIN_SAFE_INTEGER);
        if (byRecent !== 0)
        {
            return byRecent;
        }
        const nameA = a.exercise.name.toLowerCase();
        const nameB = b.exercise.name.toLowerCase();
        return nameA < nameB ? -1 : (nameA > nameB ? 1 : 0);
    });
}

/*
 * ProgressGridViewModel
 * Builds the exercise grid from summaries and sparkline data.
 */
export class ProgressGridViewModel implements Disposable
{
    readonly uiState : Observable<ProgressGridUiState>;

    constructor(repository : WorkoutRepository, settings : SettingsRepository)
    {
        // Completions are observed only so the grid refreshes the moment a workout is submitted.
        this.uiState = combineObservables(
            [repository.observeExercises(), repository.observeProgressSummaries(), repository.observeSparklines(), repository.observeCompletions(), settings.settings] as const,
            (exercises, summaries, sparklines, _completions, userSettings) : ProgressGridUiState => ({
                loading: false,
                today: userSettings.effectiveDate,
                cards: buildProgressCards(exercises, summaries, sparklines)
            })
        );
    }

    dispose() : void
    {
    }
}

/*
 * ExerciseProgressUiState
 * An exercise with its full session history normalised into its current units.
 */
export interface ExerciseProgressUiState
{
    loading : boolean;
    exercise : Exercise | null;
    entries : ProgressEntry[];
}

export function initialExerciseProgressState() : ExerciseProgressUiState
{
    return { loading: true, exercise: null, entries: [] };
}

/*
 * ExerciseProgressViewModel
 * Streams one exercise's history for the detail charts.
 */
export class ExerciseProgressViewModel implements Disposable
{
    readonly uiState : Observable<ExerciseProgressUiState>;

    constructor(repository : WorkoutRepository, exerciseId : number)
    {
        this.uiState = combineObservables(
            [repository.observeExercise(exerciseId), repository.observeProgressForExercise(exerciseId)] as const,
            (exercise, entries) : ExerciseProgressUiState => exercise == null
                ? { loading: false, exercise: null, entries: [] }
                : { loading: false, exercise, entries: ProgressStats.normalise(entries, exercise.weightUnit, exercise.distanceUnit) }
        );
    }

    dispose() : void
    {
    }
}

/*
 * LoggedExercise
 * A progress entry joined with the exercise's name for display.
 */
export interface LoggedExercise
{
    entry : ProgressEntry;
    exerciseName : string;
}

/*
 * RoutineSection
 * One scheduled routine on the detail day with what was logged under it and which slots were not done.
 */
export interface RoutineSection
{
    routine : Routine;
    status : CompletionStatus | null;
    logged : LoggedExercise[];
    notDone : Exercise[];
    adHoc : boolean;
}

/*
 * DayDetailUiState
 * The day broken down per scheduled routine, plus any logged exercises that belong to no scheduled routine.
 */
export interface DayDetailUiState
{
    loading : boolean;
    date : LocalDate;
    today : LocalDate;
    scheduleId : number | null;
    inScheduleRange : boolean;
    sections : RoutineSection[];
    orphans : LoggedExercise[];
}

export function initialDayDetailState(date : LocalDate) : DayDetailUiState
{
    return { loading: true, date, today: LocalDate.now(), scheduleId: null, inScheduleRange: false, sections: [], orphans: [] };
}

export interface DayDetailInputs
{
    date : LocalDate;
    today : LocalDate;
    schedule : Schedule | null;
    completions : readonly WorkoutCompletion[];
    entries : readonly ProgressEntry[];
    exercises : readonly Exercise[];
    routines : readonly Routine[];
}

// Attributes each logged exercise to the routine it was performed under, falling back to membership for entries without a routine id. Each entry is claimed by at most one section.
export function buildDayDetail(inputs : DayDetailInputs) : DayDetailUiState
{
    const { date, schedule, completions, routines } = inputs;
    const nameById = new Map(inputs.exercises.map((exercise) => [exercise.id, exercise.name]));
    const logged = inputs.entries.map((entry) : LoggedExercise => ({ entry, exerciseName: nameById.get(entry.exerciseId) ?? 'Deleted exercise' }));
    const scheduled = schedule?.routinesFor(date) ?? [];
    const claimed = new Set<number>();
    const claim = (id : number) : boolean =>
    {
        if (claimed.has(id))
        {
            return false;
        }
        claimed.add(id);
        return true;
    };
    const sections : RoutineSection[] = [];

    const addSection = (routine : Routine, adHoc : boolean) : void =>
    {
        const optionIds = new Set(routine.allExercises.map((exercise) => exercise.id));
        const mine = logged.filter((item) =>
        {
            const entry = item.entry;
            const belongs = entry.routineId != null ? entry.routineId === routine.id : optionIds.has(entry.exerciseId);
            return belongs && claim(entry.id);
        });
        const status = DayStatus.statusFor(routine, completions);
        const loggedIds = new Set(mine.map((item) => item.entry.exerciseId));
        // Unscheduled routines only list missing exercises once they have been submitted.
        const notDone = adHoc && status == null
            ? []
            : routine.slots.filter((slot) => !slot.options.some((option) => loggedIds.has(option.id))).map((slot) => slot.primary);
        sections.push({ routine, status, logged: mine, notDone, adHoc });
    };

    scheduled.forEach((routine) => addSection(routine, false));

    // Routines trained that day outside the plan, found through their completions or logged exercises.
    const scheduledIds = new Set(scheduled.map((routine) => routine.id));
    const adHocIds = new Set<number>();
    completions.forEach((completion) =>
    {
        if (completion.routineId != null && !scheduledIds.has(completion.routineId))
        {
            adHocIds.add(completion.routineId);
        }
    });
    logged.forEach((item) =>
    {
        const routineId = item.entry.routineId;
        if (routineId != null && !scheduledIds.has(routineId))
        {
            adHocIds.add(routineId);
        }
    });
    adHocIds.forEach((routineId) =>
    {
        const routine = routines.find((candidate) => candidate.id === routineId);
        if (routine != null)
        {
            addSection(routine, true);
            return;
        }
        const completion = completions.find((candidate) => candidate.routineId === routineId);
        const mine = logged.filter((item) => item.entry.routineId === routineId && claim(item.entry.id));
        sections.push({ routine: new Routine({ id: routineId, name: completion?.routineName ?? 'Deleted routine' }), status: completion?.status ?? null, logged: mine, notDone: [], adHoc: true });
    });

    return {
        loading: false,
        date,
        today: inputs.today,
        scheduleId: schedule?.id ?? null,
        inScheduleRange: schedule?.covers(date) ?? false,
        sections,
        orphans: logged.filter((item) => !claimed.has(item.entry.id))
    };
}

/*
 * DayDetailViewModel
 * Streams one day's plan, completions and logged exercises into routine sections.
 */
export class DayDetailViewModel implements Disposable
{
    readonly uiState : Observable<DayDetailUiState>;

    constructor(private readonly repository : WorkoutRepository, settings : SettingsRepository, readonly date : LocalDate)
    {
        this.uiState = combineObservables(
            [
                repository.observeActiveSchedule(),
                repository.observeCompletionsForDate(date),
                repository.observeProgressForDate(date),
                repository.observeExercises(),
                repository.observeRoutines(),
                settings.settings
            ] as const,
            (schedule, completions, entries, exercises, routines, userSettings) => buildDayDetail({ date, today: userSettings.effectiveDate, schedule, completions, entries, exercises, routines })
        );
    }

    dispose() : void
    {
    }

    deleteEntry(entryId : number) : Promise<void>
    {
        return this.repository.deleteProgressEntry(entryId);
    }
}
