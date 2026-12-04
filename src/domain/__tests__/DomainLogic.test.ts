import * as DayStatus from '../logic/DayStatus';
import { DayState } from '../logic/DayStatus';
import * as Formatters from '../logic/Formatters';
import { formatFixed, parseDoubleOrNull, parseIntOrNull } from '../logic/NumberFormat';
import * as PostWorkoutDefaults from '../logic/PostWorkoutDefaults';
import * as ProgressStats from '../logic/ProgressStats';
import * as UnitConversion from '../logic/UnitConversion';
import { Exercise, ExerciseSet, RepRange } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { Routine, RoutineSlot } from '../model/Routine';
import { DayIndex, Schedule } from '../model/Schedule';
import { ProgressEntry, WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../model/Units';

const today : LocalDate = LocalDate.of(2026, 10, 4);

function routine(id : number, name : string) : Routine
{
    return new Routine({ id, name, slots: [RoutineSlot.single(Exercise.uniform({ name: 'Squat', sets: 3, value: 5, weight: 100 }))] });
}

function completion(routineId : number | null, name : string, status : CompletionStatus, date : LocalDate = today) : WorkoutCompletion
{
    return new WorkoutCompletion({ date, scheduleId: null, routineId, routineName: name, status, completedAt: 0 });
}

function entry(sets : ExerciseSet[], unit : WeightUnit = WeightUnit.LBS, metric : ExerciseMetric = ExerciseMetric.REPS) : ProgressEntry
{
    return new ProgressEntry({
        exerciseId: 1,
        routineId: null,
        scheduleId: null,
        date: today,
        completedAt: 0,
        metric,
        weightUnit: unit,
        distanceUnit: DistanceUnit.METERS,
        sets
    });
}

describe('DayStatus', () =>
{
    it('shows a partial submission as partial', () =>
    {
        const state = DayStatus.resolve(today, [routine(1, 'Push')], [completion(1, 'Push', CompletionStatus.PARTIAL)], today, true);
        expect(state).toBe(DayState.PARTIAL);
    });

    it('shows a skipped submission as skipped', () =>
    {
        const state = DayStatus.resolve(today, [routine(1, 'Push')], [completion(1, 'Push', CompletionStatus.SKIPPED)], today, true);
        expect(state).toBe(DayState.SKIPPED);
    });

    it('is completed when all routines are completed', () =>
    {
        const completions = [completion(1, 'Push', CompletionStatus.COMPLETED), completion(2, 'Pull', CompletionStatus.COMPLETED)];
        expect(DayStatus.resolve(today, [routine(1, 'Push'), routine(2, 'Pull')], completions, today, true)).toBe(DayState.COMPLETED);
    });

    it('is partial when only some routines are completed', () =>
    {
        const completions = [completion(1, 'Push', CompletionStatus.COMPLETED)];
        expect(DayStatus.resolve(today, [routine(1, 'Push'), routine(2, 'Pull')], completions, today, true)).toBe(DayState.PARTIAL);
    });

    it('treats a missed past day inside the range as skipped', () =>
    {
        expect(DayStatus.resolve(today.minusDays(1), [routine(1, 'Push')], [], today, true)).toBe(DayState.SKIPPED);
    });

    it('treats a missed past day outside the range as not done', () =>
    {
        expect(DayStatus.resolve(today.minusDays(1), [routine(1, 'Push')], [], today, false)).toBe(DayState.NOT_DONE);
    });

    it('treats a future scheduled day as upcoming', () =>
    {
        expect(DayStatus.resolve(today.plusDays(1), [routine(1, 'Push')], [], today, true)).toBe(DayState.UPCOMING);
    });

    it('treats today with nothing logged as not done', () =>
    {
        expect(DayStatus.resolve(today, [routine(1, 'Push')], [], today, true)).toBe(DayState.NOT_DONE);
    });

    it('aggregates an unscheduled day from its completions', () =>
    {
        const completions = [completion(null, 'Ad hoc', CompletionStatus.COMPLETED)];
        expect(DayStatus.resolve(today, [], completions, today, false)).toBe(DayState.COMPLETED);
    });

    it('treats an empty unscheduled day as rest', () =>
    {
        expect(DayStatus.resolve(today, [], [], today, false)).toBe(DayState.REST);
    });

    it('matches completions by id before name', () =>
    {
        const completions = [completion(99, 'Push', CompletionStatus.SKIPPED), completion(1, 'Renamed', CompletionStatus.COMPLETED)];
        expect(DayStatus.statusFor(routine(1, 'Push'), completions)).toBe(CompletionStatus.COMPLETED);
    });

    it('falls back to a case-insensitive name when the routine id is missing', () =>
    {
        const completions = [completion(null, 'push', CompletionStatus.PARTIAL)];
        expect(DayStatus.statusFor(routine(1, 'Push'), completions)).toBe(CompletionStatus.PARTIAL);
    });

    it('keeps a partly skipped today as not done until the day passes', () =>
    {
        const completions = [completion(1, 'Push', CompletionStatus.SKIPPED)];
        expect(DayStatus.resolve(today, [routine(1, 'Push'), routine(2, 'Pull')], completions, today, true)).toBe(DayState.NOT_DONE);
        expect(DayStatus.resolve(today.minusDays(1), [routine(1, 'Push'), routine(2, 'Pull')], completions, today, true)).toBe(DayState.SKIPPED);
    });
});

describe('UnitConversion', () =>
{
    it('snaps weights to half steps', () =>
    {
        expect(UnitConversion.snapWeightToHalf(102.3)).toBe(102.5);
        expect(UnitConversion.snapWeightToHalf(102.2)).toBe(102.0);
        expect(UnitConversion.snapWeightToHalf(Number.NaN)).toBe(0);
        expect(UnitConversion.snapWeightToHalf(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('converts pounds to kilograms and back on the half grid', () =>
    {
        const kg = UnitConversion.convertWeight(135, WeightUnit.LBS, WeightUnit.KG);
        expect(kg).toBe(61);
        expect(UnitConversion.convertWeight(kg, WeightUnit.KG, WeightUnit.LBS)).toBe(134.5);
    });

    it('converts distance through metres', () =>
    {
        expect(UnitConversion.convertDistance(100, DistanceUnit.METERS, DistanceUnit.YARDS)).toBe(109.4);
        expect(UnitConversion.convertDistance(100, DistanceUnit.METERS, DistanceUnit.FEET)).toBe(328.1);
        expect(UnitConversion.convertDistance(100, DistanceUnit.METERS, DistanceUnit.METERS)).toBe(100);
    });

    it('matches the bar weight to the unit', () =>
    {
        expect(WeightUnit.LBS.barWeight).toBe(45);
        expect(WeightUnit.KG.barWeight).toBe(20);
        expect(WeightUnit.LBS.perSide(135)).toBe(45);
        expect(WeightUnit.LBS.perSide(30)).toBe(0);
        expect(WeightUnit.KG.totalFromPerSide(20)).toBe(60);
        expect(WeightUnit.LBS.totalFromPerSide(-5)).toBe(45);
    });

    it('cycles distance units and falls back on unknown keys', () =>
    {
        expect(DistanceUnit.METERS.next()).toBe(DistanceUnit.YARDS);
        expect(DistanceUnit.FEET.next()).toBe(DistanceUnit.METERS);
        expect(DistanceUnit.fromKey('furlong')).toBe(DistanceUnit.METERS);
        expect(WeightUnit.fromKey(null)).toBe(WeightUnit.LBS);
        expect(ExerciseMetric.fromKey('time')).toBe(ExerciseMetric.TIME);
        expect(ExerciseMetric.fromKey('swim')).toBe(ExerciseMetric.REPS);
        expect(CompletionStatus.fromKey('nope')).toBeNull();
    });
});

describe('ProgressStats', () =>
{
    it('ignores skipped sets for records', () =>
    {
        const logged = entry([new ExerciseSet(10, 100), new ExerciseSet(10, 500, '', true)]);
        expect(ProgressStats.maxWeight(logged)).toBe(100);
        expect(ProgressStats.totalValue(logged)).toBe(10);
        expect(ProgressStats.performedSetCount(logged)).toBe(1);
        expect(ProgressStats.totalVolume(logged)).toBe(1000);
    });

    it('estimates one-rep max with Epley', () =>
    {
        expect(ProgressStats.epleyOneRepMax(new ExerciseSet(1, 100))).toBe(100);
        expect(ProgressStats.epleyOneRepMax(new ExerciseSet(10, 100))).toBeCloseTo(133.33, 2);
        expect(ProgressStats.epleyOneRepMax(new ExerciseSet(10, 0))).toBe(0);
    });

    it('normalises entries logged in other units', () =>
    {
        const normalised = ProgressStats.normalise([entry([new ExerciseSet(5, 50)], WeightUnit.KG)], WeightUnit.LBS, DistanceUnit.METERS);
        expect(normalised).toHaveLength(1);
        expect(normalised[0].weightUnit).toBe(WeightUnit.LBS);
        expect(normalised[0].sets[0].weight).toBe(110);
    });

    it('uses 1-2-5 grid steps', () =>
    {
        expect(ProgressStats.niceInterval(12.5)).toBe(5);
        expect(ProgressStats.niceInterval(0.8)).toBeCloseTo(0.2, 9);
        expect(ProgressStats.niceInterval(100)).toBe(20);
        expect(ProgressStats.niceInterval(0)).toBe(1);
    });

    it('pads axis bounds without crossing', () =>
    {
        const [low, high] = ProgressStats.axisBounds([100, 100], 5);
        expect(low).toBeLessThan(100);
        expect(high).toBeGreaterThan(100);
        expect(low).toBeGreaterThanOrEqual(0);
    });

    it('handles a zero baseline in percent change', () =>
    {
        expect(ProgressStats.percentChange(0, 50)).toBeNull();
        expect(ProgressStats.percentChange(100, 150)).toBe(50);
        expect(ProgressStats.percentChange(100, 75)).toBe(-25);
    });

    it('grows the label stride with the point count', () =>
    {
        expect(ProgressStats.labelStride(5)).toBe(1);
        expect(ProgressStats.labelStride(10)).toBe(2);
        expect(ProgressStats.labelStride(20)).toBe(4);
        expect(ProgressStats.labelStride(60)).toBe(10);
    });
});

describe('PostWorkoutDefaults', () =>
{
    function input(skipped : boolean, performedValue : number | null, performedWeight : number | null, defaultWeightUnit : WeightUnit = WeightUnit.LBS) : PostWorkoutDefaults.PostWorkoutSetInput
    {
        return {
            skipped,
            defaultValue: 8,
            defaultDistanceUnit: DistanceUnit.METERS,
            defaultWeight: 100,
            defaultWeightUnit,
            note: 'warmup',
            performedValue,
            performedWeight
        };
    }

    it('carries a performed set forward as the next default', () =>
    {
        const [set] = PostWorkoutDefaults.build(ExerciseMetric.REPS, [input(false, 10, 110)], DistanceUnit.METERS, WeightUnit.LBS);
        expect(set.value).toBe(10);
        expect(set.weight).toBe(110);
        expect(set.note).toBe('warmup');
    });

    it('keeps the stored default for a skipped set', () =>
    {
        const [set] = PostWorkoutDefaults.build(ExerciseMetric.REPS, [input(true, null, null)], DistanceUnit.METERS, WeightUnit.LBS);
        expect(set.value).toBe(8);
        expect(set.weight).toBe(100);
    });

    it('converts a skipped default into the display unit', () =>
    {
        const [set] = PostWorkoutDefaults.build(ExerciseMetric.REPS, [input(true, null, null)], DistanceUnit.METERS, WeightUnit.KG);
        expect(set.weight).toBe(45.5);
    });

    it('carries a timed set duration forward', () =>
    {
        const [set] = PostWorkoutDefaults.build(ExerciseMetric.TIME, [input(false, 60, 0)], DistanceUnit.METERS, WeightUnit.LBS);
        expect(set.value).toBe(60);
    });

    it('snaps a performed weight to half steps', () =>
    {
        const [set] = PostWorkoutDefaults.build(ExerciseMetric.REPS, [input(false, 10, 102.3)], DistanceUnit.METERS, WeightUnit.LBS);
        expect(set.weight).toBe(102.5);
    });
});

describe('Formatters', () =>
{
    it('formats numbers like the JVM', () =>
    {
        expect(Formatters.number(135)).toBe('135');
        expect(Formatters.number(102.5)).toBe('102.5');
        expect(Formatters.number(0.15)).toBe('0.2');
        expect(Formatters.number(109.44)).toBe('109.4');
        expect(formatFixed(0.125, 2)).toBe('0.13');
        expect(formatFixed(9.995, 2)).toBe('10.00');
        expect(formatFixed(-1.25, 1)).toBe('-1.3');
        expect(formatFixed(3, 2)).toBe('3.00');
        expect(Formatters.compactNumber(1250)).toBe('1.3k');
        expect(Formatters.compactNumber(980)).toBe('980');
    });

    it('formats metric values', () =>
    {
        expect(Formatters.metricValue(ExerciseMetric.REPS, 9.6)).toBe('10');
        expect(Formatters.metricValue(ExerciseMetric.TIME, 45)).toBe('45s');
        expect(Formatters.metricValue(ExerciseMetric.TIME, 90)).toBe('1:30');
        expect(Formatters.metricValue(ExerciseMetric.DISTANCE, 1500, DistanceUnit.METERS)).toBe('1.50 km');
        expect(Formatters.metricValue(ExerciseMetric.DISTANCE, 400, DistanceUnit.METERS)).toBe('400 m');
        expect(Formatters.metricValue(ExerciseMetric.DISTANCE, 1500, DistanceUnit.YARDS)).toBe('1500 yd');
        expect(Formatters.metricUnitLabel(ExerciseMetric.TIME, DistanceUnit.FEET)).toBe('sec');
        expect(Formatters.metricUnitLabel(ExerciseMetric.DISTANCE, DistanceUnit.FEET)).toBe('ft');
    });

    it('formats durations and rest labels', () =>
    {
        expect(Formatters.duration(-4)).toBe('0s');
        expect(Formatters.clock(5)).toBe('0:05');
        expect(Formatters.clock(605)).toBe('10:05');
        expect(Formatters.restLabel(0)).toBe('Off');
        expect(Formatters.restLabel(45)).toBe('45s');
        expect(Formatters.restLabel(60)).toBe('1m');
        expect(Formatters.restLabel(90)).toBe('1m 30s');
    });

    it('summarises uniform and varied sets', () =>
    {
        const bench = Exercise.uniform({ name: 'Bench', sets: 3, value: 10, weight: 135 });
        expect(Formatters.setsSummary(bench)).toBe('3 sets × 10 · 135 lbs');
        const pyramid = bench.copy({ uniformSets: false, sets: [new ExerciseSet(12, 95), new ExerciseSet(10, 115), new ExerciseSet(8, 135)] });
        expect(Formatters.setsSummary(pyramid)).toBe('3 sets · 8–12 · 95–135 lbs');
        const bodyweight = bench.copy({ uniformSets: false, sets: [new ExerciseSet(12, 0), new ExerciseSet(10, 0)] });
        expect(Formatters.setsSummary(bodyweight)).toBe('2 sets · 10–12');
        expect(Formatters.setsSummary(bench.copy({ sets: [] }))).toBe('0 sets');
    });

    it('formats a suggested rep range', () =>
    {
        expect(Formatters.repRange(new RepRange(8, 12))).toBe('8–12 reps');
        expect(Formatters.repRange(new RepRange(5, 5))).toBe('5 reps');
        expect(Formatters.repRange(new RepRange(1, 1))).toBe('1 rep');
    });

    it('summarises performed sets', () =>
    {
        const sets = [new ExerciseSet(10, 100), new ExerciseSet(8, 110), new ExerciseSet(5, 0, '', true)];
        expect(Formatters.performedSummary(ExerciseMetric.REPS, sets, WeightUnit.LBS, DistanceUnit.METERS)).toBe('10 × 100 · 8 × 110');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, [new ExerciseSet(10, 100), new ExerciseSet(10, 100)], WeightUnit.KG, DistanceUnit.METERS)).toBe('2 sets × 10 · 100 kg');
        expect(Formatters.performedSummary(ExerciseMetric.REPS, [new ExerciseSet(1, 1, '', true)], WeightUnit.KG, DistanceUnit.METERS)).toBe('No sets performed');
    });

    it('formats dates and relative days', () =>
    {
        const date = LocalDate.of(2026, 12, 4);
        expect(Formatters.shortDate(date)).toBe('Dec 4');
        expect(Formatters.longDate(date)).toBe('Friday, Dec 4');
        expect(Formatters.monthYear(date)).toBe('December 2026');
        expect(Formatters.fullDate(date)).toBe('Dec 4, 2026');
        expect(Formatters.relativeDay(date, date)).toBe('Today');
        expect(Formatters.relativeDay(date.minusDays(1), date)).toBe('Yesterday');
        expect(Formatters.relativeDay(date.minusDays(3), date)).toBe('3 days ago');
        expect(Formatters.relativeDay(date.minusDays(15), date)).toBe('2 wk ago');
        expect(Formatters.relativeDay(date.minusDays(65), date)).toBe('2 mo ago');
        expect(Formatters.relativeDay(date.minusDays(400), date)).toBe('Oct 30');
        expect(Formatters.relativeDay(date.plusDays(2), date)).toBe('Dec 6');
        expect(Formatters.signedPercent(12)).toBe('+12%');
        expect(Formatters.signedPercent(-7)).toBe('-7%');
        expect(Formatters.count(1, 'exercise')).toBe('1 exercise');
        expect(Formatters.count(3, 'exercise')).toBe('3 exercises');
    });

    it('parses numbers like Kotlin', () =>
    {
        expect(parseIntOrNull('12')).toBe(12);
        expect(parseIntOrNull('12.5')).toBeNull();
        expect(parseIntOrNull('')).toBeNull();
        expect(parseDoubleOrNull('12.')).toBe(12);
        expect(parseDoubleOrNull('.5')).toBe(0.5);
        expect(parseDoubleOrNull('')).toBeNull();
        expect(parseDoubleOrNull('1.2.3')).toBeNull();
    });
});

describe('Models', () =>
{
    it('does date arithmetic like java.time', () =>
    {
        const date = LocalDate.parse('2024-01-31');
        expect(date.plusMonths(1).toString()).toBe('2024-02-29');
        expect(date.plusMonths(13).toString()).toBe('2025-02-28');
        expect(date.minusMonths(2).toString()).toBe('2023-11-30');
        expect(LocalDate.of(2026, 12, 4).dayOfWeekIso).toBe(5);
        expect(DayIndex.of(LocalDate.of(2026, 12, 6))).toBe(0);
        expect(DayIndex.of(LocalDate.of(2026, 12, 5))).toBe(6);
        expect(DayIndex.daysUntil(LocalDate.of(2026, 12, 4), 1)).toBe(3);
        expect(LocalDate.tryParse('2026-02-30')).toBeNull();
        expect(LocalDate.tryParse('garbage')).toBeNull();
        expect(LocalDate.ofEpochDay(0).toString()).toBe('1970-01-01');
        expect(LocalDate.parse('1969-12-31').toEpochDay()).toBe(-1);
        expect(LocalDate.fromEpochMillis(new Date(2026, 11, 4, 23, 30).getTime()).toString()).toBe('2026-12-04');
    });

    it('computes routine aggregates from primaries', () =>
    {
        const heavy = Exercise.uniform({ name: 'Bench', sets: 4, value: 8, weight: 135 });
        const light = Exercise.uniform({ name: 'Fly', sets: 2, value: 15, weight: 20 });
        const slot = new RoutineSlot([light, heavy], 1);
        const built = new Routine({ name: 'Push', slots: [slot, RoutineSlot.single(light)] });
        expect(slot.primary).toBe(heavy);
        expect(slot.alternatives).toEqual([light]);
        expect(built.exerciseCount).toBe(2);
        expect(built.totalSets).toBe(6);
        expect(built.totalVolume).toBe(4 * 8 * 135 + 2 * 15 * 20);
        expect(new RoutineSlot([light], 9).safePreferredIndex).toBe(0);
        expect(() => new RoutineSlot([])).toThrow();
        expect(() => new RoutineSlot([light, light, light, light, light, light])).toThrow();
    });

    it('only accepts whole, ordered rep ranges starting at one', () =>
    {
        expect(RepRange.of(8, 12)).toEqual(new RepRange(8, 12));
        expect(RepRange.of(6, 6)?.isSingle).toBe(true);
        expect(RepRange.of(null, 12)).toBeNull();
        expect(RepRange.of(8, undefined)).toBeNull();
        expect(RepRange.of(0, 5)).toBeNull();
        expect(RepRange.of(12, 8)).toBeNull();
        expect(RepRange.of(8.5, 12)).toBeNull();
    });

    it('carries a rep range through copies and only suggests it for rep work', () =>
    {
        const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30, repRange: new RepRange(8, 12) });
        expect(curl.repRange).toEqual(new RepRange(8, 12));
        expect(curl.copy({ name: 'Hammer curl' }).repRange).toEqual(new RepRange(8, 12));
        expect(curl.copy({ repRange: null }).repRange).toBeNull();
        expect(curl.suggestedRepRange).toEqual(new RepRange(8, 12));
        expect(curl.copy({ metric: ExerciseMetric.TIME }).suggestedRepRange).toBeNull();
        expect(new Exercise({ name: 'Plain' }).repRange).toBeNull();
    });

    it('bounds schedule coverage inclusively', () =>
    {
        const schedule = new Schedule({ name: 'Block', startDate: LocalDate.of(2026, 1, 1), endDate: LocalDate.of(2026, 1, 31) });
        expect(schedule.covers(LocalDate.of(2025, 12, 31))).toBe(false);
        expect(schedule.covers(LocalDate.of(2026, 1, 31))).toBe(true);
        expect(schedule.covers(LocalDate.of(2026, 2, 1))).toBe(false);
        expect(schedule.copy({ endDate: null }).covers(LocalDate.of(2030, 1, 1))).toBe(true);
        expect(() => new Schedule({ name: 'Bad', days: [[]] })).toThrow();
    });
});
