import { DayState } from '../../domain/logic/DayStatus';
import { Stopwatch } from '../../domain/logic/WorkoutTiming';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { nextFrameSize } from '../components/HeroSurface';
import { buildDayRows, loggedTimingLabel, sectionDayState, workoutTimesLabel } from '../progress/DayDetailScreen';
import { summaryFigures, totalTitle } from '../progress/ExerciseProgressScreen';
import { DayDetailUiState, RoutineSection } from '../progress/ProgressViewModels';
import { pickerRowCaption } from '../routines/ExercisePickerSheet';
import { choicesHint } from '../routines/RoutineEditorScreen';
import { alternativesLabel, exerciseTimingLabel, performedLabel, repRangeHint, timeCheckDescription, timedDisplay, weightHelper } from '../workout/ActiveWorkoutScreen';
import { ExerciseState, SetState, SlotState, WorkoutUiState } from '../workout/WorkoutModels';

const today : LocalDate = LocalDate.of(2026, 10, 5);

function exerciseState(exercise : Exercise, perSide : boolean = false) : ExerciseState
{
    return new ExerciseState({
        exercise,
        status: 'ACTIVE',
        weightUnit: exercise.weightUnit,
        distanceUnit: exercise.distanceUnit,
        restSeconds: 0,
        perSideEntry: perSide,
        sets: exercise.sets.map((set) => new SetState({ defaultValue: set.value, defaultWeight: set.weight, note: set.note }))
    });
}

describe('Active workout display helpers', () =>
{
    const bench = Exercise.uniform({ name: 'Bench', sets: 1, value: 5, weight: 135, barExercise: true }).copy({ id: 1 });
    const curl = Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 30 }).copy({ id: 2 });
    const plank = new Exercise({ id: 3, name: 'Plank', metric: ExerciseMetric.TIME, sets: [new ExerciseSet(45, 0)] });

    it('labels performed sets with weight only when one was lifted', () =>
    {
        const lifted = exerciseState(curl);
        expect(performedLabel(lifted, lifted.sets[0] as SetState)).toBe('10 × 30 lbs');
        const held = exerciseState(plank);
        expect(performedLabel(held, held.sets[0] as SetState)).toBe('45s');
    });

    it('suggests a rep range above the reps only for rep work that has one', () =>
    {
        expect(repRangeHint(exerciseState(curl.copy({ repRange: new RepRange(8, 12) })))).toBe('Suggested 8–12 reps');
        expect(repRangeHint(exerciseState(curl.copy({ repRange: new RepRange(5, 5) })))).toBe('Suggested 5 reps');
        expect(repRangeHint(exerciseState(curl))).toBeNull();
        expect(repRangeHint(exerciseState(plank.copy({ repRange: new RepRange(8, 12) })))).toBeNull();
    });

    it('shows the other side of the bar maths for barbell lifts', () =>
    {
        const total = exerciseState(bench);
        expect(weightHelper(total, total.sets[0] as SetState)).toBe('Per side 45');
        expect(weightHelper(total, (total.sets[0] as SetState).copy({ weightText: '30' }))).toBe('Below bar weight');
        const perSide = exerciseState(bench, true);
        expect(weightHelper(perSide, (perSide.sets[0] as SetState).copy({ weightText: '25' }))).toBe('Total 95 lbs');
        const plain = exerciseState(curl);
        expect(weightHelper(plain, plain.sets[0] as SetState)).toBeNull();
    });

    it('describes the timed-set clock in each phase', () =>
    {
        const idle = new SetState({ defaultValue: 45, defaultWeight: 0, note: '' });
        expect(timedDisplay(idle, 45, 0)).toEqual({ value: '0:45', caption: 'Tap to change', preparing: false, buttonLabel: 'Start' });
        const preparing = idle.copy({ remainingSeconds: 45, endTimeMillis: 50_000, prepEndMillis: 3_000 });
        expect(timedDisplay(preparing, 45, 1_200)).toMatchObject({ value: '2', caption: 'Get ready', preparing: true, buttonLabel: 'Pause' });
        expect(timedDisplay(preparing, 45, 3_500).value).toBe('1');
        const running = idle.copy({ remainingSeconds: 30, endTimeMillis: 50_000 });
        expect(timedDisplay(running, 45, 0)).toMatchObject({ value: '0:30', caption: 'Running', buttonLabel: 'Pause' });
        const paused = idle.copy({ remainingSeconds: 20 });
        expect(timedDisplay(paused, 45, 0)).toMatchObject({ value: '0:20', caption: 'Paused · target 45s', buttonLabel: 'Resume' });
    });

    it('shows the time a timed set really went, not the target it aimed for', () =>
    {
        const held = exerciseState(plank);
        const logged = (held.sets[0] as SetState).copy({ completed: true, actualSeconds: 38 });
        expect(performedLabel(held, logged)).toBe('38s');
    });

    it('says how a finished exercise went on the clock, and nothing when it was not timed', () =>
    {
        const done = exerciseState(curl).copy({
            status: 'COMPLETED',
            startedAt: 1000,
            clock: new Stopwatch(372_900, null),
            performed: [new ExerciseSet(10, 30, '', false, 60_000), new ExerciseSet(10, 30, '', false, 160_000), new ExerciseSet(8, 30, '', true)]
        });
        expect(exerciseTimingLabel(done)).toBe('Took 6:12 · avg rest 1:40');
        expect(exerciseTimingLabel(done.copy({ performed: [new ExerciseSet(10, 30, '', false, 60_000)] }))).toBe('Took 6:12');
        // Resumed from a session saved before workouts were timed: no start, so no duration to show.
        expect(exerciseTimingLabel(exerciseState(curl).copy({ status: 'COMPLETED', performed: [new ExerciseSet(10, 30)] }))).toBeNull();
    });

    it('names the set a timed-set question is about', () =>
    {
        const state = new WorkoutUiState({ slots: [new SlotState([plank], 0, new Map([[0, exerciseState(plank)]]))] });
        expect(timeCheckDescription(state, { slotIndex: 0, setIndex: 1, suggestedSeconds: 45, askedAt: 0 }))
            .toBe('Plank, set 2. Enter the time you actually did and that is what gets logged.');
        expect(timeCheckDescription(state, { slotIndex: 4, setIndex: 0, suggestedSeconds: 45, askedAt: 0 })).toMatch(/^Set 1\. /);
    });

    it('names the other exercises a slot could be next to its switch control', () =>
    {
        const pair = new SlotState([curl, bench], 1, new Map([[1, exerciseState(bench)]]));
        expect(alternativesLabel(pair)).toBe('or Curl');
        expect(alternativesLabel(new SlotState([curl, bench, plank], 0, new Map([[0, exerciseState(curl)]])))).toBe('or one of 2 others');
    });
});

describe('Routine editor helpers', () =>
{
    const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30 }).copy({ id: 2 });

    it('captions a picker row with why it is refused, that it moves, or its sets', () =>
    {
        expect(pickerRowCaption(curl, true, false, 'Already a choice here')).toBe('Already a choice here');
        expect(pickerRowCaption(curl, true, true, 'Already in this routine')).toBe('Already in this routine');
        expect(pickerRowCaption(curl, false, true, 'Already a choice here')).toBe('In this routine · moves here');
        expect(pickerRowCaption(curl, false, false, 'Already a choice here')).toBe('3 sets × 10 · 30 lbs');
    });

    it('explains which choice a workout opens on, depending on the remember setting', () =>
    {
        expect(choicesHint(true)).toBe('Choices · the selected one shows first. It changes to whichever you did last.');
        expect(choicesHint(false)).toBe('Choices · the selected one shows first when the workout starts.');
    });
});

describe('Day detail helpers', () =>
{
    const squat = new Exercise({ id: 1, name: 'Squat' });
    const lunge = new Exercise({ id: 2, name: 'Lunge' });
    const legs = new Routine({ id: 10, name: 'Legs', slots: [new RoutineSlot([squat]), new RoutineSlot([lunge])] });
    const logged = {
        entry: new ProgressEntry({ id: 7, exerciseId: 1, routineId: 10, scheduleId: null, date: today, completedAt: 1, metric: ExerciseMetric.REPS, weightUnit: WeightUnit.LBS, distanceUnit: DistanceUnit.METERS, sets: [new ExerciseSet(5, 100)] }),
        exerciseName: 'Squat'
    };

    function state(date : LocalDate, sections : RoutineSection[], inScheduleRange : boolean = true) : DayDetailUiState
    {
        return { loading: false, date, today, scheduleId: 1, inScheduleRange, sections, orphans: [] };
    }

    it('flattens sections into headers, labels and cards', () =>
    {
        const section : RoutineSection = { routine: legs, status: null, completion: null, logged: [logged], notDone: [lunge], adHoc: false };
        const rows = buildDayRows({ ...state(today, [section]), orphans: [logged] });
        expect(rows.map((row) => row.kind === 'label' ? `label:${row.text}` : row.kind)).toEqual([
            'header', 'label:Logged', 'logged', 'label:Not done yet', 'notDone', 'label:Also logged', 'logged'
        ]);
        const past = buildDayRows(state(today.minusDays(1), [section]));
        expect(past.some((row) => row.kind === 'label' && row.text === 'Skipped')).toBe(true);
    });

    it('derives a status for routines without a completion', () =>
    {
        const open : RoutineSection = { routine: legs, status: null, completion: null, logged: [], notDone: [], adHoc: false };
        expect(sectionDayState(open, state(today.plusDays(1), [open]))).toBe(DayState.UPCOMING);
        expect(sectionDayState(open, state(today.minusDays(1), [open]))).toBe(DayState.SKIPPED);
        expect(sectionDayState(open, state(today.minusDays(1), [open], false))).toBe(DayState.NOT_DONE);
        expect(sectionDayState(open, state(today, [open]))).toBe(DayState.NOT_DONE);
        expect(sectionDayState({ ...open, status: CompletionStatus.PARTIAL }, state(today, [open]))).toBe(DayState.PARTIAL);
    });

    it('says when a workout ran, and names time spent away only when it adds up', () =>
    {
        const startedAt = new Date(2026, 9, 5, 18, 2, 0).getTime();
        const finished = (durationSeconds : number | null, spanSeconds : number = 2880) : WorkoutCompletion => new WorkoutCompletion({
            date: today,
            scheduleId: null,
            routineId: 10,
            routineName: 'Legs',
            status: CompletionStatus.COMPLETED,
            completedAt: startedAt + spanSeconds * 1000,
            startedAt: durationSeconds == null ? null : startedAt,
            durationSeconds
        });
        expect(workoutTimesLabel(finished(2880))).toBe('6:02 PM – 6:50 PM · 48:00');
        expect(workoutTimesLabel(finished(2650))).toBe('6:02 PM – 6:50 PM · 44:10 · paused 3:50');
        // Under a minute apart is rounding and the moment it took to press Finish, not a pause.
        expect(workoutTimesLabel(finished(2830))).toBe('6:02 PM – 6:50 PM · 47:10');
        expect(workoutTimesLabel(finished(4000, 4000))).toBe('6:02 PM – 7:08 PM · 1:06:40');
        expect(workoutTimesLabel(finished(null))).toBeNull();
        expect(workoutTimesLabel(null)).toBeNull();
    });

    it('says when a logged exercise was started, how long it took and its average rest', () =>
    {
        const startedAt = new Date(2026, 9, 5, 18, 5, 0).getTime();
        const timed = logged.entry.copy({
            startedAt,
            durationSeconds: 372,
            sets: [new ExerciseSet(5, 100, '', false, startedAt + 60_000), new ExerciseSet(5, 100, '', false, startedAt + 160_000)]
        });
        expect(loggedTimingLabel(timed)).toBe('6:05 PM · took 6:12 · avg rest 1:40');
        expect(loggedTimingLabel(timed.copy({ startedAt: null, durationSeconds: null }))).toBe('Avg rest 1:40');
        expect(loggedTimingLabel(logged.entry)).toBeNull();
    });
});

describe('Exercise progress summary', () =>
{
    function session(completedAt : number, sets : ExerciseSet[]) : ProgressEntry
    {
        return new ProgressEntry({ exerciseId: 1, routineId: null, scheduleId: null, date: today, completedAt, metric: ExerciseMetric.REPS, weightUnit: WeightUnit.LBS, distanceUnit: DistanceUnit.METERS, sets });
    }

    it('headlines the estimated one-rep max for weighted reps', () =>
    {
        const bench = new Exercise({ id: 1, name: 'Bench' });
        const figures = summaryFigures(bench, [session(1, [new ExerciseSet(5, 200)]), session(2, [new ExerciseSet(10, 150)])], true);
        expect(figures.headlineLabel).toBe('Estimated 1RM');
        expect(figures.headlineValue).toBe('200 lbs');
        expect(figures.recordLabel).toBe('PR 233.3 lbs');
        expect(figures.showEpley).toBe(true);
    });

    it('falls back to the best set for unweighted work', () =>
    {
        const pushups = new Exercise({ id: 1, name: 'Push-ups' });
        const figures = summaryFigures(pushups, [session(1, [new ExerciseSet(20, 0)]), session(2, [new ExerciseSet(15, 0)])], false);
        expect(figures.headlineLabel).toBe('Best reps (latest)');
        expect(figures.recordLabel).toBe('PR 20');
        expect(totalTitle(ExerciseMetric.DISTANCE)).toBe('Total distance');
    });
});

describe('Hero card size', () =>
{
    it('keeps the held size when a layout pass changes nothing and takes the new one otherwise', () =>
    {
        const held = { width: 380, height: 420 };
        expect(nextFrameSize(null, 380, 420)).toEqual(held);
        expect(nextFrameSize(held, 380, 420)).toBe(held);
        expect(nextFrameSize(held, 380, 468)).toEqual({ width: 380, height: 468 });
        expect(nextFrameSize(held, 360, 420)).toEqual({ width: 360, height: 420 });
    });
});
