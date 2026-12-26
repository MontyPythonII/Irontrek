import { DayState } from '../../domain/logic/DayStatus';
import { Stopwatch } from '../../domain/logic/WorkoutTiming';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { nextFrameSize } from '../components/HeroSurface';
import { muscleLine, valueChip, weightChip } from '../exercises/ExerciseListScreen';
import { heroBlockLabel, quickStartSummary, streakLabel, workoutsCaption } from '../home/HomeScreen';
import { buildDayRows, endProblem, loggedSetsText, loggedTimingLabel, sectionDayState, workoutTimesLabel } from '../progress/DayDetailScreen';
import { summaryFigures, totalTitle, weightTitle } from '../progress/ExerciseProgressScreen';
import { chartMinutes, muscleFigure, routineSummary, trainingSummary, weekTooltip } from '../progress/InsightsTab';
import { DayDetailUiState, LoggedExercise, RoutineSection } from '../progress/ProgressViewModels';
import { pickerMatches, pickerRowCaption } from '../routines/ExercisePickerSheet';
import { blockCaptionOf, choicesHint } from '../routines/RoutineEditorScreen';
import { blockChips, slotPreview } from '../routines/RoutineListScreen';
import { alternativesLabel, blockCaptionFor, blockSetTimes, exerciseTimingLabel, finishCheckMessage, performedLabel, repRangeHint, timeCheckDescription, timedDisplay, weightHelper } from '../workout/ActiveWorkoutScreen';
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

    it('labels a bodyweight set by what was added, and says so under its weight field', () =>
    {
        const pullUp = exerciseState(Exercise.uniform({ name: 'Pull-up', sets: 1, value: 8, weight: 0, bodyweight: true }).copy({ id: 4 }));
        const set = pullUp.sets[0] as SetState;
        expect(performedLabel(pullUp, set)).toBe('8 × Bodyweight');
        expect(performedLabel(pullUp, set.copy({ weightText: '25' }))).toBe('8 × BW + 25 lbs');
        expect(weightHelper(pullUp, set)).toBe('Added to bodyweight');
    });

    it('asks about a timed warm-up by its own name', () =>
    {
        const hold = new Exercise({ id: 5, name: 'Dead Hang', metric: ExerciseMetric.TIME, sets: [new ExerciseSet(20, 0, '', false, null, true), new ExerciseSet(45, 0)] });
        const entry = new ExerciseState({
            exercise: hold,
            status: 'ACTIVE',
            weightUnit: hold.weightUnit,
            distanceUnit: hold.distanceUnit,
            restSeconds: 0,
            perSideEntry: false,
            sets: hold.sets.map((set) => new SetState({ defaultValue: set.value, defaultWeight: set.weight, note: set.note, warmup: set.warmup }))
        });
        const state = new WorkoutUiState({ slots: [new SlotState([hold], 0, new Map([[0, entry]]))] });
        expect(timeCheckDescription(state, { slotIndex: 0, setIndex: 0, suggestedSeconds: 20, askedAt: 0 })).toMatch(/^Dead Hang, warm-up 1\. /);
        expect(timeCheckDescription(state, { slotIndex: 0, setIndex: 1, suggestedSeconds: 45, askedAt: 0 })).toMatch(/^Dead Hang, set 1\. /);
    });

    describe('in a superset', () =>
    {
        const raise = Exercise.uniform({ name: 'Raise', sets: 2, value: 12, weight: 20 }).copy({ id: 6 });
        const routine = new Routine({ id: 1, name: 'Arms', slots: [new RoutineSlot([bench]), new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1)] });

        function workout(curlState : ExerciseState, raiseState : ExerciseState) : WorkoutUiState
        {
            return new WorkoutUiState({
                routine,
                slots: [
                    new SlotState([bench], 0, new Map([[0, exerciseState(bench)]])),
                    new SlotState([curl], 0, new Map([[0, curlState]])),
                    new SlotState([raise], 0, new Map([[0, raiseState]]))
                ]
            });
        }

        it('captions each linked exercise with its place in the block', () =>
        {
            const state = workout(exerciseState(curl), exerciseState(raise));
            expect([0, 1, 2].map((slot) => blockCaptionFor(state, slot))).toEqual([null, 'Superset · 1 of 2', 'Superset · 2 of 2']);
            // Before the routine has loaded there are no blocks to name.
            expect(blockCaptionFor(new WorkoutUiState(), 0)).toBeNull();
        });

        it('hands an exercise the set times of the ones it is linked with, so its rests run from them', () =>
        {
            const raiseSets = raise.sets.map((set) => new SetState({ defaultValue: set.value, defaultWeight: set.weight, note: set.note }));
            const midway = exerciseState(raise).copy({ sets: [(raiseSets[0] as SetState).copy({ completed: true, completedAt: 5000 }), raiseSets[1] as SetState] });
            const state = workout(exerciseState(curl), midway);
            expect(blockSetTimes(state, 1)).toEqual([5000]);
            expect(blockSetTimes(state, 2)).toEqual([]);
            // A finished partner is read from what it logged.
            const finished = exerciseState(raise).copy({ status: 'COMPLETED', performed: [new ExerciseSet(12, 20, '', false, 5000), new ExerciseSet(12, 20, '', false, 9000), new ExerciseSet(12, 20, '', true)] });
            expect(blockSetTimes(workout(exerciseState(curl), finished), 1)).toEqual([5000, 9000]);
            // An exercise on its own always gets the same empty list, so its card is not redrawn for nothing.
            expect(blockSetTimes(state, 0)).toBe(blockSetTimes(state, 0));
            expect(blockSetTimes(state, 0)).toEqual([]);
        });

        it('counts a superset exercise\'s rest from its partner\'s set', () =>
        {
            const done = exerciseState(curl).copy({
                status: 'COMPLETED',
                startedAt: 0,
                clock: new Stopwatch(300_000, null),
                performed: [new ExerciseSet(10, 30, '', false, 60_000), new ExerciseSet(10, 30, '', false, 260_000)]
            });
            expect(exerciseTimingLabel(done)).toBe('Took 5:00 · avg rest 3:20');
            expect(exerciseTimingLabel(done, [120_000])).toBe('Took 5:00 · avg rest 2:20');
        });
    });

    it('says when the last set was logged and how long ago, for a workout that is being finished late', () =>
    {
        const lastSetAt = new Date(2026, 9, 5, 18, 40, 0).getTime();
        expect(finishCheckMessage(lastSetAt, lastSetAt + 95 * 60_000)).toBe('Your last set was logged at 6:40 PM, 1 h 35 min ago. Did the workout end then, or is it ending now?');
        // A clock that was set back must not show a negative time.
        expect(finishCheckMessage(lastSetAt, lastSetAt - 60_000)).toBe('Your last set was logged at 6:40 PM, 0 min ago. Did the workout end then, or is it ending now?');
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

    it('captions a linked slot with its place in the superset or circuit', () =>
    {
        expect([0, 1, 2].map((slot) => blockCaptionOf([0, 1, 1], slot))).toEqual([null, 'Superset · 1 of 2', 'Superset · 2 of 2']);
        expect(blockCaptionOf([1, 1, 1], 2)).toBe('Circuit · 3 of 3');
        expect(blockCaptionOf([], 0)).toBeNull();
    });

    it('lists the picker rows that match the search and the chosen muscle group', () =>
    {
        const bench = curl.copy({ id: 3, name: 'Bench Press', muscleGroups: [MuscleGroup.CHEST, MuscleGroup.TRICEPS] });
        const dip = curl.copy({ id: 4, name: 'Bench Dip', muscleGroups: [MuscleGroup.TRICEPS] });
        const names = (query : string, group : MuscleGroup | null) : string[] => pickerMatches([curl, bench, dip], query, group).map((exercise) => exercise.name);
        expect(names('', null)).toEqual(['Curl', 'Bench Press', 'Bench Dip']);
        expect(names('  BENCH ', null)).toEqual(['Bench Press', 'Bench Dip']);
        expect(names('', MuscleGroup.CHEST)).toEqual(['Bench Press']);
        expect(names('dip', MuscleGroup.TRICEPS)).toEqual(['Bench Dip']);
        expect(names('curl', MuscleGroup.TRICEPS)).toEqual([]);
    });
});

describe('Routine list helpers', () =>
{
    const named = (id : number, name : string) : Exercise => Exercise.uniform({ name, sets: 3, value: 10, weight: 30 }).copy({ id });
    const [squat, curl, raise, press, lunge, plank] = ['Squat', 'Curl', 'Raise', 'Press', 'Lunge', 'Plank'].map((name, index) => named(index + 1, name));

    it('previews a routine with a choice read as "or" and linked exercises as one step', () =>
    {
        const routine = new Routine({ name: 'Mixed', slots: [new RoutineSlot([squat, lunge]), new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1), new RoutineSlot([press])] });
        expect(slotPreview(routine)).toBe('Squat / Lunge · Curl + Raise · Press');
        expect(slotPreview(new Routine({ name: 'Empty' }))).toBe('');
        expect(slotPreview(new Routine({ name: 'One', slots: [new RoutineSlot([squat])] }))).toBe('Squat');
    });

    it('counts supersets and circuits apart', () =>
    {
        const linked = (exercise : Exercise, group : number) : RoutineSlot => new RoutineSlot([exercise], 0, group);
        expect(blockChips(new Routine({ name: 'Plain', slots: [linked(squat, 0), linked(curl, 0)] }))).toEqual([]);
        expect(blockChips(new Routine({ name: 'Pair', slots: [linked(squat, 0), linked(curl, 1), linked(raise, 1)] }))).toEqual(['1 superset']);
        const both = new Routine({ name: 'Both', slots: [linked(squat, 1), linked(curl, 1), linked(raise, 2), linked(press, 2), linked(lunge, 2), linked(plank, 0)] });
        expect(blockChips(both)).toEqual(['1 superset', '1 circuit']);
        const pairs = new Routine({ name: 'Pairs', slots: [linked(squat, 1), linked(curl, 1), linked(raise, 2), linked(press, 2)] });
        expect(blockChips(pairs)).toEqual(['2 supersets']);
    });
});

describe('Exercise list helpers', () =>
{
    const warmup = new ExerciseSet(5, 45, '', false, null, true);

    it('names an exercise\'s muscle groups in one line', () =>
    {
        expect(muscleLine(new Exercise({ name: 'Bench', muscleGroups: [MuscleGroup.CHEST, MuscleGroup.TRICEPS] }))).toBe('Chest · Triceps');
        expect(muscleLine(new Exercise({ name: 'Bench' }))).toBe('');
    });

    it('describes the working sets on the chips, whatever the warm-ups are', () =>
    {
        const squat = new Exercise({ name: 'Squat', sets: [warmup, new ExerciseSet(5, 185), new ExerciseSet(5, 185)] });
        expect([valueChip(squat), weightChip(squat)]).toEqual(['5 reps', '185 lbs']);
        const pyramid = new Exercise({ name: 'Press', sets: [warmup, new ExerciseSet(8, 100), new ExerciseSet(5, 120)] });
        expect([valueChip(pyramid), weightChip(pyramid)]).toEqual(['Varies', '100–120 lbs']);
        expect(valueChip(new Exercise({ name: 'Only warm-ups', sets: [warmup] }))).toBe('No sets');
    });

    it('shows a bodyweight exercise\'s weight as what is added', () =>
    {
        const plain = new Exercise({ name: 'Pull-up', bodyweight: true, sets: [new ExerciseSet(8, 0), new ExerciseSet(8, 0)] });
        expect(weightChip(plain)).toBe('Bodyweight');
        expect(weightChip(plain.copy({ sets: [new ExerciseSet(8, 25), new ExerciseSet(8, 25)] }))).toBe('BW + 25 lbs');
        expect(weightChip(plain.copy({ sets: [new ExerciseSet(8, 10), new ExerciseSet(8, 25)] }))).toBe('BW + 10–25 lbs');
    });
});

describe('Home helpers', () =>
{
    const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30 }).copy({ id: 1 });
    const raise = Exercise.uniform({ name: 'Raise', sets: 2, value: 12, weight: 20 }).copy({ id: 2 });
    const press = Exercise.uniform({ name: 'Press', sets: 2, value: 8, weight: 60 }).copy({ id: 3 });

    it('names workouts done outside the plan beside the count', () =>
    {
        const week = { done: 2, planned: 4, extra: 0, trainingSeconds: 0, streak: 2 };
        expect(workoutsCaption(week)).toBe('Workouts');
        expect(workoutsCaption({ ...week, extra: 1 })).toBe('Workouts · +1 extra');
        // Without a plan the count already is everything that was trained.
        expect(workoutsCaption({ ...week, planned: 0, extra: 3 })).toBe('Workouts');
    });

    it('counts the streak in days', () =>
    {
        expect([streakLabel(0), streakLabel(1), streakLabel(12)]).toEqual(['0 days', '1 day', '12 days']);
    });

    it('sums a routine up for the quick-start list, with its usual length once it has one', () =>
    {
        const routine = new Routine({ name: 'Arms', slots: [new RoutineSlot([curl]), new RoutineSlot([raise])] });
        expect(quickStartSummary(routine, null)).toBe('2 exercises · 5 sets');
        expect(quickStartSummary(routine, { seconds: 2760, samples: 3 })).toBe('2 exercises · 5 sets · about 45 min');
        expect(quickStartSummary(new Routine({ name: 'Empty' }), { seconds: 2760, samples: 3 })).toBe('No exercises yet');
    });

    it('marks the hero card\'s linked exercises', () =>
    {
        const routine = new Routine({ name: 'Arms', slots: [new RoutineSlot([press]), new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1)] });
        expect([0, 1, 2].map((slot) => heroBlockLabel(routine, slot))).toEqual([null, 'Superset', 'Superset']);
        const circuit = new Routine({ name: 'Arms', slots: [new RoutineSlot([press], 0, 1), new RoutineSlot([curl], 0, 1), new RoutineSlot([raise], 0, 1)] });
        expect(heroBlockLabel(circuit, 0)).toBe('Circuit');
    });
});

describe('Insights helpers', () =>
{
    const sunday : LocalDate = LocalDate.of(2026, 10, 4);
    const week = (weeksAgo : number, seconds : number, workouts : number) : { weekStart : LocalDate; seconds : number; workouts : number } =>
        ({ weekStart: sunday.minusWeeks(weeksAgo), seconds, workouts });

    it('draws time in minutes to one decimal', () =>
    {
        expect([chartMinutes(0), chartMinutes(90), chartMinutes(2700), chartMinutes(100)]).toEqual([0, 1.5, 45, 1.7]);
    });

    it('sums the training time up as this week against the average of the weeks trained', () =>
    {
        expect(trainingSummary([week(2, 3600, 1), week(1, 0, 0), week(0, 7200, 2)])).toBe('This week 2 h · weekly average 1 h 30 min');
        expect(trainingSummary([week(1, 3600, 1), week(0, 0, 0)])).toBe('This week none yet · weekly average 1 h');
        expect(trainingSummary([week(1, 0, 0), week(0, 0, 0)])).toBeNull();
        expect(trainingSummary([])).toBeNull();
    });

    it('describes a week\'s bar when it is tapped', () =>
    {
        expect(weekTooltip(week(0, 5400, 2))).toBe('Week of Oct 4 · 1 h 30 min · 2 workouts');
        expect(weekTooltip(week(1, 1800, 1))).toBe('Week of Sep 27 · 30 min · 1 workout');
        expect(weekTooltip(week(2, 0, 0))).toBe('Week of Sep 20 · no timed workouts');
    });

    it('says what a routine usually takes, and what it took last time once there is more than one workout', () =>
    {
        const workouts = [{ date: sunday.minusDays(7), seconds: 2400 }, { date: sunday, seconds: 3000 }];
        expect(routineSummary({ key: '1', name: 'Push', workouts, usual: { seconds: 2700, samples: 2 }, lastSeconds: 3000 })).toBe('Usually about 45 min · last 50 min · 2 workouts');
        expect(routineSummary({ key: '1', name: 'Push', workouts: workouts.slice(1), usual: { seconds: 3000, samples: 1 }, lastSeconds: 3000 })).toBe('Last time 50 min · 1 workout');
    });

    it('puts this week\'s sets for a muscle group beside last week\'s', () =>
    {
        expect(muscleFigure({ group: MuscleGroup.CHEST, thisWeek: 12, lastWeek: 9 })).toBe('12 sets · 9 last week');
        expect(muscleFigure({ group: MuscleGroup.CHEST, thisWeek: 1, lastWeek: 0 })).toBe('1 set · 0 last week');
    });
});

describe('Day detail helpers', () =>
{
    const squat = new Exercise({ id: 1, name: 'Squat' });
    const lunge = new Exercise({ id: 2, name: 'Lunge' });
    const legs = new Routine({ id: 10, name: 'Legs', slots: [new RoutineSlot([squat]), new RoutineSlot([lunge])] });
    const logged : LoggedExercise = {
        entry: new ProgressEntry({ id: 7, exerciseId: 1, routineId: 10, scheduleId: null, date: today, completedAt: 1, metric: ExerciseMetric.REPS, weightUnit: WeightUnit.LBS, distanceUnit: DistanceUnit.METERS, sets: [new ExerciseSet(5, 100)] }),
        exerciseName: 'Squat',
        bodyweight: false,
        neighbourTimes: []
    };

    function state(date : LocalDate, sections : RoutineSection[], inScheduleRange : boolean = true) : DayDetailUiState
    {
        return { loading: false, date, today, scheduleId: 1, inScheduleRange, sections, orphans: [] };
    }

    it('flattens sections into headers, labels and cards', () =>
    {
        const section : RoutineSection = { routine: legs, routineExists: true, status: null, completion: null, logged: [logged], notDone: [lunge], adHoc: false };
        const rows = buildDayRows({ ...state(today, [section]), orphans: [logged] });
        expect(rows.map((row) => row.kind === 'label' ? `label:${row.text}` : row.kind)).toEqual([
            'header', 'label:Logged', 'logged', 'label:Not done yet', 'notDone', 'label:Also logged', 'logged'
        ]);
        const past = buildDayRows(state(today.minusDays(1), [section]));
        expect(past.some((row) => row.kind === 'label' && row.text === 'Skipped')).toBe(true);
    });

    it('derives a status for routines without a completion', () =>
    {
        const open : RoutineSection = { routine: legs, routineExists: true, status: null, completion: null, logged: [], notDone: [], adHoc: false };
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
        // In a superset the rest before a set runs from the partner's set, not from the exercise's own last one.
        expect(loggedTimingLabel(timed, [startedAt + 100_000])).toBe('6:05 PM · took 6:12 · avg rest 1:00');
    });

    it('counts the working sets of a logged session, not its warm-ups', () =>
    {
        const warmup = new ExerciseSet(5, 45, '', false, null, true);
        const work = new ExerciseSet(5, 100);
        expect(loggedSetsText(logged.entry.copy({ sets: [warmup, work, work, work] }))).toBe('3 sets');
        expect(loggedSetsText(logged.entry.copy({ sets: [warmup, work, new ExerciseSet(5, 100, '', true), work] }))).toBe('2/3 sets');
        // A skipped warm-up does not make the session look cut short.
        expect(loggedSetsText(logged.entry.copy({ sets: [new ExerciseSet(5, 45, '', true, null, true), work, work] }))).toBe('2 sets');
    });

    it('says why a corrected end time was turned down, naming the start when it is known', () =>
    {
        const startedAt = new Date(2026, 9, 5, 18, 2, 0).getTime();
        const completion = new WorkoutCompletion({ date: today, scheduleId: null, routineId: 10, routineName: 'Legs', status: CompletionStatus.COMPLETED, completedAt: startedAt + 3_000_000, startedAt, durationSeconds: 3000 });
        expect(endProblem(completion)).toBe('The end has to be after the start (6:02 PM) and not in the future.');
        expect(endProblem(completion.copy({ startedAt: null, durationSeconds: null }))).toBe('The end has to be after the start and not in the future.');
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

    it('leaves warm-up sets out of the one-rep-max estimate and the record', () =>
    {
        const bench = new Exercise({ id: 1, name: 'Bench' });
        // The warm-up's 20 reps at 135 would estimate a higher max than the working set did.
        const warmup = new ExerciseSet(20, 135, '', false, null, true);
        const figures = summaryFigures(bench, [session(1, [warmup, new ExerciseSet(5, 180)])], true);
        expect([figures.headlineValue, figures.recordLabel]).toEqual(['210 lbs', 'PR 210 lbs']);
    });

    it('calls a bodyweight exercise\'s weight what was added', () =>
    {
        expect(weightTitle(new Exercise({ name: 'Pull-up', bodyweight: true }))).toBe('Added weight');
        expect(weightTitle(new Exercise({ name: 'Bench' }))).toBe('Weight');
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
