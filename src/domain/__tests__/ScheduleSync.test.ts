import { isUpToDate, mergeExercise, mergeValue, planScheduleUpdate, ScheduleUpdatePlan } from '../logic/ScheduleSync';
import { isFirstUpdate } from '../logic/SyncIdAlignment';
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

    it('takes the sender\'s exercise when there is no base, as long as it was never trained', () =>
    {
        const merged = mergeExercise(stored(base, 7), exercise('a', 'Renamed', 200).copy({ restSeconds: 45 }), null);
        expect(merged).toMatchObject({ id: 7, name: 'Renamed', restSeconds: 45 });
        expect(merged.sets.map((set) => set.weight)).toEqual([200, 200, 200]);
    });

    it('keeps a trained exercise\'s numbers when there is no base, while the plan follows the sender', () =>
    {
        const local = stored(base.copy({ sets: [new ExerciseSet(10, 120), new ExerciseSet(9, 125)] }), 7);
        const incoming = exercise('a', 'Bench', 110, 3).copy({ restSeconds: 90, repRange: new RepRange(6, 8) });
        const merged = mergeExercise(local, incoming, null, true);
        expect(merged.sets).toEqual([new ExerciseSet(10, 120), new ExerciseSet(9, 125), new ExerciseSet(9, 125)]);
        expect(merged).toMatchObject({ restSeconds: 90, repRange: new RepRange(6, 8) });
    });

    // S1: training exactly the prescribed numbers leaves them equal to the version received last time, which must not read as untouched.
    it('keeps a trained exercise\'s numbers even when they still equal the last version received', () =>
    {
        const incoming = base.copy({ sets: [new ExerciseSet(6, 140), new ExerciseSet(6, 140), new ExerciseSet(5, 140)] });
        expect(mergeExercise(stored(base, 7), incoming, base, true).sets.map((set) => [set.value, set.weight])).toEqual([[10, 100], [10, 100], [10, 100]]);
        expect(mergeExercise(stored(base, 7), incoming, base, false).sets.map((set) => [set.value, set.weight])).toEqual([[6, 140], [6, 140], [5, 140]]);
    });

    // S6: codes from the original app never carry rep ranges, so a missing one on a first update says nothing about the sender's plan.
    it('leaves the recipient\'s rep range alone when a first update carries none', () =>
    {
        const local = stored(base.copy({ repRange: new RepRange(8, 12) }), 7);
        expect(mergeExercise(local, exercise('a', 'Bench', 110), null).repRange).toEqual(new RepRange(8, 12));
        expect(mergeExercise(local, exercise('a', 'Bench', 110).copy({ repRange: new RepRange(5, 8) }), null).repRange).toEqual(new RepRange(5, 8));
        // Against a stored version, a range the sender took away is a real change.
        const ranged = base.copy({ repRange: new RepRange(8, 12) });
        expect(mergeExercise(stored(ranged, 7), base, ranged).repRange).toBeNull();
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

    it('takes the sender\'s plan on a first update, keeping everything the recipient has', () =>
    {
        const fly = exercise('b', 'Fly');
        const plan = planScheduleUpdate(local, schedule({ 0: [routine('r1', 'Push v2', [bench.copy({ restSeconds: 30 }), fly])] }, 0, 'Renamed'), null);
        const push = routineOn(plan, 0, 'Push v2');
        expect(slotNames(push)).toEqual(['Bench', 'Fly', 'Row']);
        expect(push.slots[0].primary.restSeconds).toBe(30);
        expect(plan.changedExercises.map((item) => item.id)).toEqual([1]);
        expect(plan.schedule.name).toBe('Renamed');
        expect(plan.summary).toMatchObject({ exercisesChanged: 1, exercisesAdded: 1, routinesChanged: 1, detailsChanged: true, newlyLinked: false });
    });

    it('ignores a base saved from a different sender\'s plan', () =>
    {
        const otherBase = schedule({ 0: [push] }).copy({ syncId: 'other', name: 'Plan' });
        const linkedElsewhere = schedule({ 0: [localPush] }, 100, 'My plan').copy({ syncId: 'other' });
        const plan = planScheduleUpdate(linkedElsewhere, schedule({ 0: [push] }, 0, 'Plan v2'), otherBase);
        expect(plan.schedule.name).toBe('Plan v2');
        expect(plan.schedule.syncId).toBe('plan');
        expect(planScheduleUpdate(linkedElsewhere, schedule({ 0: [push] }, 0, 'Plan v2').copy({ syncId: 'other' }), otherBase).schedule.name).toBe('My plan');
    });
});

describe('isFirstUpdate', () =>
{
    it('is a merge only when the stored base carries the id the copies are linked by', () =>
    {
        expect(isFirstUpdate(null, 'mine', 'theirs')).toBe(true);
        expect(isFirstUpdate('theirs', 'mine', 'theirs')).toBe(false);
        expect(isFirstUpdate('older', 'mine', 'theirs')).toBe(true);
        // A code without ids is linked by the recipient's own id.
        expect(isFirstUpdate('mine', 'mine', '')).toBe(false);
    });
});

describe('Updating a copy that was never linked', () =>
{
    // The sender's plan: Push (Bench with longer rest, the new Fly, Row) and Back (Row).
    const bench = exercise('s-bench', 'Bench', 100).copy({ restSeconds: 120 });
    const fly = exercise('s-fly', 'Fly', 30);
    const row = exercise('s-row', 'Row', 80);
    const incoming = new Schedule({ syncId: 's-plan', name: 'Plan', startDate: start, days: [[routine('s-push', 'Push', [bench, fly, row])], [], [], [routine('s-back', 'Back', [row])], [], [], []] });
    // The recipient's copy came over separately, so every id differs. Bench was trained up to 120; Row was edited but never trained.
    const myBench = exercise('l-bench', 'bench ', 120, 3, 1);
    const myRow = exercise('l-row', 'Row', 90, 3, 2);
    const myPush = routine('l-push', 'push', [myBench, myRow], 10);
    const myBack = routine('l-back', 'Back', [myRow], 11);
    const local = new Schedule({ id: 100, syncId: 'l-plan', name: 'Plan', startDate: start, days: [[myPush], [], [], [myBack], [], [], []] });
    const trained = { exercises: [], routines: [], trainedExerciseIds: new Set([1]) };

    it('pairs items by name, takes the sender\'s plan, and keeps trained numbers', () =>
    {
        const plan = planScheduleUpdate(local, incoming, null, trained);
        const push = routineOn(plan, 0, 'Push');
        expect(push.id).toBe(10);
        expect(slotNames(push)).toEqual(['Bench', 'Fly', 'Row']);
        expect(push.slots[0].primary).toMatchObject({ id: 1, name: 'Bench', restSeconds: 120 });
        expect(push.slots[0].primary.sets.map((set) => set.weight)).toEqual([120, 120, 120]);
        expect(push.slots[2].primary).toMatchObject({ id: 2 });
        expect(push.slots[2].primary.sets.map((set) => set.weight)).toEqual([80, 80, 80]);
        expect(routineOn(plan, 3, 'Back').slots[0].primary.id).toBe(2);
        expect(plan.newExercises.map((item) => item.name)).toEqual(['Fly']);
        expect(plan.newRoutines).toHaveLength(0);
        expect(plan.summary).toMatchObject({ exercisesChanged: 2, exercisesAdded: 1, routinesChanged: 1, routinesAdded: 0, assignmentsAdded: 0, newlyLinked: true });
    });

    it('adopts the sender\'s sync ids so the next update pairs directly', () =>
    {
        const plan = planScheduleUpdate(local, incoming, null, trained);
        expect(plan.schedule.syncId).toBe('s-plan');
        const push = routineOn(plan, 0, 'Push');
        expect(push.syncId).toBe('s-push');
        expect(push.slots.map((slot) => slot.primary.syncId)).toEqual(['s-bench', 's-fly', 's-row']);
        expect(routineOn(plan, 3, 'Back').syncId).toBe('s-back');
        // Back only took a new id, but storage still has to write it.
        expect(plan.changedRoutines.map((item) => item.id).sort()).toEqual([10, 11]);
        expect(plan.received.syncId).toBe('s-plan');

        const again = planScheduleUpdate(plan.schedule, incoming, plan.received, trained);
        expect(isUpToDate(again.summary)).toBe(true);
        expect(again.summary.newlyLinked).toBe(false);
    });

    it('pairs same-named exercises with the ones in the matching routine', () =>
    {
        const heavy = exercise('s-heavy', 'Squat', 200);
        const light = exercise('s-light', 'Squat', 100);
        const sender = new Schedule({ syncId: 's-plan', name: 'Plan', startDate: start, days: [[routine('s-a', 'Heavy', [heavy])], [routine('s-b', 'Light', [light])], [], [], [], [], []] });
        // Listed in the opposite order, so pairing by order alone would swap them.
        const myLight = routine('l-b', 'Light', [exercise('l-light', 'Squat', 100, 3, 2)], 11);
        const myHeavy = routine('l-a', 'Heavy', [exercise('l-heavy', 'Squat', 200, 3, 1)], 10);
        const mine = new Schedule({ id: 100, syncId: 'l-plan', name: 'Plan', startDate: start, days: [[myLight], [myHeavy], [], [], [], [], []] });
        const plan = planScheduleUpdate(mine, sender, null);
        expect(routineOn(plan, 1, 'Heavy').slots[0].primary).toMatchObject({ id: 1, syncId: 's-heavy' });
        expect(routineOn(plan, 0, 'Light').slots[0].primary).toMatchObject({ id: 2, syncId: 's-light' });
        expect(plan.summary.exercisesChanged).toBe(0);
    });

    it('does not pair an item the recipient took out under another item\'s name', () =>
    {
        const base = new Schedule({ syncId: 's-plan', name: 'Plan', startDate: start, days: [[routine('s-push', 'Push', [bench, row])], [], [], [], [], [], []] });
        const linkedPush = routine('s-push', 'Push', [stored(bench, 1)], 10);
        const ownRow = exercise('l-row', 'Row', 60, 3, 5);
        const mine = new Schedule({ id: 100, syncId: 's-plan', name: 'Plan', startDate: start, days: [[linkedPush], [routine('l-pull', 'Pull', [ownRow], 12)], [], [], [], [], []] });
        const plan = planScheduleUpdate(mine, base, base);
        expect(slotNames(routineOn(plan, 0, 'Push'))).toEqual(['Bench']);
        expect(routineOn(plan, 1, 'Pull').slots[0].primary.syncId).toBe('l-row');
        expect(plan.summary.newlyLinked).toBe(false);
        expect(isUpToDate(plan.summary)).toBe(true);
    });
});

describe('Updating from a code without sync ids', () =>
{
    // The original app writes no ids, and repeats Row in each routine that uses it.
    const legacy = (item : Exercise) : Exercise => item.copy({ syncId: '' });
    const row = legacy(exercise('', 'Row', 80));
    const code = new Schedule({
        name: 'Plan',
        startDate: start,
        days: [[new Routine({ name: 'Push', slots: [RoutineSlot.single(legacy(exercise('', 'Bench', 100))), RoutineSlot.single(legacy(exercise('', 'Fly', 30))), RoutineSlot.single(row)] })], [], [], [new Routine({ name: 'Back', slots: [RoutineSlot.single(row)] })], [], [], []]
    });
    const myBench = exercise('l-bench', 'Bench', 100, 3, 1);
    const myRow = exercise('l-row', 'Row', 80, 3, 2);
    const local = new Schedule({ id: 100, syncId: 'l-plan', name: 'Plan', startDate: start, days: [[routine('l-push', 'Push', [myBench, myRow], 10)], [], [], [], [], [], []] });

    function counter() : () => string
    {
        let next = 0;
        return () => `new-${++next}`;
    }

    it('borrows the recipient\'s ids and names new items, so nothing of the recipient\'s is relabelled', () =>
    {
        const plan = planScheduleUpdate(local, code, null, { exercises: [], routines: [], newSyncId: counter() });
        expect(plan.schedule.syncId).toBe('l-plan');
        expect(plan.summary.newlyLinked).toBe(false);
        expect(slotNames(routineOn(plan, 0, 'Push'))).toEqual(['Bench', 'Fly', 'Row']);
        const back = routineOn(plan, 3, 'Back');
        expect(back.slots[0].primary.id).toBe(2);
        expect(plan.newExercises.map((item) => item.name)).toEqual(['Fly']);
        expect(plan.newRoutines.map((item) => item.name)).toEqual(['Back']);
        const received = plan.received.days[0][0];
        expect(plan.received.syncId).toBe('l-plan');
        expect(received.syncId).toBe('l-push');
        expect(received.slots.map((slot) => slot.primary.syncId)).toEqual(['l-bench', 'new-2', 'l-row']);
        expect(plan.received.days[3][0].slots[0].primary.syncId).toBe('l-row');
    });

    it('finds a renamed item through the last version received, and keeps a removed one removed', () =>
    {
        const first = planScheduleUpdate(local, code, null, { exercises: [], routines: [], newSyncId: counter() });
        // The recipient renames Row and takes Fly out again.
        const renamed = (item : Exercise) : Exercise => item.syncId === 'l-row' ? item.copy({ name: 'My Row' }) : item;
        const edited = first.schedule.copy({
            days: first.schedule.days.map((day) => day.map((item) => item.copy({
                id: item.id === 0 ? 20 : item.id,
                slots: item.slots.filter((slot) => slot.primary.name !== 'Fly').map((slot) => new RoutineSlot(slot.options.map(renamed)))
            })))
        });
        const second = planScheduleUpdate(edited, code, first.received, { exercises: [], routines: [], newSyncId: counter() });
        expect(slotNames(routineOn(second, 0, 'Push'))).toEqual(['Bench', 'My Row']);
        expect(second.newExercises).toHaveLength(0);
        expect(isUpToDate(second.summary)).toBe(true);
    });

    // S2: the code holds Row once, while this phone stores one Row per routine, so pairing links only the row in Push.
    it('does not add a second copy of an exercise the routine already holds as another row', () =>
    {
        const backRow = exercise('l-row-2', 'Row', 80, 3, 3);
        const fly = exercise('l-fly', 'Fly', 30, 3, 4);
        const mine = new Schedule({
            id: 100,
            syncId: 'l-plan',
            name: 'Plan',
            startDate: start,
            days: [[routine('l-push', 'Push', [myBench, fly, myRow], 10)], [], [], [routine('l-back', 'Back', [backRow], 11)], [], [], []]
        });
        const plan = planScheduleUpdate(mine, code, null, { exercises: [], routines: [], newSyncId: counter() });
        const back = routineOn(plan, 3, 'Back');
        expect(slotNames(back)).toEqual(['Row']);
        expect(back.slots[0].primary.id).toBe(3);
        expect(plan.newExercises).toHaveLength(0);
        expect(isUpToDate(plan.summary)).toBe(true);
    });

    it('still adds a second exercise that shares a name when the sender really has two', () =>
    {
        const twoCurls = schedule({ 0: [routine('r1', 'Arms', [exercise('c1', 'Curl', 20), exercise('c2', 'Curl', 30)])] });
        const mine = schedule({ 0: [routine('r1', 'Arms', [exercise('c1', 'Curl', 20, 3, 1)], 10)] }, 100);
        const plan = planScheduleUpdate(mine, twoCurls, schedule({ 0: [routine('r1', 'Arms', [exercise('c1', 'Curl', 20)])] }));
        expect(slotNames(routineOn(plan, 0, 'Arms'))).toEqual(['Curl', 'Curl']);
        expect(plan.newExercises.map((item) => item.syncId)).toEqual(['c2']);
    });

    // S7: a code without dates decodes with today as its start and no end; neither is the sender's.
    it('keeps the recipient\'s dates when told the code carries none', () =>
    {
        const mine = local.copy({ startDate: start.minusDays(30), endDate: start.plusDays(60) });
        const later = code.copy({ startDate: start.plusDays(5) });
        const kept = planScheduleUpdate(mine, later, null, { exercises: [], routines: [], newSyncId: counter(), keepLocalDates: true });
        expect(kept.schedule.startDate).toEqual(start.minusDays(30));
        expect(kept.schedule.endDate).toEqual(start.plusDays(60));
        const taken = planScheduleUpdate(mine, later, null, { exercises: [], routines: [], newSyncId: counter() });
        expect(taken.schedule.startDate).toEqual(start.plusDays(5));
        expect(taken.schedule.endDate).toBeNull();
    });

    it('reports which of the sender\'s ids the copy adopted', () =>
    {
        const sender = schedule({ 0: [routine('s-push', 'Push', [exercise('s-bench', 'Bench'), exercise('s-row', 'Row', 80)])] }).copy({ syncId: 's-plan' });
        const plan = planScheduleUpdate(local, sender, null);
        expect(plan.adopted.schedule).toBe(true);
        expect([...plan.adopted.routines]).toEqual(['s-push']);
        expect([...plan.adopted.exercises].sort()).toEqual(['s-bench', 's-row']);
        const again = planScheduleUpdate(plan.schedule.copy({ id: 100 }), sender, plan.received);
        expect(again.adopted).toEqual({ schedule: false, routines: new Set(), exercises: new Set() });
    });
});
