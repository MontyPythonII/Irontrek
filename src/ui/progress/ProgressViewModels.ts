import { combineObservables, distinctObservable, mapObservable, Observable, switchMapObservable } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import * as DayStatus from '../../domain/logic/DayStatus';
import { ClockTime } from '../../domain/logic/Durations';
import * as ProgressStats from '../../domain/logic/ProgressStats';
import * as TimeInsights from '../../domain/logic/TimeInsights';
import { MuscleSets, RoutineTime, WeekTime } from '../../domain/logic/TimeInsights';
import * as WorkoutTiming from '../../domain/logic/WorkoutTiming';
import { MovedEnd } from '../../domain/logic/WorkoutTiming';
import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, SparklinePoint, UNTIMED, WorkoutCompletion } from '../../domain/model/Tracking';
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

// Comparator that puts the larger value first and a missing one last.
function newestFirst(a : number | null, b : number | null) : number
{
    const left = a ?? Number.NEGATIVE_INFINITY;
    const right = b ?? Number.NEGATIVE_INFINITY;
    if (left === right)
    {
        return 0;
    }
    return right > left ? 1 : -1;
}

// "Last trained" is the latest day a session belongs to, not when it was saved: a session back-filled for an earlier day must not make the exercise read as trained today. Cards are ordered by that day, then by save time, then by name; exercises without history come last.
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
            lastDate: summary?.lastDate ?? (lastCompletedAt != null ? LocalDate.fromEpochMillis(lastCompletedAt) : null),
            sparkline: points,
            peakWeight: peak != null && peak > 0 ? peak : null,
            percentChange: points.length >= 2 ? ProgressStats.percentChange(points[0] ?? 0, points[points.length - 1] ?? 0) : null
        };
    });
    return cards.sort((a, b) =>
    {
        const byDay = newestFirst(a.lastDate?.toEpochDay() ?? null, b.lastDate?.toEpochDay() ?? null);
        const byRecent = byDay !== 0 ? byDay : newestFirst(a.lastCompletedAt, b.lastCompletedAt);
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
 * RestPoint
 * The average rest between the sets of one session, for the sessions whose sets carry times.
 */
export interface RestPoint
{
    date : LocalDate;
    seconds : number;
}

/*
 * ExerciseProgressUiState
 * An exercise with the session history that can share its charts, normalised into its current units. otherMetricCount is how many sessions were left out because they were logged before the exercise's metric was changed. rests has one point per session that was timed.
 */
export interface ExerciseProgressUiState
{
    loading : boolean;
    exercise : Exercise | null;
    entries : ProgressEntry[];
    otherMetricCount : number;
    rests : RestPoint[];
}

export function initialExerciseProgressState() : ExerciseProgressUiState
{
    return { loading: true, exercise: null, entries: [], otherMetricCount: 0, rests: [] };
}

// Average rest per session. neighbourTimes holds, by day, when sets of other exercises were marked done, so an exercise trained in a superset is rested from its partner's set and not from its own previous one.
export function buildRestPoints(entries : readonly ProgressEntry[], neighbourTimes : ReadonlyMap<string, readonly number[]>) : RestPoint[]
{
    return entries.flatMap((entry) : RestPoint[] =>
    {
        const seconds = WorkoutTiming.averageRest(entry.metric, entry.sets, neighbourTimes.get(entry.date.toString()) ?? []);
        return seconds == null ? [] : [{ date: entry.date, seconds }];
    });
}

// A session keeps the metric it was logged in. Only sessions in the exercise's current metric are charted: 200 reps logged before a switch to time would otherwise be drawn, and reported as a record, as 3:20. A session with no working set (everything skipped, or only the warm-ups done) has nothing to chart either and would otherwise be drawn as a drop to zero.
export function buildExerciseProgress(exercise : Exercise | null, entries : readonly ProgressEntry[], neighbourTimes : ReadonlyMap<string, readonly number[]> = new Map()) : ExerciseProgressUiState
{
    if (exercise == null)
    {
        return { loading: false, exercise: null, entries: [], otherMetricCount: 0, rests: [] };
    }
    const comparable = entries.filter((entry) => entry.metric === exercise.metric);
    const charted = ProgressStats.withWork(comparable);
    return {
        loading: false,
        exercise,
        entries: ProgressStats.normalise(charted, exercise.weightUnit, exercise.distanceUnit),
        otherMetricCount: entries.length - comparable.length,
        rests: buildRestPoints(charted, neighbourTimes)
    };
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
            [repository.observeExercise(exerciseId), repository.observeProgressForExercise(exerciseId), repository.observeNeighbourSetTimes(exerciseId)] as const,
            buildExerciseProgress
        );
    }

    dispose() : void
    {
    }
}

/*
 * InsightsUiState
 * What the Insights tab shows: training time per week, each routine's workout lengths, and the working sets each muscle group got this week and last.
 */
export interface InsightsUiState
{
    loading : boolean;
    today : LocalDate;
    weeks : WeekTime[];
    routines : RoutineTime[];
    muscles : MuscleSets[];
}

export function initialInsightsState() : InsightsUiState
{
    return { loading: true, today: LocalDate.now(), weeks: [], routines: [], muscles: [] };
}

/*
 * InsightsViewModel
 * Feeds the Insights tab from the logged workouts and sets. The weeks are counted from the app's own "today", so they follow the date override and roll over at midnight with the rest of the app.
 */
export class InsightsViewModel implements Disposable
{
    readonly uiState : Observable<InsightsUiState>;

    constructor(repository : WorkoutRepository, settings : SettingsRepository)
    {
        const today = distinctObservable(mapObservable(settings.settings, (value) => value.effectiveDate), (a, b) => a.equals(b));
        this.uiState = switchMapObservable(today, (date) =>
        {
            const window = TimeInsights.muscleWindow(date);
            return combineObservables(
                [repository.observeCompletions(), repository.observeMuscleSetCounts(window.from, window.to)] as const,
                (completions, counts) : InsightsUiState => ({
                    loading: false,
                    today: date,
                    weeks: TimeInsights.weeklyTraining(completions, date),
                    routines: TimeInsights.routineTimes(completions),
                    muscles: TimeInsights.weeklyMuscleSets(counts, date)
                })
            );
        });
    }

    dispose() : void
    {
    }
}

/*
 * LoggedExercise
 * A progress entry joined with what the display needs from elsewhere: the exercise's name, whether its weights are added to bodyweight, and when the day's other sets were marked done (the rest taken in a superset runs from the partner's set).
 */
export interface LoggedExercise
{
    entry : ProgressEntry;
    exerciseName : string;
    bodyweight : boolean;
    neighbourTimes : readonly number[];
}

/*
 * RoutineSection
 * One scheduled routine on the detail day with what was logged under it and which slots were not done. completion is the recorded outcome behind status, kept for the workout's start, finish and running time. routineExists is false for a routine that was deleted and is only known from what was logged under it.
 */
export interface RoutineSection
{
    routine : Routine;
    routineExists : boolean;
    status : CompletionStatus | null;
    completion : WorkoutCompletion | null;
    logged : LoggedExercise[];
    notDone : Exercise[];
    adHoc : boolean;
}

// Whether every slot of the section's routine has something logged under it, which is what makes a workout complete rather than partial.
export function allSlotsLogged(section : RoutineSection) : boolean
{
    const loggedIds = new Set(section.logged.map((item) => item.entry.exerciseId));
    return section.routine.slots.every((slot) => slot.options.some((option) => loggedIds.has(option.id)));
}

// A workout can be marked finished after the fact when it was trained on an earlier day and never got an outcome: its session is gone by then, so "Finish workout" can no longer be pressed. Today's workout is finished from the workout itself.
export function canMarkFinished(section : RoutineSection, date : LocalDate, today : LocalDate) : boolean
{
    return section.status == null && section.routineExists && section.logged.length > 0 && date.isBefore(today);
}

function setTimesOf(entry : ProgressEntry) : number[]
{
    return entry.sets.filter((set) => !set.skipped && set.completedAt != null).map((set) => set.completedAt as number);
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

// A plan saved before duplicates were refused can hold one routine twice on a day. Outcomes are kept per routine and day, so it gets one section: a second would list every exercise as not done and share the first one's list keys.
function distinctRoutines(routines : readonly Routine[]) : Routine[]
{
    const seen = new Set<number>();
    return routines.filter((routine) =>
    {
        if (seen.has(routine.id))
        {
            return false;
        }
        seen.add(routine.id);
        return true;
    });
}

// Attributes each logged exercise to the routine it was performed under, falling back to membership for entries without a routine id. Each entry is claimed by at most one section.
export function buildDayDetail(inputs : DayDetailInputs) : DayDetailUiState
{
    const { date, schedule, completions, routines } = inputs;
    const exerciseById = new Map(inputs.exercises.map((exercise) => [exercise.id, exercise]));
    const logged = inputs.entries.map((entry) : LoggedExercise =>
    {
        const exercise = exerciseById.get(entry.exerciseId);
        return {
            entry,
            exerciseName: exercise?.name ?? 'Deleted exercise',
            bodyweight: exercise?.bodyweight ?? false,
            neighbourTimes: inputs.entries.filter((other) => other !== entry).flatMap(setTimesOf)
        };
    });
    const scheduled = distinctRoutines(schedule?.routinesFor(date) ?? []);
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
        const completion = DayStatus.completionFor(routine, completions);
        const status = completion?.status ?? null;
        const loggedIds = new Set(mine.map((item) => item.entry.exerciseId));
        // Unscheduled routines only list missing exercises once they have been submitted.
        const notDone = adHoc && status == null
            ? []
            : routine.slots.filter((slot) => !slot.options.some((option) => loggedIds.has(option.id))).map((slot) => slot.primary);
        sections.push({ routine, routineExists: true, status, completion, logged: mine, notDone, adHoc });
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
        sections.push({
            routine: new Routine({ id: routineId, name: completion?.routineName ?? 'Deleted routine' }),
            routineExists: false,
            status: completion?.status ?? null,
            completion: completion ?? null,
            logged: mine,
            notDone: [],
            adHoc: true
        });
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
 * Streams one day's plan, completions and logged exercises into routine sections, and puts right what a forgotten "Finish workout" leaves behind: a workout that never got an outcome, or one that got its end time too late.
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

    // Where a finished workout's end lands when it is corrected to a time of day, or null when that time cannot be right (see WorkoutTiming.movedEnd).
    endAt(completion : WorkoutCompletion, time : ClockTime, now : number) : MovedEnd | null
    {
        return WorkoutTiming.movedEnd(completion.startedAt, completion.durationSeconds, completion.completedAt, time.hour, time.minute, now);
    }

    moveEnd(completion : WorkoutCompletion, moved : MovedEnd) : Promise<void>
    {
        return this.repository.updateCompletionEnd(completion.id, moved.completedAt, moved.durationSeconds);
    }

    // Records the outcome of a workout that was trained but never marked finished. It is complete when nothing of the routine was left undone, and its start, end and length are read off the logged sets, since the workout's own clock went with its session.
    markFinished(section : RoutineSection, scheduleId : number | null) : Promise<void>
    {
        const span = WorkoutTiming.loggedSpan(section.logged.map((item) => item.entry));
        const status = allSlotsLogged(section) ? CompletionStatus.COMPLETED : CompletionStatus.PARTIAL;
        const times = span == null ? UNTIMED : { startedAt: span.startedAt, durationSeconds: span.durationSeconds };
        const loggedUnder = section.logged[0]?.entry.scheduleId ?? null;
        return this.repository.recordCompletion(this.date, loggedUnder ?? (section.adHoc ? null : scheduleId), section.routine.id, section.routine.name, status, times, span?.completedAt ?? null);
    }
}
