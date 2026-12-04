import { isUpToDate, mergeExercise, mergeValue, planScheduleUpdate, ScheduleUpdatePlan } from '../logic/ScheduleSync';
import { Exercise, ExerciseSet, RepRange } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { Routine, RoutineSlot } from '../model/Routine';
import { Schedule } from '../model/Schedule';
import { ExerciseMetric } from '../model/Units';

const start : LocalDate = LocalDate.of(2026, 10, 4);

// Sender-side items carry no row id; the recipient's stored items do.
function exercise(syncId : string, name : string, weight : number = 100, sets : number = 3, id : number = 0) : Exercise
{
    return Exercise.uniform({ name, sets, value: 10, weight }).copy({ id, syncId });
}

function stored(item : Exercise, id : number) : Exercise
{
    return item.copy({ id });
}

function routine(syncId : string, name : string, slots : (Exercise | Exercise[])[], id : number = 0) : Routine
{
    return new Routine({ id, syncId, name, slots: slots.map((slot) => Array.isArray(slot) ? new RoutineSlot(slot) : RoutineSlot.single(slot)) });
}

function schedule(days : Partial<Record<number, Routine[]>>, id : number = 0, name : string = 'Plan') : Schedule
{
    return new Schedule({ id, syncId: 'plan', name, startDate: start, days: Array.from({ length: 7 }, (_, index) => days[index] ?? []) });
}

function slotNames(item : Routine) : string[]
{
    return item.slots.map((slot) => slot.options.map((option) => option.name).join('/'));
}

function routineOn(plan : ScheduleUpdatePlan, day : number, name : string) : Routine
{
    return plan.schedule.days[day].find((item) => item.name === name) as Routine;
}

describe('mergeValue', () =>
{
    it('takes the sender value only when the sender changed it and the recipient did not', () =>
    {
        expect(mergeValue(1, 1, 5)).toBe(5);
        expect(mergeValue(1, 2, 1)).toBe(2);
        expect(mergeValue(1, 2, 3)).toBe(3);
        expect(mergeValue(1, 2, 2)).toBe(2);
    });
});

describe('mergeExercise', () =>
{
    const base = exercise('a', 'Bench', 100);

    it('gives an untrained exercise the sender\'s new numbers', () =>
    {
        const merged = mergeExercise(stored(base, 7), exercise('a', 'Bench', 110), base);
        expect(merged.id).toBe(7);
        expect(merged.sets.map((set) => set.weight)).toEqual([110, 110, 110]);
    });

    it('keeps a trained exercise\'s numbers while the set count follows the sender', () =>
    {
        const local = stored(base.copy({ sets: [new ExerciseSet(10, 120), new ExerciseSet(9, 120), new ExerciseSet(8, 125)] }), 7);
        const merged = mergeExercise(local, exercise('a', 'Bench', 110, 4), base);
        expect(merged.sets).toEqual([new ExerciseSet(10, 120), new ExerciseSet(9, 120), new ExerciseSet(8, 125), new ExerciseSet(8, 125)]);
    });

    it('applies plan changes but keeps the recipient\'s own edits', () =>
    {
        const local = stored(base.copy({ name: 'My bench' }), 7);
        const incoming = base.copy({ name: 'Flat bench', description: 'Pause at the chest', restSeconds: 120, repRange: new RepRange(8, 12) });
        const merged = mergeExercise(local, incoming, base);
        expect(merged.name).toBe('My bench');
        expect(merged.description).toBe('Pause at the chest');
        expect(merged.restSeconds).toBe(120);
        expect(merged.repRange).toEqual(new RepRange(8, 12));
    });

    it('takes the sender\'s numbers when the metric switched, since the old ones no longer apply', () =>
    {
        const local = stored(base.copy({ sets: [new ExerciseSet(12, 135)] }), 7);
        const incoming = base.copy({ metric: ExerciseMetric.TIME, sets: [new ExerciseSet(60, 0), new ExerciseSet(60, 0)] });
        const merged = mergeExercise(local, incoming, base);
        expect(merged.metric).toBe(ExerciseMetric.TIME);
        expect(merged.sets).toEqual([new ExerciseSet(60, 0), new ExerciseSet(60, 0)]);
    });

    it('merges set notes one set at a time', () =>
    {
        const local = stored(base.copy({ sets: [new ExerciseSet(10, 120), new ExerciseSet(10, 120, 'mine'), new ExerciseSet(10, 120)] }), 7);
        const incoming = base.copy({ sets: [new ExerciseSet(10, 100, 'warm up'), new ExerciseSet(10, 100, 'theirs'), new ExerciseSet(10, 100)] });
        expect(mergeExercise(local, incoming, base).sets.map((set) => set.note)).toEqual(['warm up', 'mine', '']);
    });

    it('leaves the exercise alone when there is no base to compare against', () =>
    {
        const local = stored(base, 7);
        expect(mergeExercise(local, exercise('a', 'Renamed', 200), null)).toBe(local);
    });
});

describe('planScheduleUpdate', () =>
{
    const bench = exercise('a', 'Bench');
    const row = exercise('c', 'Row');
    const push = routine('r1', 'Push', [bench, row]);
    const base = schedule({ 0: [push] });
    const localBench = stored(bench, 1);
    const localRow = stored(row, 2);
    const localPush = routine('r1', 'Push', [localBench, localRow], 10);
    const local = schedule({ 0: [localPush] }, 100);

    it('reports an unchanged code as already up to date', () =>
    {
        const plan = planScheduleUpdate(local, base, base);
        expect(isUpToDate(plan.summary)).toBe(true);
        expect(plan.newExercises).toHaveLength(0);
        expect(plan.changedExercises).toHaveLength(0);
        expect(plan.changedRoutines).toHaveLength(0);
    });

    it('inserts a new exercise where the sender put it', () =>
    {
        const fly = exercise('b', 'Fly');
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push', [bench, fly, row])] }), base);
        expect(slotNames(routineOn(plan, 0, 'Push'))).toEqual(['Bench', 'Fly', 'Row']);
        expect(plan.newExercises.map((item) => item.name)).toEqual(['Fly']);
        expect(plan.summary).toMatchObject({ exercisesAdded: 1, routinesChanged: 1, exercisesChanged: 0 });
    });

    it('adds a new alternative to the slot that already holds its sibling', () =>
    {
        const incline = exercise('a2', 'Incline');
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push', [[bench, incline], row])] }), base);
        expect(slotNames(routineOn(plan, 0, 'Push'))).toEqual(['Bench/Incline', 'Row']);
    });

    it('does not bring back what the recipient removed', () =>
    {
        const trimmed = schedule({ 0: [routine('r1', 'Push', [localBench], 10)] }, 100);
        expect(slotNames(routineOn(planScheduleUpdate(trimmed, base, base), 0, 'Push'))).toEqual(['Bench']);
        const offDay = schedule({}, 100);
        expect(planScheduleUpdate(offDay, base, base).schedule.days[0]).toHaveLength(0);
    });

    it('adds a new routine on its day, reusing exercises the recipient already has', () =>
    {
        const press = exercise('d', 'Press');
        const shoulders = routine('r2', 'Shoulders', [bench, press]);
        const plan = planScheduleUpdate(local, schedule({ 0: [push], 2: [shoulders] }), base);
        const added = routineOn(plan, 2, 'Shoulders');
        expect(added.id).toBe(0);
        expect(added.slots[0].primary.id).toBe(1);
        expect(plan.newRoutines).toEqual([added]);
        expect(plan.newExercises.map((item) => item.name)).toEqual(['Press']);
        expect(plan.summary).toMatchObject({ routinesAdded: 1, assignmentsAdded: 1, exercisesAdded: 1 });
    });

    it('creates an exercise used by two new routines only once', () =>
    {
        const lunge = exercise('e', 'Lunge');
        const plan = planScheduleUpdate(local, schedule({ 0: [push], 1: [routine('r3', 'Legs A', [lunge])], 3: [routine('r4', 'Legs B', [lunge])] }), base);
        expect(plan.newExercises).toHaveLength(1);
        expect(routineOn(plan, 1, 'Legs A').slots[0].primary).toBe(routineOn(plan, 3, 'Legs B').slots[0].primary);
    });

    it('reuses an exercise the recipient kept outside the schedule', () =>
    {
        const curl = exercise('f', 'Curl');
        const keptCurl = stored(curl, 9);
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push', [bench, row, curl])] }), base, { exercises: [keptCurl], routines: [] });
        expect(plan.newExercises).toHaveLength(0);
        expect(routineOn(plan, 0, 'Push').slots[2].primary.id).toBe(9);
    });

    it('updates changed exercises in every routine that uses them', () =>
    {
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push', [bench.copy({ restSeconds: 90 }), row])] }), base);
        expect(plan.changedExercises.map((item) => item.id)).toEqual([1]);
        expect(routineOn(plan, 0, 'Push').slots[0].primary.restSeconds).toBe(90);
        expect(plan.summary.exercisesChanged).toBe(1);
    });

    it('renames the schedule unless the recipient renamed it first', () =>
    {
        const renamed = schedule({ 0: [push] }, 0, 'Plan v2');
        expect(planScheduleUpdate(local, renamed, base).schedule.name).toBe('Plan v2');
        expect(planScheduleUpdate(local, renamed, base).summary.detailsChanged).toBe(true);
        const mine = schedule({ 0: [localPush] }, 100, 'My plan');
        expect(planScheduleUpdate(mine, renamed, base).schedule.name).toBe('My plan');
    });

    it('only adds missing items when no base is known', () =>
    {
        const fly = exercise('b', 'Fly');
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push v2', [bench.copy({ restSeconds: 30 }), fly, row])] }, 0, 'Renamed'), null);
        expect(slotNames(routineOn(plan, 0, 'Push'))).toEqual(['Bench', 'Fly', 'Row']);
        expect(plan.changedExercises).toHaveLength(0);
        expect(plan.schedule.name).toBe('Plan');
    });
});
