import { clockFields, clockTime } from '../logic/Durations';
import * as Formatters from '../logic/Formatters';
import * as PostWorkoutDefaults from '../logic/PostWorkoutDefaults';
import * as ProgressStats from '../logic/ProgressStats';
import * as Supersets from '../logic/Supersets';
import * as TimeInsights from '../logic/TimeInsights';
import * as Warmups from '../logic/Warmups';
import * as WeekSummaries from '../logic/WeekSummary';
import { averageRest, loggedSpan, movedEnd, restsBefore } from '../logic/WorkoutTiming';
import { Exercise, ExerciseSet, setLabel } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { MuscleGroup } from '../model/MuscleGroup';
import { Routine, RoutineSlot } from '../model/Routine';
import { Schedule } from '../model/Schedule';
import { ProgressEntry, WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../model/Units';

// Sunday 4 October 2026 starts the week these tests look at; "today" is the Wednesday in it.
const sunday : LocalDate = LocalDate.of(2026, 10, 4);
const today : LocalDate = sunday.plusDays(3);

const START : number = new Date(2026, 9, 4, 18, 2, 0).getTime();

function at(seconds : number) : number
{
    return START + seconds * 1000;
}

function warmup(reps : number, weight : number) : ExerciseSet
{
    return new ExerciseSet(reps, weight, '', false, null, true);
}

function doneAt(seconds : number | null, value : number = 10) : ExerciseSet
{
    return new ExerciseSet(value, 0, '', false, seconds == null ? null : at(seconds));
}

function routine(id : number, name : string) : Routine
{
    return new Routine({ id, name, slots: [RoutineSlot.single(Exercise.uniform({ name: `${name} lift`, sets: 3, value: 5, weight: 100 }))] });
}

function completion(routineId : number | null, name : string, date : LocalDate, status : CompletionStatus = CompletionStatus.COMPLETED, durationSeconds : number | null = null) : WorkoutCompletion
{
    const completedAt = date.toEpochMillisAtStartOfDay() + 18 * 3_600_000;
    return new WorkoutCompletion({ date, scheduleId: null, routineId, routineName: name, status, completedAt, startedAt: durationSeconds == null ? null : completedAt - durationSeconds * 1000, durationSeconds });
}

function entry(sets : ExerciseSet[]) : ProgressEntry
{
    return new ProgressEntry({ exerciseId: 1, routineId: null, scheduleId: null, date: today, completedAt: 0, metric: ExerciseMetric.REPS, weightUnit: WeightUnit.LBS, distanceUnit: DistanceUnit.METERS, sets });
}

describe('Supersets', () =>
{
    it('numbers each block of neighbours in order and leaves lone slots at zero', () =>
    {
        expect(Supersets.normaliseGroups([0, 5, 5, 0, 2, 2, 2])).toEqual([0, 1, 1, 0, 2, 2, 2]);
        expect(Supersets.normaliseGroups([1, 1, 2, 2])).toEqual([1, 1, 2, 2]);
        expect(Supersets.normaliseGroups([])).toEqual([]);
    });

    it('does not treat matching numbers that are apart as one block', () =>
    {
        expect(Supersets.normaliseGroups([3, 0, 3])).toEqual([0, 0, 0]);
        expect(Supersets.normaliseGroups([1, 1, 0, 1])).toEqual([1, 1, 0, 0]);
    });

    it('finds the block a slot belongs to', () =>
    {
        const groups = [0, 1, 1, 1, 0];
        expect(Supersets.blockOf(groups, 2)).toEqual([1, 2, 3]);
        expect(Supersets.blockOf(groups, 1)).toEqual([1, 2, 3]);
        expect(Supersets.blockOf(groups, 0)).toEqual([0]);
        expect(Supersets.blockOf(groups, 9)).toEqual([9]);
        expect(Supersets.isLinkedToNext(groups, 1)).toBe(true);
        expect(Supersets.isLinkedToNext(groups, 3)).toBe(false);
        expect(Supersets.isLinkedToNext(groups, 0)).toBe(false);
    });

    it('lists every block of two or more slots once, in order', () =>
    {
        expect(Supersets.blocks([0, 1, 1, 0, 2, 2, 2])).toEqual([[1, 2], [4, 5, 6]]);
        expect(Supersets.blocks([1, 1, 2, 2])).toEqual([[0, 1], [2, 3]]);
        expect(Supersets.blocks([0, 0, 0])).toEqual([]);
        expect(Supersets.blocks([])).toEqual([]);
    });

    it('links a slot with the one below it, joining whole blocks', () =>
    {
        expect(Supersets.linkWithNext([0, 0, 0], 0)).toEqual([1, 1, 0]);
        expect(Supersets.linkWithNext([1, 1, 0], 1)).toEqual([1, 1, 1]);
        expect(Supersets.linkWithNext([1, 1, 2, 2], 1)).toEqual([1, 1, 1, 1]);
        expect(Supersets.linkWithNext([0, 1, 1], 0)).toEqual([1, 1, 1]);
    });

    it('ignores a link from the last slot or one that already exists', () =>
    {
        expect(Supersets.linkWithNext([0, 0], 1)).toEqual([0, 0]);
        expect(Supersets.linkWithNext([1, 1, 0], 0)).toEqual([1, 1, 0]);
        expect(Supersets.linkWithNext([0, 0], -1)).toEqual([0, 0]);
    });

    it('splits a block where it is unlinked, and a half of one stops being a block', () =>
    {
        expect(Supersets.unlinkFromNext([1, 1, 1, 1], 1)).toEqual([1, 1, 2, 2]);
        expect(Supersets.unlinkFromNext([1, 1, 1], 0)).toEqual([0, 1, 1]);
        expect(Supersets.unlinkFromNext([1, 1], 0)).toEqual([0, 0]);
        expect(Supersets.unlinkFromNext([1, 1, 0], 1)).toEqual([1, 1, 0]);
    });

    it('keeps a moved slot in its block only while it still sits next to it', () =>
    {
        // Swapping the two members of a superset.
        expect(Supersets.moveGroup([1, 1, 0], 0, 1)).toEqual([1, 1, 0]);
        // Taking a member out of a pair leaves nothing to pair with.
        expect(Supersets.moveGroup([1, 1, 0], 0, 2)).toEqual([0, 0, 0]);
        // Taking one out of a circuit leaves a superset behind.
        expect(Supersets.moveGroup([1, 1, 1, 0], 0, 3)).toEqual([1, 1, 0, 0]);
    });

    it('lets a slot dropped into the middle of a block join it', () =>
    {
        expect(Supersets.moveGroup([1, 1, 0], 2, 1)).toEqual([1, 1, 1]);
        // Dropped at the edge of a block it stays on its own.
        expect(Supersets.moveGroup([0, 1, 1], 0, 2)).toEqual([1, 1, 0]);
    });

    it('leaves the groups alone for a move that goes nowhere', () =>
    {
        expect(Supersets.moveGroup([1, 1, 0], 1, 1)).toEqual([1, 1, 0]);
        expect(Supersets.moveGroup([1, 1, 0], 0, 7)).toEqual([1, 1, 0]);
    });

    it('calls two exercises a superset and three or more a circuit', () =>
    {
        expect(Supersets.blockLabel(2)).toBe('Superset');
        expect(Supersets.blockLabel(3)).toBe('Circuit');
        expect(Supersets.blockLabel(5)).toBe('Circuit');
    });

    it('is kept tidy by the routine that holds the slots', () =>
    {
        const slot = (name : string, group : number) : RoutineSlot => new RoutineSlot([new Exercise({ name })], 0, group);
        const plan = new Routine({ name: 'Legs', slots: [slot('Squat', 0), slot('Curl', 4), slot('Raise', 4), slot('Lunge', 9)] });
        expect(plan.groups).toEqual([0, 1, 1, 0]);
        expect(plan.hasSupersets).toBe(true);
        expect(plan.blockOf(2)).toEqual([1, 2]);
        expect(plan.blockOf(0)).toEqual([0]);
        expect(plan.copy({ slots: [plan.slots[1], plan.slots[0], plan.slots[2]] }).hasSupersets).toBe(false);
    });
});

describe('MuscleGroup', () =>
{
    it('reads known keys and drops unknown ones', () =>
    {
        expect(MuscleGroup.fromKey('chest')).toBe(MuscleGroup.CHEST);
        expect(MuscleGroup.fromKey('fullBody')).toBe(MuscleGroup.FULL_BODY);
        expect(MuscleGroup.fromKey('wings')).toBeNull();
        expect(MuscleGroup.fromKey(null)).toBeNull();
        expect(MuscleGroup.fromKeys(['quads', 'wings', 'chest', 'quads'])).toEqual([MuscleGroup.CHEST, MuscleGroup.QUADS]);
    });

    it('stores a list as comma-joined keys in the list\'s own order', () =>
    {
        expect(MuscleGroup.formatList([MuscleGroup.QUADS, MuscleGroup.CHEST])).toBe('chest,quads');
        expect(MuscleGroup.formatList([])).toBe('');
        expect(MuscleGroup.parseList('calves,back')).toEqual([MuscleGroup.BACK, MuscleGroup.CALVES]);
        expect(MuscleGroup.parseList('')).toEqual([]);
        expect(MuscleGroup.parseList(null)).toEqual([]);
        expect(MuscleGroup.parseList('nonsense')).toEqual([]);
    });

    it('compares lists whatever order they were tagged in', () =>
    {
        expect(MuscleGroup.sameList([MuscleGroup.BACK, MuscleGroup.BICEPS], [MuscleGroup.BICEPS, MuscleGroup.BACK])).toBe(true);
        expect(MuscleGroup.sameList([MuscleGroup.BACK], [MuscleGroup.BACK, MuscleGroup.BICEPS])).toBe(false);
    });

    it('is written to JSON as its key, and an exercise keeps its groups in order', () =>
    {
        expect(JSON.stringify([MuscleGroup.FULL_BODY, MuscleGroup.CORE])).toBe('["fullBody","core"]');
        expect(new Exercise({ name: 'Squat', muscleGroups: [MuscleGroup.QUADS, MuscleGroup.GLUTES] }).muscleGroups).toEqual([MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        expect(new Exercise({ name: 'Squat' }).muscleGroups).toEqual([]);
    });

    it('has a distinct key and position for every group', () =>
    {
        expect(new Set(MuscleGroup.entries.map((group) => group.storageKey)).size).toBe(MuscleGroup.entries.length);
        expect(MuscleGroup.entries.map((group) => group.ordinal)).toEqual(MuscleGroup.entries.map((_, index) => index));
    });
});

describe('Warm-up sets on an exercise', () =>
{
    const squat = new Exercise({ name: 'Squat', uniformSets: false, sets: [warmup(5, 95), warmup(3, 135), new ExerciseSet(5, 185), new ExerciseSet(5, 185), new ExerciseSet(5, 185)] });

    it('numbers warm-ups and working sets separately', () =>
    {
        expect(squat.sets.map((_, index) => setLabel(squat.sets, index))).toEqual(['Warm-up 1', 'Warm-up 2', 'Set 1', 'Set 2', 'Set 3']);
        expect(setLabel(squat.sets, 9)).toBe('Set 10');
    });

    it('counts only the working sets as the exercise\'s sets and volume', () =>
    {
        expect(squat.setCount).toBe(3);
        expect(squat.warmupCount).toBe(2);
        expect(squat.workingSets.map((set) => set.weight)).toEqual([185, 185, 185]);
        expect(squat.totalVolume).toBe(3 * 5 * 185);
        expect(new Routine({ name: 'Legs', slots: [RoutineSlot.single(squat)] }).totalSets).toBe(3);
    });

    it('keeps the flag through a copy', () =>
    {
        expect(warmup(5, 95).copy({ weight: 100 }).warmup).toBe(true);
        expect(new ExerciseSet(5, 95).copy({ warmup: true }).warmup).toBe(true);
        expect(new ExerciseSet(5, 95).warmup).toBe(false);
    });

    it('summarises the working sets and only counts the warm-ups', () =>
    {
        expect(Formatters.setsSummary(squat)).toBe('2 warm-ups · 3 sets × 5 · 185 lbs');
        expect(Formatters.setsSummary(squat.copy({ sets: squat.sets.slice(1) }))).toBe('1 warm-up · 3 sets × 5 · 185 lbs');
        expect(Formatters.setsSummary(squat.copy({ sets: squat.sets.slice(0, 2) }))).toBe('2 warm-ups');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, squat.sets, WeightUnit.LBS, DistanceUnit.METERS)).toBe('2 warm-ups · 3 sets × 5 · 185 lbs');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, [warmup(5, 95)], WeightUnit.LBS, DistanceUnit.METERS)).toBe('1 warm-up');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, [warmup(5, 95).copy({ skipped: true })], WeightUnit.LBS, DistanceUnit.METERS)).toBe('No sets performed');
    });

    it('stays out of every statistic', () =>
    {
        // A warm-up heavier than the work is contrived, and is exactly what would show up as a false record.
        const session = entry([warmup(5, 300), new ExerciseSet(5, 200), new ExerciseSet(5, 210)]);
        expect(ProgressStats.maxWeight(session)).toBe(210);
        expect(ProgressStats.averageWeight(session)).toBe(205);
        expect(ProgressStats.totalVolume(session)).toBe(2050);
        expect(ProgressStats.totalValue(session)).toBe(10);
        expect(ProgressStats.performedSetCount(session)).toBe(2);
        expect(ProgressStats.bestOneRepMax(session)).toBeCloseTo(245, 5);
        expect(session.performedSets).toHaveLength(3);
        expect(session.workingSets).toHaveLength(2);
    });

    it('leaves a session with only warm-ups out of the charts', () =>
    {
        const onlyWarmups = entry([warmup(5, 95), new ExerciseSet(5, 185, '', true)]);
        const worked = entry([warmup(5, 95), new ExerciseSet(5, 185)]);
        expect(ProgressStats.withWork([onlyWarmups, worked])).toEqual([worked]);
        expect(ProgressStats.hasWeightData([onlyWarmups])).toBe(false);
    });

    it('stays a warm-up in the defaults carried to the next workout', () =>
    {
        const input = (performed : number | null, isWarmup : boolean, skipped : boolean = false) : PostWorkoutDefaults.PostWorkoutSetInput => ({
            skipped,
            defaultValue: 5,
            defaultDistanceUnit: DistanceUnit.METERS,
            defaultWeight: 95,
            defaultWeightUnit: WeightUnit.LBS,
            note: '',
            performedValue: performed,
            performedWeight: performed == null ? null : 100,
            warmup: isWarmup
        });
        const next = PostWorkoutDefaults.build(ExerciseMetric.REPS, [input(6, true), input(null, true, true), input(8, false)], DistanceUnit.METERS, WeightUnit.LBS);
        expect(next.map((set) => [set.value, set.weight, set.warmup])).toEqual([[6, 100, true], [5, 95, true], [8, 100, false]]);
    });
});

describe('Suggested warm-ups', () =>
{
    function suggested(reps : number, weight : number, unit : WeightUnit = WeightUnit.LBS, barExercise : boolean = true) : [number, number][]
    {
        return Warmups.generate(reps, weight, unit, barExercise).map((set) : [number, number] => [set.value, set.weight]);
    }

    it('climbs to the working weight in three lighter sets with fewer reps', () =>
    {
        expect(suggested(10, 135)).toEqual([[8, 70], [5, 95], [3, 115]]);
        expect(suggested(5, 225)).toEqual([[5, 115], [5, 160], [3, 190]]);
        expect(suggested(2, 315)).toEqual([[2, 160], [2, 220], [2, 270]]);
    });

    it('marks every suggestion as a warm-up', () =>
    {
        expect(Warmups.generate(10, 135, WeightUnit.LBS, true).every((set) => set.warmup && !set.skipped && set.completedAt == null)).toBe(true);
    });

    it('rounds to plates that exist in the exercise\'s unit', () =>
    {
        expect(suggested(5, 100, WeightUnit.KG)).toEqual([[5, 50], [5, 70], [3, 85]]);
        expect(suggested(5, 62.5, WeightUnit.KG)).toEqual([[5, 32.5], [5, 45], [3, 52.5]]);
    });

    it('never goes below the empty bar, and drops steps that would repeat', () =>
    {
        expect(suggested(10, 60)).toEqual([[8, 45], [3, 50]]);
        expect(suggested(10, 45)).toEqual([]);
        expect(suggested(5, 30, WeightUnit.KG)).toEqual([[5, 20], [3, 25]]);
    });

    it('starts from one plate jump for lifts without a bar', () =>
    {
        expect(suggested(12, 20, WeightUnit.LBS, false)).toEqual([[8, 10], [5, 15]]);
        expect(suggested(12, 5, WeightUnit.LBS, false)).toEqual([]);
    });

    it('suggests nothing without a working set to lead up to', () =>
    {
        expect(suggested(0, 135)).toEqual([]);
        expect(suggested(5, 0)).toEqual([]);
        expect(suggested(Number.NaN, 135)).toEqual([]);
    });
});

describe('Bodyweight loads', () =>
{
    it('reads the weight as what was added to the body', () =>
    {
        expect(Formatters.load(0, WeightUnit.LBS, true)).toBe('Bodyweight');
        expect(Formatters.load(25, WeightUnit.LBS, true)).toBe('BW + 25 lbs');
        expect(Formatters.load(12.5, WeightUnit.KG, true)).toBe('BW + 12.5 kg');
        expect(Formatters.load(135, WeightUnit.LBS, false)).toBe('135 lbs');
        expect(Formatters.load(0, WeightUnit.LBS, false)).toBe('0 lbs');
    });

    it('says so in an exercise\'s summary even when nothing is added', () =>
    {
        const pullUps = Exercise.uniform({ name: 'Pull-ups', sets: 3, value: 8, weight: 0, bodyweight: true });
        expect(Formatters.setsSummary(pullUps)).toBe('3 sets × 8 · Bodyweight');
        expect(Formatters.setsSummary(pullUps.copy({ sets: pullUps.sets.map((set) => set.copy({ weight: 25 })) }))).toBe('3 sets × 8 · BW + 25 lbs');
        expect(Formatters.setsSummary(pullUps.copy({ sets: [new ExerciseSet(8, 0), new ExerciseSet(6, 25)] }))).toBe('2 sets · 6–8 · BW + 0–25 lbs');
        // The same sets on a loaded exercise show no weight at all.
        expect(Formatters.setsSummary(pullUps.copy({ bodyweight: false }))).toBe('3 sets × 8');
    });

    it('says so in what was performed', () =>
    {
        const sets = [new ExerciseSet(8, 0), new ExerciseSet(8, 0)];
        expect(Formatters.performedSummary(ExerciseMetric.REPS, sets, WeightUnit.LBS, DistanceUnit.METERS, true)).toBe('2 sets × 8 · Bodyweight');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, [new ExerciseSet(8, 0), new ExerciseSet(6, 25)], WeightUnit.LBS, DistanceUnit.METERS, true)).toBe('8 × BW · 6 × BW+25');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, sets, WeightUnit.LBS, DistanceUnit.METERS)).toBe('2 sets × 8');
    });
});

describe('Week summary', () =>
{
    const push = routine(1, 'Push');
    const pull = routine(2, 'Pull');
    const legs = routine(3, 'Legs');
    const upper = routine(4, 'Upper');
    // Monday push, Tuesday pull, Thursday legs, Friday upper, starting the week before.
    const plan = new Schedule({ id: 7, name: 'Plan', startDate: sunday.minusWeeks(1), days: [[], [push], [pull], [], [legs], [upper], []] });
    const monday = sunday.plusDays(1);
    const tuesday = sunday.plusDays(2);

    it('starts the week on Sunday', () =>
    {
        expect(WeekSummaries.weekStart(today)).toEqual(sunday);
        expect(WeekSummaries.weekStart(sunday)).toEqual(sunday);
        expect(WeekSummaries.weekStart(sunday.plusDays(6))).toEqual(sunday);
        expect(WeekSummaries.weekStart(sunday.minusDays(1))).toEqual(sunday.minusWeeks(1));
    });

    it('counts the planned workouts done this week, extras apart, and the time on the clock', () =>
    {
        const summary = WeekSummaries.summarise(plan, [
            completion(1, 'Push', monday, CompletionStatus.COMPLETED, 3000),
            completion(2, 'Pull', tuesday, CompletionStatus.PARTIAL, 1200),
            completion(99, 'Core', sunday, CompletionStatus.COMPLETED, 600),
            // Last week's training is not this week's.
            completion(4, 'Upper', sunday.minusDays(2), CompletionStatus.COMPLETED, 2400)
        ], today);
        expect(summary).toEqual({ done: 2, planned: 4, extra: 1, trainingSeconds: 4800, streak: 4 });
        expect(WeekSummaries.workoutsLabel(summary)).toBe('2 of 4');
    });

    it('does not count a skipped workout as done', () =>
    {
        const summary = WeekSummaries.summarise(plan, [completion(1, 'Push', monday, CompletionStatus.SKIPPED)], today);
        expect([summary.done, summary.extra, summary.trainingSeconds]).toEqual([0, 0, 0]);
    });

    it('counts a planned workout on whichever day of the week it was done', () =>
    {
        // Legs are planned for Thursday and were done today, the rest day before it.
        const summary = WeekSummaries.summarise(plan, [completion(1, 'Push', monday), completion(3, 'Legs', today)], today);
        expect([summary.done, summary.planned, summary.extra]).toEqual([2, 4, 0]);
        // History that lost its routine id is matched by name, as it is in the day log.
        expect(WeekSummaries.summarise(plan, [completion(null, 'legs', today)], today).done).toBe(1);
        // A workout from the week before answers for nothing in this one.
        const earlier = WeekSummaries.summarise(plan, [completion(3, 'Legs', sunday.minusDays(1))], today);
        expect([earlier.done, earlier.extra]).toEqual([0, 0]);
    });

    it('counts each planned workout once, so a routine done again is an extra', () =>
    {
        const summary = WeekSummaries.summarise(plan, [completion(1, 'Push', monday), completion(1, 'Push', today)], today);
        expect([summary.done, summary.extra]).toEqual([1, 1]);
        // Planned twice in the week and done twice, it is no extra, whichever days it was done on.
        const twice = plan.copy({ days: [[], [push], [], [], [push], [], []] });
        const moved = WeekSummaries.summarise(twice, [completion(1, 'Push', tuesday), completion(1, 'Push', today)], today);
        expect([moved.done, moved.planned, moved.extra]).toEqual([2, 2, 0]);
    });

    it('adds no time for workouts logged without a clock', () =>
    {
        const summary = WeekSummaries.summarise(plan, [completion(1, 'Push', monday), completion(2, 'Pull', tuesday, CompletionStatus.COMPLETED, 900)], today);
        expect([summary.done, summary.trainingSeconds]).toEqual([2, 900]);
    });

    it('reports just the number trained when nothing is planned', () =>
    {
        const summary = WeekSummaries.summarise(null, [completion(1, 'Push', monday, CompletionStatus.COMPLETED, 1800), completion(2, 'Pull', tuesday)], today);
        expect(summary).toEqual({ done: 0, planned: 0, extra: 2, trainingSeconds: 1800, streak: null });
        expect(WeekSummaries.workoutsLabel(summary)).toBe('2');
    });

    it('plans nothing outside the schedule\'s dates or for a routine with no exercises', () =>
    {
        const ended = plan.copy({ endDate: monday });
        expect(WeekSummaries.plannedOn(ended, monday)).toEqual([push]);
        expect(WeekSummaries.plannedOn(ended, tuesday)).toEqual([]);
        expect(WeekSummaries.plannedOn(plan, plan.startDate.minusDays(6))).toEqual([]);
        expect(WeekSummaries.plannedOn(null, monday)).toEqual([]);
        const hollow = plan.copy({ days: [[], [new Routine({ id: 9, name: 'Empty' })], [], [], [], [], []] });
        expect(WeekSummaries.plannedOn(hollow, monday)).toEqual([]);
        expect(WeekSummaries.summarise(ended, [], today).planned).toBe(1);
    });

    describe('streak', () =>
    {
        function streakOf(completions : WorkoutCompletion[], schedule : Schedule = plan, on : LocalDate = today) : number
        {
            return WeekSummaries.streak(schedule, WeekSummaries.completionsByDate(completions), on);
        }

        const lastFriday = sunday.minusDays(2);
        const lastThursday = sunday.minusDays(3);

        it('counts workout days in a row, passing over rest days', () =>
        {
            // Friday, Monday and Tuesday were trained; Saturday, Sunday and today are rest days.
            expect(streakOf([completion(4, 'Upper', lastFriday), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)])).toBe(3);
        });

        it('ends at a planned workout that was missed', () =>
        {
            // Last Thursday's legs were never done, so last Monday's push is not part of the run.
            expect(streakOf([completion(1, 'Push', sunday.minusDays(6)), completion(4, 'Upper', lastFriday), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)])).toBe(3);
            expect(streakOf([completion(3, 'Legs', lastThursday), completion(4, 'Upper', lastFriday), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)])).toBe(4);
        });

        it('ends at a planned workout that was skipped', () =>
        {
            expect(streakOf([completion(4, 'Upper', lastFriday), completion(1, 'Push', monday, CompletionStatus.SKIPPED), completion(2, 'Pull', tuesday)])).toBe(1);
        });

        it('counts a workout that was cut short and one that was not on the plan', () =>
        {
            expect(streakOf([completion(1, 'Push', monday, CompletionStatus.PARTIAL), completion(2, 'Pull', tuesday), completion(99, 'Core', today)])).toBe(3);
        });

        it('counts a day on which something other than the planned workout was trained', () =>
        {
            // Tuesday was pull day, and legs were trained instead: that is still a day of training, and Monday's run goes on through it.
            expect(streakOf([completion(1, 'Push', monday), completion(3, 'Legs', tuesday)])).toBe(2);
            // The same on a day whose planned workout was skipped outright.
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday, CompletionStatus.SKIPPED), completion(3, 'Legs', tuesday, CompletionStatus.PARTIAL)])).toBe(2);
        });

        it('is not ended by a workout that was abandoned on a rest day', () =>
        {
            // Nothing was planned for Sunday, so nothing could be missed on it.
            expect(streakOf([completion(4, 'Upper', lastFriday), completion(99, 'Core', sunday, CompletionStatus.SKIPPED), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)])).toBe(3);
        });

        it('ends today when today\'s planned workout was skipped and nothing else was trained', () =>
        {
            const thursday = sunday.plusDays(4);
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday), completion(3, 'Legs', thursday, CompletionStatus.SKIPPED)], plan, thursday)).toBe(0);
        });

        it('is not ended by a planned workout that was done on another day of the week', () =>
        {
            const friday = sunday.plusDays(5);
            // Thursday's legs were done on Wednesday, so nothing was missed when Thursday went by without a workout.
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday), completion(3, 'Legs', today)], plan, friday)).toBe(3);
            // Done the week before, they were not this week's legs.
            expect(streakOf([completion(3, 'Legs', sunday.minusDays(1)), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)], plan, friday)).toBe(0);
        });

        it('comes back when a missed workout is made up later in the week', () =>
        {
            const friday = sunday.plusDays(5);
            const upToFriday = [completion(1, 'Push', monday), completion(2, 'Pull', tuesday), completion(4, 'Upper', friday)];
            // Thursday's legs are missing, so the run starts again on Friday.
            expect(streakOf(upToFriday, plan, friday)).toBe(1);
            expect(streakOf([...upToFriday, completion(3, 'Legs', friday.plusDays(1))], plan, friday.plusDays(1))).toBe(4);
        });

        it('is not ended by skipping a workout that was already done this week', () =>
        {
            const thursday = sunday.plusDays(4);
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday), completion(3, 'Legs', today), completion(3, 'Legs', thursday, CompletionStatus.SKIPPED)], plan, thursday)).toBe(3);
        });

        it('pairs a workout with its own day before another one', () =>
        {
            // Push is planned for Monday and Thursday and was done on Thursday only. That was Thursday's push, so Monday's was missed and Sunday's extra workout is not part of the run.
            const twice = plan.copy({ days: [[], [push], [], [], [push], [], []] });
            expect(streakOf([completion(99, 'Core', sunday), completion(1, 'Push', sunday.plusDays(4))], twice, sunday.plusDays(5))).toBe(1);
        });

        it('is not broken by today\'s workout still being open', () =>
        {
            const thursday = sunday.plusDays(4);
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday)], plan, thursday)).toBe(2);
            // By Friday the missed Thursday has ended it.
            expect(streakOf([completion(1, 'Push', monday), completion(2, 'Pull', tuesday)], plan, thursday.plusDays(1))).toBe(0);
        });

        it('does not reach back before the schedule began', () =>
        {
            const fresh = plan.copy({ startDate: monday });
            expect(streakOf([completion(99, 'Core', sunday), completion(1, 'Push', monday), completion(2, 'Pull', tuesday)], fresh)).toBe(2);
        });

        it('is zero before anything was trained', () =>
        {
            expect(streakOf([])).toBe(0);
            expect(WeekSummaries.summarise(plan, [], today).streak).toBe(0);
        });
    });

    it('has something to show once there is a plan or a workout', () =>
    {
        expect(WeekSummaries.hasContent(WeekSummaries.EMPTY_WEEK)).toBe(false);
        expect(WeekSummaries.hasContent(WeekSummaries.summarise(plan, [], today))).toBe(true);
        expect(WeekSummaries.hasContent(WeekSummaries.summarise(null, [completion(1, 'Push', monday)], today))).toBe(true);
        expect(WeekSummaries.hasContent(WeekSummaries.summarise(null, [completion(1, 'Push', sunday.minusDays(3))], today))).toBe(false);
    });
});

describe('Time insights', () =>
{
    const push = routine(1, 'Push');

    // Finished push workouts, one a day going back from today, with these lengths.
    function pushWorkouts(...durations : number[]) : WorkoutCompletion[]
    {
        return durations.map((seconds, index) => completion(1, 'Push', today.minusDays(index), CompletionStatus.COMPLETED, seconds));
    }

    it('finds the middle value', () =>
    {
        expect(TimeInsights.median([])).toBeNull();
        expect(TimeInsights.median([5])).toBe(5);
        expect(TimeInsights.median([3, 1, 2])).toBe(2);
        expect(TimeInsights.median([4, 1, 3, 2])).toBe(2.5);
    });

    it('takes a routine\'s usual length from its five latest finished workouts', () =>
    {
        // The one very long day does not move the answer, and the sixth workout back is too old to count.
        expect(TimeInsights.usualDuration(push, pushWorkouts(3000, 3100, 2900, 5000, 3050, 1000))).toEqual({ seconds: 3050, samples: 5 });
        expect(TimeInsights.usualDuration(push, pushWorkouts(2880))).toEqual({ seconds: 2880, samples: 1 });
        expect(TimeInsights.usualDuration(push, pushWorkouts(3000, 3300))).toEqual({ seconds: 3150, samples: 2 });
    });

    it('ignores workouts that were cut short, skipped, untimed or another routine\'s', () =>
    {
        const others = [
            completion(1, 'Push', today.minusDays(1), CompletionStatus.PARTIAL, 600),
            completion(1, 'Push', today.minusDays(2), CompletionStatus.SKIPPED),
            completion(1, 'Push', today.minusDays(3)),
            completion(2, 'Pull', today.minusDays(4), CompletionStatus.COMPLETED, 9000)
        ];
        expect(TimeInsights.usualDuration(push, others)).toBeNull();
        expect(TimeInsights.usualDuration(push, [...others, ...pushWorkouts(2400)])).toEqual({ seconds: 2400, samples: 1 });
    });

    it('matches history by name once its routine id is gone', () =>
    {
        const orphaned = [completion(null, 'push', today, CompletionStatus.COMPLETED, 1800), completion(null, 'Pull', today, CompletionStatus.COMPLETED, 900)];
        expect(TimeInsights.usualDuration(push, orphaned)).toEqual({ seconds: 1800, samples: 1 });
    });

    it('words an estimate to the nearest five minutes once it is long enough', () =>
    {
        expect(TimeInsights.aboutDuration(3050)).toBe('about 50 min');
        expect(TimeInsights.aboutDuration(1100)).toBe('about 18 min');
        expect(TimeInsights.aboutDuration(600)).toBe('about 10 min');
        expect(TimeInsights.aboutDuration(3700)).toBe('about 1 h');
        expect(TimeInsights.aboutDuration(4000)).toBe('about 1 h 5 min');
    });

    it('reports a single timed workout as what it was, not as a habit', () =>
    {
        expect(TimeInsights.usualLabel({ seconds: 3050, samples: 5 })).toBe('Usually about 50 min');
        expect(TimeInsights.usualLabel({ seconds: 2880, samples: 1 })).toBe('Last time 48 min');
    });

    it('totals training time per week, keeping empty weeks', () =>
    {
        const weeks = TimeInsights.weeklyTraining([
            completion(1, 'Push', sunday.minusDays(6), CompletionStatus.COMPLETED, 3000),
            completion(1, 'Push', sunday.plusDays(1), CompletionStatus.COMPLETED, 3000),
            completion(2, 'Pull', sunday.plusDays(2), CompletionStatus.PARTIAL, 1200),
            completion(3, 'Legs', sunday.plusDays(2)),
            completion(1, 'Push', sunday.minusWeeks(5), CompletionStatus.COMPLETED, 999)
        ], today, 3);
        expect(weeks).toEqual([
            { weekStart: sunday.minusWeeks(2), seconds: 0, workouts: 0 },
            { weekStart: sunday.minusWeeks(1), seconds: 3000, workouts: 1 },
            { weekStart: sunday, seconds: 4200, workouts: 2 }
        ]);
        expect(TimeInsights.weeklyTraining([], today)).toHaveLength(TimeInsights.INSIGHT_WEEKS);
    });

    it('lists each routine\'s finished workouts oldest first, the latest trained routine first', () =>
    {
        const times = TimeInsights.routineTimes([
            completion(2, 'Pull', today.minusDays(5), CompletionStatus.COMPLETED, 2000),
            ...pushWorkouts(3000, 3300),
            completion(1, 'Push', today.minusDays(2), CompletionStatus.PARTIAL, 100),
            completion(null, 'Old plan', today.minusDays(9), CompletionStatus.COMPLETED, 1500)
        ]);
        expect(times.map((time) => [time.key, time.name, time.lastSeconds, time.usual.seconds])).toEqual([
            ['id:1', 'Push', 3000, 3150],
            ['id:2', 'Pull', 2000, 2000],
            ['name:old plan', 'Old plan', 1500, 1500]
        ]);
        expect(times[0].workouts).toEqual([{ date: today.minusDays(1), seconds: 3300 }, { date: today, seconds: 3000 }]);
        expect(TimeInsights.routineTimes([completion(1, 'Push', today)])).toEqual([]);
    });

    it('uses the name a routine was last logged under', () =>
    {
        const renamed = [completion(1, 'Push Day', today, CompletionStatus.COMPLETED, 3000), completion(1, 'Push', today.minusDays(7), CompletionStatus.COMPLETED, 2800)];
        expect(TimeInsights.routineTimes(renamed).map((time) => time.name)).toEqual(['Push Day']);
    });

    it('adds up sets per muscle group for this week and last', () =>
    {
        const { CHEST, TRICEPS, QUADS, BACK } = MuscleGroup;
        const rows = TimeInsights.weeklyMuscleSets([
            { date: sunday.plusDays(1), groups: [CHEST, TRICEPS], sets: 4 },
            { date: sunday.plusDays(2), groups: [CHEST], sets: 3 },
            { date: sunday.minusDays(1), groups: [QUADS], sets: 5 },
            { date: sunday.minusDays(7), groups: [TRICEPS], sets: 2 },
            // Two weeks back is outside the comparison.
            { date: sunday.minusDays(8), groups: [BACK], sets: 9 },
            { date: sunday.plusDays(1), groups: [], sets: 6 }
        ], today);
        expect(rows).toEqual([
            { group: CHEST, thisWeek: 7, lastWeek: 0 },
            { group: TRICEPS, thisWeek: 4, lastWeek: 2 },
            { group: QUADS, thisWeek: 0, lastWeek: 5 }
        ]);
        expect(TimeInsights.muscleWindow(today)).toEqual({ from: sunday.minusWeeks(1), to: sunday.plusDays(6) });
    });
});

describe('Typed time of day', () =>
{
    it('splits a moment into 12-hour fields', () =>
    {
        expect(clockFields(new Date(2026, 9, 4, 18, 5).getTime())).toEqual({ hour: '6', minute: '05', pm: true });
        expect(clockFields(new Date(2026, 9, 4, 0, 7).getTime())).toEqual({ hour: '12', minute: '07', pm: false });
        expect(clockFields(new Date(2026, 9, 4, 12, 0).getTime())).toEqual({ hour: '12', minute: '00', pm: true });
        expect(clockFields(new Date(2026, 9, 4, 9, 30).getTime())).toEqual({ hour: '9', minute: '30', pm: false });
    });

    it('reads the fields back on the 24-hour clock', () =>
    {
        expect(clockTime({ hour: '6', minute: '05', pm: true })).toEqual({ hour: 18, minute: 5 });
        expect(clockTime({ hour: '12', minute: '', pm: false })).toEqual({ hour: 0, minute: 0 });
        expect(clockTime({ hour: '12', minute: '30', pm: true })).toEqual({ hour: 12, minute: 30 });
        expect(clockTime({ hour: ' 9 ', minute: ' 5 ', pm: false })).toEqual({ hour: 9, minute: 5 });
        expect(clockTime({ hour: '11', minute: '59', pm: true })).toEqual({ hour: 23, minute: 59 });
    });

    it('rejects a time that is not on the clock', () =>
    {
        for (const [hour, minute] of [['0', '00'], ['13', '00'], ['', '30'], ['x', '00'], ['6', '60'], ['6', '-1'], ['6', 'ab'], ['6.5', '00']])
        {
            expect(clockTime({ hour, minute, pm: true })).toBeNull();
        }
    });

    it('round-trips every minute of a day', () =>
    {
        const midnight = new Date(2026, 9, 4, 0, 0).getTime();
        for (let minutes = 0; minutes < 24 * 60; minutes += 7)
        {
            expect(clockTime(clockFields(midnight + minutes * 60_000))).toEqual({ hour: Math.trunc(minutes / 60), minute: minutes % 60 });
        }
    });
});

describe('Correcting when a workout ended', () =>
{
    // Started at 6:02 PM and marked finished at 6:47 PM with 40 minutes on the clock: five minutes were spent away from it.
    const duration = 40 * 60;
    const finished = at(45 * 60);
    const later = at(4 * 3600);

    it('trims the length to fit when the end moves earlier', () =>
    {
        expect(movedEnd(START, duration, finished, 18, 32, later)).toEqual({ completedAt: at(30 * 60), durationSeconds: 30 * 60 });
    });

    it('takes what is cut off from the time away first', () =>
    {
        expect(movedEnd(START, duration, finished, 18, 45, later)).toEqual({ completedAt: at(43 * 60), durationSeconds: duration });
    });

    it('adds the difference when the end moves later', () =>
    {
        expect(movedEnd(START, duration, finished, 19, 2, later)).toEqual({ completedAt: at(60 * 60), durationSeconds: 55 * 60 });
    });

    it('leaves the workout as it was when the same time is chosen', () =>
    {
        expect(movedEnd(START, duration, finished, 18, 47, later)).toEqual({ completedAt: finished, durationSeconds: duration });
    });

    it('refuses an end before the start or still in the future', () =>
    {
        expect(movedEnd(START, duration, finished, 17, 0, later)).toBeNull();
        expect(movedEnd(START, duration, finished, 18, 1, later)).toBeNull();
        expect(movedEnd(START, duration, finished, 19, 2, at(50 * 60))).toBeNull();
    });

    it('reads a time past midnight as the next day, up to the end already recorded', () =>
    {
        const lateStart = new Date(2026, 9, 4, 23, 30, 0).getTime();
        const recordedEnd = lateStart + 70 * 60_000;
        const morning = lateStart + 9 * 3_600_000;
        expect(movedEnd(lateStart, 4000, recordedEnd, 0, 20, morning)).toEqual({ completedAt: lateStart + 50 * 60_000, durationSeconds: 3000 });
        // 12:50 AM is after the recorded end, so it cannot be told apart from a slip for 12:50 PM the day before.
        expect(movedEnd(lateStart, 4000, recordedEnd, 0, 50, morning)).toBeNull();
    });

    it('cannot move the end of a workout that was not timed', () =>
    {
        expect(movedEnd(null, null, finished, 18, 30, later)).toBeNull();
        expect(movedEnd(START, null, finished, 18, 30, later)).toBeNull();
    });
});

describe('Span of a workout that was never marked finished', () =>
{
    it('runs from the first exercise being started to the last set', () =>
    {
        const span = loggedSpan([
            { startedAt: at(0), sets: [doneAt(60), doneAt(200)] },
            { startedAt: at(260), sets: [doneAt(500), new ExerciseSet(10, 0, '', true)] }
        ]);
        expect(span).toEqual({ startedAt: at(0), completedAt: at(500), durationSeconds: 500 });
    });

    it('falls back to the first set where the start was not kept', () =>
    {
        expect(loggedSpan([{ startedAt: null, sets: [doneAt(90), doneAt(30)] }])).toEqual({ startedAt: at(30), completedAt: at(90), durationSeconds: 60 });
    });

    it('is unknown when no set carries a time', () =>
    {
        expect(loggedSpan([])).toBeNull();
        expect(loggedSpan([{ startedAt: at(0), sets: [doneAt(null)] }])).toBeNull();
        expect(loggedSpan([{ startedAt: null, sets: [new ExerciseSet(10, 0, '', true, at(40))] }])).toBeNull();
    });
});

describe('Rest in a superset', () =>
{
    it('runs from the other exercise\'s set, not from this exercise\'s previous one', () =>
    {
        const sets = [doneAt(0), doneAt(200), doneAt(400)];
        expect(restsBefore(ExerciseMetric.REPS, sets)).toEqual([null, 200, 200]);
        // The partner exercise's sets were done at 120 s and 330 s, so the real rests were 80 s and 70 s.
        expect(restsBefore(ExerciseMetric.REPS, sets, [at(120), at(330)])).toEqual([null, 80, 70]);
        expect(averageRest(ExerciseMetric.REPS, sets, [at(120), at(330)])).toBe(75);
    });

    it('ignores sets of other exercises done outside the gap', () =>
    {
        const sets = [doneAt(100), doneAt(300)];
        expect(restsBefore(ExerciseMetric.REPS, sets, [at(50), at(100), at(300), at(900)])).toEqual([null, 200]);
        // With several in the gap, the rest runs from the latest of them.
        expect(restsBefore(ExerciseMetric.REPS, sets, [at(150), at(240)])).toEqual([null, 60]);
    });
});

describe('Everyday durations', () =>
{
    it('reads to the minute, growing to hours', () =>
    {
        expect(Formatters.longDuration(0)).toBe('0 min');
        expect(Formatters.longDuration(20)).toBe('1 min');
        expect(Formatters.longDuration(2700)).toBe('45 min');
        expect(Formatters.longDuration(3600)).toBe('1 h');
        expect(Formatters.longDuration(3900)).toBe('1 h 5 min');
        expect(Formatters.longDuration(7200)).toBe('2 h');
        expect(Formatters.longDuration(-5)).toBe('0 min');
    });
});
