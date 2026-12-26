import * as DayStatus from '../logic/DayStatus';
import * as Formatters from '../logic/Formatters';
import { averageRest, completionTime, restsBefore, stampFor, Stopwatch } from '../logic/WorkoutTiming';
import { ExerciseSet } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { Routine } from '../model/Routine';
import { UNTIMED, WorkoutCompletion } from '../model/Tracking';
import { CompletionStatus, ExerciseMetric } from '../model/Units';

const START : number = new Date(2026, 9, 4, 18, 2, 0).getTime();

function at(seconds : number) : number
{
    return START + seconds * 1000;
}

// A performed set of 10 reps (or 10 seconds) done the given number of seconds into the workout.
function doneAt(seconds : number | null, value : number = 10) : ExerciseSet
{
    return new ExerciseSet(value, 0, '', false, seconds == null ? null : at(seconds));
}

describe('Stopwatch', () =>
{
    it('counts only while it is running', () =>
    {
        const running = Stopwatch.ZERO.start(at(0));
        expect(running.running).toBe(true);
        expect(running.totalSeconds(at(90))).toBe(90);
        const stopped = running.stop(at(90));
        expect(stopped.running).toBe(false);
        expect(stopped.totalSeconds(at(600))).toBe(90);
        expect(stopped.start(at(600)).totalSeconds(at(630))).toBe(120);
    });

    it('ignores a second start or stop', () =>
    {
        const running = Stopwatch.startingAt(at(0));
        expect(running.start(at(50))).toBe(running);
        const stopped = running.stop(at(60));
        expect(stopped.stop(at(120))).toBe(stopped);
        expect(Stopwatch.ZERO.stop(at(5))).toBe(Stopwatch.ZERO);
    });

    it('rounds down to whole seconds and never loses time to a clock that was set back', () =>
    {
        const running = Stopwatch.startingAt(at(100));
        expect(running.totalSeconds(at(100) + 1999)).toBe(1);
        expect(running.totalMillis(at(40))).toBe(0);
        expect(new Stopwatch(5000, at(100)).totalSeconds(at(40))).toBe(5);
    });
});

describe('Set time stamps', () =>
{
    it('stamps a set the first time it is done', () =>
    {
        expect(stampFor(null, [], null, at(30))).toBe(at(30));
        expect(stampFor(null, [at(10)], at(20), at(30))).toBe(at(30));
    });

    it('restamps a set that was ticked off too early', () =>
    {
        expect(stampFor(at(30), [], null, at(75))).toBe(at(75));
        expect(stampFor(at(30), [at(10), null], null, at(75))).toBe(at(75));
    });

    it('keeps the first time once a later set was done or the exercise was completed', () =>
    {
        expect(stampFor(at(30), [at(120)], null, at(400))).toBe(at(30));
        expect(stampFor(at(30), [], at(200), at(400))).toBe(at(30));
    });
});

describe('Rest between sets', () =>
{
    it('measures from one set being done to the next', () =>
    {
        const sets = [doneAt(30), doneAt(130), doneAt(250)];
        expect(restsBefore(ExerciseMetric.REPS, sets)).toEqual([null, 100, 120]);
        expect(averageRest(ExerciseMetric.REPS, sets)).toBe(110);
    });

    it('takes a timed set\'s own length out of the gap', () =>
    {
        const sets = [doneAt(40, 30), doneAt(130, 30), doneAt(150, 45)];
        expect(restsBefore(ExerciseMetric.TIME, sets)).toEqual([null, 60, 0]);
        expect(averageRest(ExerciseMetric.TIME, sets)).toBe(30);
    });

    it('leaves out skipped sets and sets without a time', () =>
    {
        const skipped = new ExerciseSet(10, 0, '', true, at(60));
        expect(restsBefore(ExerciseMetric.REPS, [doneAt(30), skipped, doneAt(null), doneAt(150)])).toEqual([null, null, null, 120]);
    });

    it('follows the order the sets were done in', () =>
    {
        expect(restsBefore(ExerciseMetric.REPS, [doneAt(200), doneAt(50)])).toEqual([150, null]);
    });

    it('has no average with fewer than two timed sets', () =>
    {
        expect(averageRest(ExerciseMetric.REPS, [doneAt(30)])).toBeNull();
        expect(averageRest(ExerciseMetric.REPS, [doneAt(null), doneAt(null)])).toBeNull();
        expect(averageRest(ExerciseMetric.REPS, [])).toBeNull();
    });
});

describe('Exercise completion time', () =>
{
    it('is now the first time', () =>
    {
        expect(completionTime(null, [at(30)], at(60))).toBe(at(60));
    });

    it('stays where it was when a reopened exercise only had a number corrected', () =>
    {
        expect(completionTime(at(60), [at(30), at(50)], at(4000))).toBe(at(60));
    });

    it('moves when a set was done after the exercise was reopened', () =>
    {
        expect(completionTime(at(60), [at(30), at(900)], at(1000))).toBe(at(1000));
    });
});

describe('Timing formatters', () =>
{
    it('writes elapsed time as m:ss and h:mm:ss past the hour', () =>
    {
        expect(Formatters.elapsed(0)).toBe('0:00');
        expect(Formatters.elapsed(75)).toBe('1:15');
        expect(Formatters.elapsed(3599)).toBe('59:59');
        expect(Formatters.elapsed(3600)).toBe('1:00:00');
        expect(Formatters.elapsed(3725)).toBe('1:02:05');
        expect(Formatters.elapsed(-5)).toBe('0:00');
        expect(Formatters.elapsed(59.9)).toBe('0:59');
    });

    it('writes the time of day on a twelve-hour clock', () =>
    {
        expect(Formatters.timeOfDay(START)).toBe('6:02 PM');
        expect(Formatters.timeOfDay(new Date(2026, 9, 4, 0, 5, 0).getTime())).toBe('12:05 AM');
        expect(Formatters.timeOfDay(new Date(2026, 9, 4, 12, 0, 0).getTime())).toBe('12:00 PM');
        expect(Formatters.timeOfDay(new Date(2026, 9, 4, 9, 30, 0).getTime())).toBe('9:30 AM');
    });

    it('describes how an exercise went and says nothing when it was not timed', () =>
    {
        expect(Formatters.timingParts(372, 100)).toEqual(['took 6:12', 'avg rest 1:40']);
        expect(Formatters.timingParts(372, null)).toEqual(['took 6:12']);
        expect(Formatters.timingParts(null, null)).toEqual([]);
        expect(Formatters.captionLine(['took 6:12', 'avg rest 1:40'])).toBe('Took 6:12 · avg rest 1:40');
        expect(Formatters.captionLine(['6:02 PM', 'took 6:12'])).toBe('6:02 PM · took 6:12');
        expect(Formatters.captionLine([])).toBeNull();
    });
});

describe('Recorded outcome of a routine', () =>
{
    const legs = new Routine({ id: 7, name: 'Legs' });

    function completion(routineId : number | null, name : string, durationSeconds : number | null = null) : WorkoutCompletion
    {
        return new WorkoutCompletion({
            date: LocalDate.of(2026, 10, 4),
            scheduleId: null,
            routineId,
            routineName: name,
            status: CompletionStatus.COMPLETED,
            completedAt: at(2900),
            startedAt: durationSeconds == null ? null : START,
            durationSeconds
        });
    }

    it('finds the completion by id, with its times', () =>
    {
        const timed = completion(7, 'Renamed since', 2650);
        expect(DayStatus.completionFor(legs, [completion(3, 'Legs'), timed])).toBe(timed);
        expect(DayStatus.statusFor(legs, [timed])).toBe(CompletionStatus.COMPLETED);
    });

    it('falls back to the name only for completions that lost their routine', () =>
    {
        const orphan = completion(null, 'legs');
        expect(DayStatus.completionFor(legs, [orphan])).toBe(orphan);
        expect(DayStatus.completionFor(legs, [completion(3, 'Legs')])).toBeNull();
        expect(DayStatus.statusFor(legs, [])).toBeNull();
    });

    it('treats a completion recorded without times as untimed', () =>
    {
        expect(UNTIMED).toEqual({ startedAt: null, durationSeconds: null });
        const plain = new WorkoutCompletion({ date: LocalDate.of(2026, 10, 4), scheduleId: null, routineId: 7, routineName: 'Legs', status: CompletionStatus.PARTIAL, completedAt: 5 });
        expect([plain.startedAt, plain.durationSeconds]).toEqual([null, null]);
        expect(plain.copy({ id: 9 }).durationSeconds).toBeNull();
        expect(completion(7, 'Legs', 2650).copy({ routineId: null }).durationSeconds).toBe(2650);
    });
});
