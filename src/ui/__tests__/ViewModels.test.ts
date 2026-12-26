import { MemoryKeyValueStore, SettingsRepository } from '../../data/settings/SettingsRepository';
import * as ShareCodec from '../../data/share/ShareCodec';
import { MovedEnd } from '../../domain/logic/WorkoutTiming';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, SparklinePoint, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { createTestEnvironment, firstValue, flush, TestEnvironment } from '../../testSupport/TestDatabase';
import { ExerciseEditorViewModel } from '../exercises/ExerciseEditorViewModel';
import { activeFilter, ExerciseListViewModel, filterExercises, groupsInUse } from '../exercises/ExerciseListViewModel';
import { HomeUiState, HomeViewModel, usualDurations } from '../home/HomeViewModel';
import {
    allSlotsLogged, buildDayDetail, buildExerciseProgress, buildProgressCards, buildRestPoints, canMarkFinished, DayDetailViewModel, ExerciseProgressViewModel, groupByDate, InsightsViewModel, ProgressGridViewModel,
    RoutineSection
} from '../progress/ProgressViewModels';
import { alternativeTargets, RoutineEditorViewModel, slotGroups } from '../routines/RoutineEditorViewModel';
import { ImportViewModel } from '../schedules/ImportViewModel';
import { ScheduleEditorViewModel } from '../schedules/ScheduleEditorViewModel';
import { ScheduleListViewModel } from '../schedules/ScheduleListViewModel';
import { ShareViewModel } from '../schedules/ShareViewModel';
import { backupFileName, confirmText, SettingsViewModel } from '../settings/SettingsViewModel';

// A Sunday, so DayIndex 0 is "today" in schedule tests.
const today : LocalDate = LocalDate.of(2026, 10, 4);

let env : TestEnvironment;

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
});

afterEach(() =>
{
    env.executor.close();
});

async function saveExercise(name : string, weight : number = 100) : Promise<Exercise>
{
    const id = await env.repository.saveExercise(Exercise.uniform({ name, sets: 3, value: 8, weight }));
    return (await env.repository.getExercise(id)) as Exercise;
}

async function saveRoutine(name : string, ...slots : Exercise[][]) : Promise<Routine>
{
    const id = await env.repository.saveRoutine(new Routine({ name, slots: slots.map((options) => new RoutineSlot(options)) }));
    return (await env.repository.getRoutine(id)) as Routine;
}

function entry(exerciseId : number, routineId : number | null, completedAt : number, sets : ExerciseSet[], id : number = 0) : ProgressEntry
{
    return new ProgressEntry({
        id,
        exerciseId,
        routineId,
        scheduleId: null,
        date: today,
        completedAt,
        metric: ExerciseMetric.REPS,
        weightUnit: WeightUnit.LBS,
        distanceUnit: DistanceUnit.METERS,
        sets
    });
}

// Waits until a view model's state satisfies a condition; loads, saves and the import decode (a setTimeout) resolve asynchronously, so the wait is bounded by time rather than by event-loop turns.
async function until<T>(read : () => T, predicate : (value : T) => boolean, timeoutMillis : number = 3000) : Promise<T>
{
    const deadline : number = Date.now() + timeoutMillis;
    while (Date.now() < deadline)
    {
        const value = read();
        if (predicate(value))
        {
            return value;
        }
        await flush(2);
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
    throw new Error('Condition not reached');
}

describe('ExerciseEditorViewModel', () =>
{
    it('starts a new exercise in the default weight unit and validates the name', async () =>
    {
        await env.settings.setDefaultWeightUnit(WeightUnit.KG);
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        const state = await until(() => viewModel.current, (value) => !value.loading);
        expect(state.weightUnit).toBe(WeightUnit.KG);
        viewModel.save();
        expect(viewModel.current.nameError).toBe(true);
        expect(viewModel.current.errorMessage).toBe('Give the exercise a name.');
    });

    it('rejects an invalid set count and missing values', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setName('Squat');
        viewModel.setSetCount('0');
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter between 1 and 30 sets.');
        viewModel.setSetCount('3');
        viewModel.save();
        expect(viewModel.current.errorMessage).toMatch(/^Enter a valid/);
    });

    it('saves a uniform exercise and reloads it for editing', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setName('  Bench press ');
        viewModel.setSetCount('4');
        viewModel.updateUniform((draft) => ({ ...draft, value: '6', weight: '135' }));
        viewModel.setRest(120);
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const saved = (await env.repository.getAllExercises())[0] as Exercise;
        expect(saved.name).toBe('Bench press');
        expect(saved.sets).toHaveLength(4);
        expect(saved.sets.every((set) => set.value === 6 && set.weight === 135)).toBe(true);
        expect(saved.restSeconds).toBe(120);

        const editor = new ExerciseEditorViewModel(env.repository, env.settings, saved.id);
        const loaded = await until(() => editor.current, (value) => !value.loading);
        expect(loaded.isEdit).toBe(true);
        expect(loaded.setCount).toBe('4');
        expect(loaded.uniform.weight).toBe('135');
    });

    it('saves an optional rep range, reloads it, and clears it', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setName('Curl');
        viewModel.updateUniform((draft) => ({ ...draft, value: '10', weight: '30' }));
        viewModel.setRepRangeMin('8a');
        viewModel.setRepRangeMax('12');
        expect(viewModel.current.repRangeMin).toBe('8');
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const saved = (await env.repository.getAllExercises())[0] as Exercise;
        expect(saved.repRange).toEqual(new RepRange(8, 12));

        const editor = new ExerciseEditorViewModel(env.repository, env.settings, saved.id);
        const loaded = await until(() => editor.current, (value) => !value.loading);
        expect([loaded.repRangeMin, loaded.repRangeMax]).toEqual(['8', '12']);
        editor.setRepRangeMin('');
        editor.setRepRangeMax('');
        editor.save();
        await until(() => editor.current, (value) => value.saved);
        expect(((await env.repository.getExercise(saved.id)) as Exercise).repRange).toBeNull();
    });

    it('rejects a half-filled or inverted rep range until it is fixed', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setName('Curl');
        viewModel.updateUniform((draft) => ({ ...draft, value: '10' }));
        viewModel.setRepRangeMin('8');
        viewModel.save();
        expect(viewModel.current.repRangeError).toBe(true);
        expect(viewModel.current.errorMessage).toBe('Enter both a minimum and a maximum for the rep range, or leave both empty.');
        viewModel.setRepRangeMax('6');
        expect(viewModel.current.repRangeError).toBe(false);
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('The rep range maximum can\'t be lower than the minimum.');
        viewModel.setRepRangeMin('0');
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('The rep range must start at 1 or more.');
        expect(viewModel.current.saving).toBe(false);
        expect(await env.repository.getAllExercises()).toHaveLength(0);
    });

    it('discards a rep range when the exercise is not measured in reps', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setName('Plank');
        viewModel.setRepRangeMin('12');
        viewModel.setRepRangeMax('8');
        viewModel.setMetric(ExerciseMetric.TIME);
        viewModel.updateUniform((draft) => ({ ...draft, seconds: '45' }));
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        expect(((await env.repository.getAllExercises())[0] as Exercise).repRange).toBeNull();
    });

    it('converts typed weights when the unit changes', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '100' }));
        viewModel.setWeightUnit(WeightUnit.KG);
        expect(viewModel.current.weightUnit).toBe(WeightUnit.KG);
        expect(Number(viewModel.current.uniform.weight)).toBeCloseTo(45.5, 1);
    });

    it('flags an exercise that no longer exists', async () =>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings, 999);
        const state = await until(() => viewModel.current, (value) => !value.loading);
        expect(state.missing).toBe(true);
    });
});

describe('ExerciseListViewModel', () =>
{
    it('filters by name and description, ignoring case and padding', () =>
    {
        const exercises = [new Exercise({ name: 'Back Squat', description: 'legs' }), new Exercise({ name: 'Bench', description: 'chest day' })];
        expect(filterExercises(exercises, '  SQU ').map((exercise) => exercise.name)).toEqual(['Back Squat']);
        expect(filterExercises(exercises, '').length).toBe(2);
    });

    it('duplicates with a copy suffix and deletes', async () =>
    {
        const squat = await saveExercise('Squat');
        const viewModel = new ExerciseListViewModel(env.repository, env.settings);
        await viewModel.duplicate(squat);
        const names = (await env.repository.getAllExercises()).map((exercise) => exercise.name);
        expect(names).toEqual(['Squat', 'Squat (copy)']);
        await viewModel.delete(squat);
        expect((await env.repository.getAllExercises()).map((exercise) => exercise.name)).toEqual(['Squat (copy)']);
    });
});

describe('RoutineEditorViewModel', () =>
{
    it('requires a name and at least one exercise', async () =>
    {
        const viewModel = new RoutineEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Give the routine a name.');
        viewModel.setName('Push');
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Add at least one exercise.');
    });

    it('builds slots with alternatives, reorders, and saves', async () =>
    {
        const bench = await saveExercise('Bench');
        const press = await saveExercise('Press');
        const dips = await saveExercise('Dips');
        const viewModel = new RoutineEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableExercises.length === 3);
        viewModel.setName('Push');
        viewModel.addSlots([bench.id, press.id]);
        viewModel.addOption(0, dips.id);
        viewModel.setPreferred(0, 1);
        viewModel.moveSlot(0, 1);
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const routine = (await env.repository.getAllRoutines())[0] as Routine;
        expect(routine.name).toBe('Push');
        expect(routine.slots.map((slot) => slot.options.map((option) => option.name))).toEqual([['Press'], ['Bench', 'Dips']]);
        expect(routine.slots[1]?.preferredIndex).toBe(1);
    });

    // Two exercises added one after the other become alternatives by picking one for the other's slot: it moves there instead of being refused as already used.
    it('moves an exercise that is already in the routine into a slot as its alternative', async () =>
    {
        const dumbbell = await saveExercise('Dumbbell calf raise');
        const machine = await saveExercise('Machine calf raise');
        const squat = await saveExercise('Squat');
        const viewModel = new RoutineEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableExercises.length === 3);
        viewModel.addSlots([squat.id, dumbbell.id, machine.id]);
        expect(alternativeTargets(viewModel.current, 1)).toEqual({ inSlot: new Set([dumbbell.id]), elsewhere: new Set([squat.id, machine.id]) });

        viewModel.addOption(1, machine.id);
        expect(viewModel.current.slots.map((slot) => slot.options.map((option) => option.name))).toEqual([['Squat'], ['Dumbbell calf raise', 'Machine calf raise']]);
        // Picking one of the slot's own choices again changes nothing.
        viewModel.addOption(1, machine.id);
        expect(viewModel.current.slots[1]?.options).toHaveLength(2);

        // Taking the default out of a slot with several choices leaves that slot on its first remaining one, and the slot before the target going away does not misplace the move.
        viewModel.setPreferred(1, 1);
        viewModel.addOption(0, machine.id);
        expect(viewModel.current.slots.map((slot) => [slot.options.map((option) => option.name), slot.preferredIndex])).toEqual([
            [['Squat', 'Machine calf raise'], 0],
            [['Dumbbell calf raise'], 0]
        ]);
        viewModel.addOption(1, squat.id);
        viewModel.addOption(1, machine.id);
        expect(viewModel.current.slots.map((slot) => slot.options.map((option) => option.name))).toEqual([['Dumbbell calf raise', 'Squat', 'Machine calf raise']]);
    });

    it('removes a choice, keeping the default on the same exercise, and drops a slot with nothing left', async () =>
    {
        const bench = await saveExercise('Bench');
        const press = await saveExercise('Press');
        const dips = await saveExercise('Dips');
        const viewModel = new RoutineEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableExercises.length === 3);
        viewModel.addSlots([bench.id]);
        viewModel.addOption(0, press.id);
        viewModel.addOption(0, dips.id);
        viewModel.setPreferred(0, 2);
        viewModel.removeOption(0, 0);
        expect(viewModel.current.slots[0]).toMatchObject({ preferredIndex: 1 });
        expect(viewModel.current.slots[0]?.options.map((option) => option.name)).toEqual(['Press', 'Dips']);
        viewModel.removeOption(0, 1);
        expect(viewModel.current.slots[0]?.preferredIndex).toBe(0);
        viewModel.removeOption(0, 5);
        expect(viewModel.current.slots[0]?.options.map((option) => option.name)).toEqual(['Press']);
        viewModel.removeOption(0, 0);
        expect(viewModel.current.slots).toEqual([]);
    });
});

describe('ScheduleEditorViewModel', () =>
{
    it('drops an end date that falls before a new start date', async () =>
    {
        const viewModel = new ScheduleEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading);
        viewModel.setStartDate(LocalDate.of(2026, 10, 1));
        viewModel.setEndDate(LocalDate.of(2026, 10, 20));
        viewModel.setStartDate(LocalDate.of(2026, 10, 25));
        expect(viewModel.current.endDate).toBeNull();
    });

    it('saves a new schedule active when none is active, with routines per day', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const viewModel = new ScheduleEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableRoutines.length === 1);
        expect(viewModel.current.makeActive).toBe(true);
        viewModel.setName('Base');
        viewModel.addRoutine(1, legs.id);
        viewModel.addRoutine(4, legs.id);
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const active = await env.repository.getActiveSchedule();
        expect(active?.name).toBe('Base');
        expect(active?.days.map((day) => day.length)).toEqual([0, 1, 0, 0, 1, 0, 0]);
    });

    // T2: a new schedule took its start date from the device's clock, whatever the app's "today" was.
    it('starts a new schedule on the date it is given', async () =>
    {
        const viewModel = new ScheduleEditorViewModel(env.repository, 0, LocalDate.of(2026, 3, 2));
        await until(() => viewModel.current, (value) => !value.loading);
        expect(viewModel.current.startDate.toString()).toBe('2026-03-02');
    });
});

describe('Sharing', () =>
{
    it('shares a routine and imports it back as new rows', async () =>
    {
        const squat = await saveExercise('Squat', 225);
        const routine = await saveRoutine('Legs', [squat]);
        const share = new ShareViewModel(env.repository, 'routine', routine.id);
        const state = await until(() => share.current, (value) => !value.loading);
        expect(state.title).toBe('Legs');
        // The original does not pluralise these summaries.
        expect(state.summary).toBe('1 exercises · 3 sets');
        expect(state.qr).not.toBeNull();

        const importer = new ImportViewModel(env.repository, '', () => today);
        importer.setCode(state.code);
        await until(() => importer.current, (value) => value.payload != null);
        await importer.import();
        expect(importer.current.importedMessage).toBe('Imported routine "Legs"');
        expect((await env.repository.getAllRoutines()).length).toBe(2);
    });

    it('reports an undecodable code', async () =>
    {
        const importer = new ImportViewModel(env.repository, '', () => today);
        importer.setCode('definitely not a code');
        const state = await until(() => importer.current, (value) => value.error != null);
        expect(state.payload).toBeNull();
    });

    it('describes a missing routine', async () =>
    {
        const share = new ShareViewModel(env.repository, 'routine', 404);
        const state = await until(() => share.current, (value) => !value.loading);
        expect(state.error).toBe('Routine not found');
    });

    it('round-trips a schedule through the codec used by the import screen', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[], [legs], [], [legs], [], [], []] }));
        const schedule = (await env.repository.getAllSchedules())[0] as Schedule;
        const share = new ShareViewModel(env.repository, 'schedule', schedule.id);
        const state = await until(() => share.current, (value) => !value.loading);
        expect(state.summary).toBe('2/7 training days · 1 routines');
        const payload = ShareCodec.decode(state.code, today);
        expect(payload.kind).toBe('schedule');
    });

    it('adds the sender\'s progress to a schedule code only when switched on', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[legs], [], [], [], [], [], []] }));
        await env.repository.recordProgress(entry(squat.id, legs.id, 500, [new ExerciseSet(8, 100)]));
        const historyIn = (code : string) : ShareCodec.SharedHistory | null =>
        {
            const payload = ShareCodec.decode(code, today);
            return payload.kind === 'schedule' ? payload.history : null;
        };

        const share = new ShareViewModel(env.repository, 'schedule', id);
        const plain = await until(() => share.current, (value) => !value.loading);
        expect(plain.canIncludeProgress).toBe(true);
        expect(plain.includeProgress).toBe(false);
        expect(historyIn(plain.code)).toBeNull();

        await share.setIncludeProgress(true);
        expect(share.current.summary).toBe('1/7 training days · 1 routines · 1 exercise log');
        expect(historyIn(share.current.code)?.progress).toHaveLength(1);
        await share.setIncludeProgress(false);
        expect(share.current.code).toBe(plain.code);

        const routineShare = new ShareViewModel(env.repository, 'routine', legs.id);
        expect((await until(() => routineShare.current, (value) => !value.loading)).canIncludeProgress).toBe(false);
    });

    it('updates the copy it already holds when a re-shared schedule is scanned', async () =>
    {
        const squat = Exercise.uniform({ name: 'Squat', sets: 3, value: 5, weight: 225 }).copy({ id: 1, syncId: '00000000000000a1' });
        const legs = new Routine({ id: 1, syncId: '00000000000000b1', name: 'Legs', slots: [RoutineSlot.single(squat)] });
        const plan = new Schedule({ id: 1, syncId: '00000000000000c1', name: 'Plan', startDate: today, days: [[legs], [], [], [], [], [], []] });
        const scan = async (code : string) : Promise<ImportViewModel> =>
        {
            const importer = new ImportViewModel(env.repository, code, () => today);
            await until(() => importer.current, (value) => value.payload != null);
            return importer;
        };

        const first = await scan(ShareCodec.encodeSchedule(plan, { progress: [entry(1, 1, 500, [new ExerciseSet(5, 225)])], completions: [] }));
        expect(first.current.target).toBeNull();
        await first.import();
        expect(first.current.importedMessage).toBe('Imported schedule "Plan" with 1 exercise log');
        expect(await env.repository.getAllProgress()).toHaveLength(1);

        const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30 }).copy({ syncId: '00000000000000a2' });
        const arms = new Routine({ syncId: '00000000000000b2', name: 'Arms', slots: [RoutineSlot.single(curl)] });
        const changed = ShareCodec.encodeSchedule(plan.copy({ days: plan.days.map((day, index) => index === 2 ? [arms] : day) }));
        const update = await scan(changed);
        expect(update.current.target).toMatchObject({ name: 'Plan', match: 'linked', firstUpdate: false });
        expect(update.current.updateExisting).toBe(true);
        await update.import();
        expect(update.current.importedMessage).toBe('Updated "Plan": 1 exercise added, 1 routine added, weekly plan updated');
        const schedules = await env.repository.getAllSchedules();
        expect(schedules).toHaveLength(1);
        expect(schedules[0].days[2].map((routine) => routine.name)).toEqual(['Arms']);

        const again = await scan(changed);
        await again.import();
        expect(again.current.importedMessage).toBe('"Plan" is already up to date');

        const copy = await scan(changed);
        copy.setUpdateExisting(false);
        await copy.import();
        expect(copy.current.importedMessage).toBe('Imported schedule "Plan"');
        expect(await env.repository.getAllSchedules()).toHaveLength(2);
    });

    it('offers a same-named schedule that was never linked, or any other one the user picks', async () =>
    {
        const squat = await saveExercise('Squat', 225);
        const curl = await saveExercise('Curl', 30);
        const mineId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[await saveRoutine('Legs', [squat])], [], [], [], [], [], []] }));
        const otherId = await env.repository.saveSchedule(new Schedule({ name: 'Other', startDate: today, days: [[], [await saveRoutine('Arms', [curl])], [], [], [], [], []] }));
        // The same plan written on another phone: its own ids, plus Press.
        const press = Exercise.uniform({ name: 'Press', sets: 3, value: 8, weight: 95 }).copy({ syncId: '00000000000000a8' });
        const legs = new Routine({ syncId: '00000000000000b9', name: 'Legs', slots: [RoutineSlot.single(squat.copy({ id: 0, syncId: '00000000000000a9' })), RoutineSlot.single(press)] });
        const code = ShareCodec.encodeSchedule(new Schedule({ syncId: '00000000000000c9', name: 'Plan', startDate: today, days: [[legs], [], [], [], [], [], []] }));

        const importer = new ImportViewModel(env.repository, code, () => today);
        const state = await until(() => importer.current, (value) => value.payload != null);
        expect(state.target).toEqual({ id: mineId, name: 'Plan', match: 'name', firstUpdate: true });
        expect(state.choices.map((choice) => choice.id).sort()).toEqual([mineId, otherId].sort());
        expect(state.linkedCopyId).toBeNull();
        expect(state.updateExisting).toBe(true);

        importer.setUpdateExisting(false);
        await importer.chooseTarget(otherId);
        expect(importer.current.target).toEqual({ id: otherId, name: 'Other', match: 'chosen', firstUpdate: true });
        expect(importer.current.updateExisting).toBe(true);
        await importer.chooseTarget(mineId);
        await importer.import();
        expect(importer.current.importedMessage).toBe('Updated "Plan": 1 exercise added, 1 routine updated');
        const updated = (await env.repository.getSchedule(mineId)) as Schedule;
        expect(updated.days[0][0].slots.map((slot) => slot.primary.name)).toEqual(['Squat', 'Press']);
        expect(updated.days[0][0].slots[0].primary.id).toBe(squat.id);
        expect(await env.repository.getAllSchedules()).toHaveLength(2);

        const rescan = new ImportViewModel(env.repository, code, () => today);
        expect((await until(() => rescan.current, (value) => value.payload != null)).target).toEqual({ id: mineId, name: 'Plan', match: 'linked', firstUpdate: false });
    });

    it('imports a schedule nothing matches as new unless the user picks one to update', async () =>
    {
        const planId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[await saveRoutine('Legs', [await saveExercise('Squat')])], [], [], [], [], [], []] }));
        const code = ShareCodec.encodeSchedule(new Schedule({ name: 'Summer block', startDate: today, days: [[new Routine({ name: 'Legs', slots: [RoutineSlot.single(Exercise.uniform({ name: 'Squat', sets: 3, value: 8, weight: 100 }))] })], [], [], [], [], [], []] }));
        const importer = new ImportViewModel(env.repository, code, () => today);
        const state = await until(() => importer.current, (value) => value.payload != null);
        expect(state.target).toBeNull();
        expect(state.choices).toEqual([{ id: planId, name: 'Plan' }]);
        importer.setUpdateExisting(true);
        expect(importer.current.updateExisting).toBe(false);

        await importer.chooseTarget(planId);
        await importer.import();
        // The sender's plan wins on a first update, so the copy takes the sender's name.
        expect(importer.current.importedMessage).toBe('Updated "Plan": weekly plan updated');
        expect((await env.repository.getAllSchedules()).map((schedule) => schedule.name)).toEqual(['Summer block']);
        expect(await env.repository.getAllExercises()).toHaveLength(1);
    });

    function routineCode(name : string) : string
    {
        return ShareCodec.encodeRoutine(new Routine({ name, slots: [RoutineSlot.single(Exercise.uniform({ name: 'Squat', sets: 3, value: 8, weight: 100 }))] }));
    }

    // S9: a failure used to be stored as the result, which showed it as a success and disabled the button for good.
    it('keeps a failed update apart from a finished one and lets it be tried again', async () =>
    {
        const planId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[await saveRoutine('Legs', [await saveExercise('Squat')])], [], [], [], [], [], []] }));
        const code = ShareCodec.encodeSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[new Routine({ name: 'Legs', slots: [RoutineSlot.single(Exercise.uniform({ name: 'Squat', sets: 3, value: 8, weight: 100 }))] })], [], [], [], [], [], []] }));
        const importer = new ImportViewModel(env.repository, code, () => today);
        await until(() => importer.current, (value) => value.target != null);
        await env.repository.deleteSchedule(planId, false);

        await importer.import();
        expect(importer.current).toMatchObject({ importing: false, importedMessage: null, importError: 'Update failed: Schedule not found' });
        // The schedule it would have updated is gone, so the next attempt imports the plan as new.
        expect(importer.current.target).toBeNull();
        await importer.import();
        expect(importer.current).toMatchObject({ importError: null, importedMessage: 'Imported schedule "Plan"' });
        expect(await env.repository.getAllSchedules()).toHaveLength(1);
    });

    // S10: the outcome belongs to the code that was imported, not to whatever the field holds when the write finishes.
    it('does not show an import\'s result against a code entered while it was being saved', async () =>
    {
        const importer = new ImportViewModel(env.repository, routineCode('One'), () => today);
        await until(() => importer.current, (value) => value.payload != null);
        const saving = importer.import();
        importer.setCode(routineCode('Two'));
        await saving;
        expect(importer.current).toMatchObject({ importing: false, importedMessage: null, importError: null });

        await until(() => importer.current, (value) => value.payload != null);
        await importer.import();
        expect(importer.current.importedMessage).toBe('Imported routine "Two"');
        // A code that is in is not imported a second time.
        await importer.import();
        expect((await env.repository.getAllRoutines()).map((routine) => routine.name).sort()).toEqual(['One', 'Two']);
    });

    it('passes on that a code carries no dates, so the copy keeps its own', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        const planId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today.minusDays(20), endDate: today.plusDays(20), days: [[legs], [], [], [], [], [], []] }));
        const legacy = JSON.stringify({ n: 'Plan', r: [{ n: 'Legs', e: [{ n: 'Squat', s: [[8, 100], [8, 100], [8, 100]] }, { n: 'Lunge', s: [[10, 40]] }] }], w: [0] });
        const importer = new ImportViewModel(env.repository, legacy, () => today);
        await until(() => importer.current, (value) => value.target != null);
        await importer.import();
        expect(importer.current.importedMessage).toBe('Updated "Plan": 1 exercise added, 1 routine updated');
        const updated = (await env.repository.getSchedule(planId)) as Schedule;
        expect([updated.startDate.toString(), updated.endDate?.toString()]).toEqual([today.minusDays(20).toString(), today.plusDays(20).toString()]);
    });
});

describe('ScheduleListViewModel', () =>
{
    it('activates, deactivates and duplicates schedules', async () =>
    {
        await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today }));
        const schedule = (await env.repository.getAllSchedules())[0] as Schedule;
        const viewModel = new ScheduleListViewModel(env.repository);
        await viewModel.setActive(schedule, true);
        expect((await env.repository.getActiveSchedule())?.id).toBe(schedule.id);
        await viewModel.setActive(schedule, false);
        expect(await env.repository.getActiveSchedule()).toBeNull();
        await viewModel.duplicate(schedule);
        expect((await env.repository.getAllSchedules()).map((item) => item.name).sort()).toEqual(['Plan', 'Plan (copy)']);
    });
});

describe('HomeViewModel', () =>
{
    it('lists today\'s routines with their status and logs unplanned work separately', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const arms = await saveRoutine('Arms', [squat]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[legs], [], [legs], [], [], [], []] }));
        await env.repository.setActiveSchedule(id);
        await env.repository.recordCompletion(today, id, legs.id, 'Legs', CompletionStatus.PARTIAL);
        await env.repository.recordCompletion(today, null, arms.id, 'Arms', CompletionStatus.COMPLETED);
        const viewModel = new HomeViewModel(env.repository, env.settings);
        const state = await firstValue(viewModel.uiState);
        expect(state.dateOverridden).toBe(true);
        expect(state.todayRoutines.map((item) => [item.routine.name, item.status])).toEqual([['Legs', CompletionStatus.PARTIAL]]);
        expect(state.extraCompletions.map((completion) => completion.routineName)).toEqual(['Arms']);
        // Tomorrow stays in the strip even as a rest day so it always has an anchor.
        expect(state.upcoming.map((day) => [day.date.toString(), day.routines.length])).toEqual([['2026-10-05', 0], ['2026-10-06', 1]]);
    });

    it('carries how long a finished workout ran, and nothing for one that was not timed', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const core = await saveRoutine('Core', [squat]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[legs, core], [], [], [], [], [], []] }));
        await env.repository.setActiveSchedule(id);
        await env.repository.recordCompletion(today, id, legs.id, 'Legs', CompletionStatus.COMPLETED, { startedAt: 1000, durationSeconds: 2650 });
        await env.repository.recordCompletion(today, id, core.id, 'Core', CompletionStatus.COMPLETED);
        const state = await firstValue(new HomeViewModel(env.repository, env.settings).uiState);
        expect(state.todayRoutines.map((item) => [item.routine.name, item.durationSeconds])).toEqual([['Legs', 2650], ['Core', null]]);
    });
});

describe('Progress view models', () =>
{
    it('groups completions by ISO date', () =>
    {
        const make = (date : LocalDate) : WorkoutCompletion => new WorkoutCompletion({ date, scheduleId: null, routineId: null, routineName: 'X', status: CompletionStatus.COMPLETED, completedAt: 0 });
        const grouped = groupByDate([make(today), make(today), make(today.plusDays(1))]);
        expect(grouped.get('2026-10-04')?.length).toBe(2);
        expect(grouped.get('2026-10-05')?.length).toBe(1);
    });

    it('orders progress cards by recent activity, then by name, with peak and change', () =>
    {
        const alpha = new Exercise({ id: 1, name: 'alpha' });
        const beta = new Exercise({ id: 2, name: 'Beta' });
        const gamma = new Exercise({ id: 3, name: 'Gamma' });
        const summaries = new Map<number, ProgressSummary>([[3, { exerciseId: 3, sessionCount: 2, lastCompletedAt: 500, lastDate: today }]]);
        const sparklines = new Map<number, SparklinePoint[]>([[3, [{ completedAt: 100, maxWeight: 100 }, { completedAt: 500, maxWeight: 110 }]]]);
        const cards = buildProgressCards([beta, gamma, alpha], summaries, sparklines);
        expect(cards.map((card) => card.exercise.name)).toEqual(['Gamma', 'alpha', 'Beta']);
        expect(cards[0]?.peakWeight).toBe(110);
        expect(cards[0]?.percentChange).toBeCloseTo(10, 5);
        expect(cards[1]?.sessionCount).toBe(0);
    });

    it('attributes logged exercises to scheduled, unplanned and deleted routines', () =>
    {
        const squat = new Exercise({ id: 1, name: 'Squat' });
        const lunge = new Exercise({ id: 2, name: 'Lunge' });
        const curl = new Exercise({ id: 3, name: 'Curl' });
        const press = new Exercise({ id: 4, name: 'Press' });
        const legs = new Routine({ id: 10, name: 'Legs', slots: [new RoutineSlot([squat]), new RoutineSlot([lunge])] });
        const arms = new Routine({ id: 11, name: 'Arms', slots: [new RoutineSlot([curl])] });
        const schedule = new Schedule({ id: 5, name: 'Plan', startDate: today.minusDays(7), days: [[legs], [], [], [], [], [], []] });
        const completions = [
            new WorkoutCompletion({ date: today, scheduleId: 5, routineId: 10, routineName: 'Legs', status: CompletionStatus.PARTIAL, completedAt: 1 }),
            new WorkoutCompletion({ date: today, scheduleId: null, routineId: 99, routineName: 'Old routine', status: CompletionStatus.COMPLETED, completedAt: 2 })
        ];
        const entries = [
            entry(1, 10, 1, [new ExerciseSet(5, 100)], 1),
            entry(3, 11, 2, [new ExerciseSet(10, 20)], 2),
            entry(4, 99, 3, [new ExerciseSet(5, 50)], 3),
            entry(4, null, 4, [new ExerciseSet(5, 50)], 4)
        ];
        const state = buildDayDetail({ date: today, today, schedule, completions, entries, exercises: [squat, lunge, curl, press], routines: [legs, arms] });
        expect(state.inScheduleRange).toBe(true);
        expect(state.sections.map((section) => [section.routine.name, section.adHoc, section.logged.length])).toEqual([
            ['Legs', false, 1],
            ['Old routine', true, 1],
            ['Arms', true, 1]
        ]);
        expect(state.sections[0]?.status).toBe(CompletionStatus.PARTIAL);
        // Each section keeps the outcome it was built from, which is where the workout's times come from; a routine that was never submitted has none.
        expect(state.sections.map((section) => section.completion)).toEqual([completions[0], completions[1], null]);
        expect(state.sections[0]?.notDone.map((exercise) => exercise.name)).toEqual(['Lunge']);
        // Unplanned routines come in completion order, then by logged entries; one that was not submitted does not list what is missing.
        expect(state.sections[2]?.notDone).toEqual([]);
        expect(state.orphans.map((item) => item.exerciseName)).toEqual(['Press']);
    });

    it('streams a day and deletes an entry from it', async () =>
    {
        const squat = await saveExercise('Squat');
        const entryId = await env.repository.recordProgress(entry(squat.id, null, 1, [new ExerciseSet(5, 100)]));
        const viewModel = new DayDetailViewModel(env.repository, env.settings, today);
        const before = await firstValue(viewModel.uiState);
        expect(before.orphans.map((item) => item.exerciseName)).toEqual(['Squat']);
        await viewModel.deleteEntry(entryId);
        await flush();
        const after = await firstValue(viewModel.uiState);
        expect(after.orphans).toEqual([]);
    });

    it('normalises an exercise\'s history into its current units', async () =>
    {
        const squat = await saveExercise('Squat');
        await env.repository.recordProgress(new ProgressEntry({ ...entry(squat.id, null, 1, [new ExerciseSet(5, 100)]), weightUnit: WeightUnit.KG }));
        const viewModel = new ExerciseProgressViewModel(env.repository, squat.id);
        const state = await firstValue(viewModel.uiState);
        expect(state.exercise?.name).toBe('Squat');
        expect(state.entries[0]?.weightUnit).toBe(WeightUnit.LBS);
        expect(state.entries[0]?.sets[0]?.weight).toBeGreaterThan(200);
    });

    it('builds the grid from repository summaries', async () =>
    {
        const squat = await saveExercise('Squat');
        await saveExercise('Bench');
        await env.repository.recordProgress(entry(squat.id, null, 1, [new ExerciseSet(5, 100)]));
        const viewModel = new ProgressGridViewModel(env.repository, env.settings);
        const state = await firstValue(viewModel.uiState);
        expect(state.cards.map((card) => [card.exercise.name, card.sessionCount])).toEqual([['Squat', 1], ['Bench', 0]]);
    });
});

describe('SettingsViewModel', () =>
{
    it('names backups by date and describes every confirmation', () =>
    {
        expect(backupFileName(today)).toBe('irontrek-backup-2026-10-04.json');
        expect(confirmText({ kind: 'deleteAll' }).destructive).toBe(true);
        expect(confirmText({ kind: 'loadSample' }).confirmLabel).toBe('Add');
        expect(confirmText({ kind: 'restore', json: '{}' }).title).toBe('Restore backup?');
    });

    it('backs up, deletes everything, and restores the same data', async () =>
    {
        const viewModel = new SettingsViewModel(env.repository, env.settings);
        const messages : string[] = [];
        viewModel.messages.subscribe((message) => messages.push(message));
        await viewModel.perform({ kind: 'loadSample' });
        const exercises = (await env.repository.getAllExercises()).length;
        const routines = (await env.repository.getAllRoutines()).length;
        expect(exercises).toBeGreaterThan(0);

        const backup = await viewModel.buildBackup();
        await viewModel.perform({ kind: 'deleteAll' });
        expect(await env.repository.isEmpty()).toBe(true);
        await viewModel.perform({ kind: 'restore', json: backup });
        expect((await env.repository.getAllExercises()).length).toBe(exercises);
        expect((await env.repository.getAllRoutines()).length).toBe(routines);
        expect(messages[0]).toBe('Sample plan added');
        expect(messages[1]).toBe('All data deleted');
        expect(messages[2]).toMatch(/^Backup restored: \d+ exercises, \d+ routines, 1 schedules$/);
    });

    it('reports an unreadable backup without touching the data', async () =>
    {
        await saveExercise('Squat');
        const viewModel = new SettingsViewModel(env.repository, env.settings);
        const messages : string[] = [];
        viewModel.messages.subscribe((message) => messages.push(message));
        await viewModel.restoreBackup('not json');
        expect(messages).toHaveLength(1);
        expect((await env.repository.getAllExercises()).length).toBe(1);
    });

    it('clears history but keeps the plan', async () =>
    {
        const squat = await saveExercise('Squat');
        await env.repository.recordProgress(entry(squat.id, null, 1, [new ExerciseSet(5, 100)]));
        await env.repository.recordCompletion(today, null, null, 'Free', CompletionStatus.COMPLETED);
        const viewModel = new SettingsViewModel(env.repository, env.settings);
        await viewModel.perform({ kind: 'clearProgress' });
        expect(await env.repository.getAllProgress()).toEqual([]);
        expect(await env.repository.getAllCompletions()).toEqual([]);
        expect((await env.repository.getAllExercises()).length).toBe(1);
    });

    // X3: the repository has already put the value back; the view model says why the switch moved.
    it('says so when a setting cannot be saved, and shows the old value again', async () =>
    {
        const store = new MemoryKeyValueStore();
        const settings = await SettingsRepository.load(store);
        jest.spyOn(store, 'setItem').mockRejectedValue(new Error('disk full'));
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const viewModel = new SettingsViewModel(env.repository, settings);
        const messages : string[] = [];
        viewModel.messages.subscribe((message) => messages.push(message));
        viewModel.setShowDescriptions(false);
        await flush();
        expect(messages).toEqual(['That setting could not be saved']);
        expect(settings.current().showDescriptions).toBe(true);
        jest.restoreAllMocks();
    });
});

describe('Editor audit fixes', () =>
{
    afterEach(() =>
    {
        jest.restoreAllMocks();
    });

    async function openExercise(exerciseId : number = 0) : Promise<ExerciseEditorViewModel>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings, exerciseId);
        await until(() => viewModel.current, (value) => !value.loading);
        return viewModel;
    }

    function pyramid(uniformSets : boolean) : Promise<number>
    {
        return env.repository.saveExercise(new Exercise({ name: 'Pyramid', uniformSets, sets: [new ExerciseSet(10, 100), new ExerciseSet(8, 110), new ExerciseSet(6, 120)] }));
    }

    // E1: a saved exercise has no empty rows, so the old "fill the empty rows" rule threw the edit away.
    it('carries an edited uniform row into every set, and set 1 back into the uniform row', async () =>
    {
        const bench = await saveExercise('Bench');
        const viewModel = await openExercise(bench.id);
        viewModel.updateUniform((draft) => ({ ...draft, value: '12', weight: '110' }));
        viewModel.setUniform(false);
        expect(viewModel.current.perSet.map((draft) => [draft.value, draft.weight])).toEqual([['12', '110'], ['12', '110'], ['12', '110']]);
        viewModel.updateSet(0, (draft) => ({ ...draft, value: '15' }));
        viewModel.setUniform(true);
        expect(viewModel.current.uniform.value).toBe('15');
    });

    it('leaves sets that differ alone when the switch is flipped on and off without an edit', async () =>
    {
        const viewModel = await openExercise(await pyramid(false));
        viewModel.setUniform(true);
        expect(viewModel.current.uniform.value).toBe('10');
        viewModel.setUniform(false);
        expect(viewModel.current.perSet.map((draft) => draft.value)).toEqual(['10', '8', '6']);
    });

    // D2 follow-up: a "same values" flag left behind by an older build must not hide sets 2 and 3 and flatten them on save.
    it('opens per set when the stored "same values" flag no longer matches the sets', async () =>
    {
        const id = await pyramid(true);
        const viewModel = await openExercise(id);
        expect(viewModel.current.uniformSets).toBe(false);
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const saved = (await env.repository.getExercise(id)) as Exercise;
        expect(saved.sets.map((set) => set.value)).toEqual([10, 8, 6]);
        expect(saved.uniformSets).toBe(false);
    });

    // E2: the Sec field takes two digits, so "90" has to mean a minute and a half rather than an error.
    it('adds seconds above 59 to the minutes', async () =>
    {
        const viewModel = await openExercise();
        viewModel.setName('Plank');
        viewModel.setMetric(ExerciseMetric.TIME);
        viewModel.setSetCount('1');
        viewModel.updateUniform((draft) => ({ ...draft, seconds: '90' }));
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const saved = (await env.repository.getAllExercises())[0] as Exercise;
        expect(saved.sets.map((set) => set.value)).toEqual([90]);
        const reopened = await openExercise(saved.id);
        expect([reopened.current.uniform.minutes, reopened.current.uniform.seconds]).toEqual(['1', '30']);
    });

    // E3: retyping "3" as "13" passes through "1".
    it('keeps the per-set rows while the set count is retyped', async () =>
    {
        const id = await pyramid(false);
        const viewModel = await openExercise(id);
        viewModel.setSetCount('1');
        expect(viewModel.current.shownSets).toBe(1);
        viewModel.setSetCount('');
        expect(viewModel.current.shownSets).toBe(1);
        viewModel.setSetCount('4');
        expect(viewModel.current.shownSets).toBe(4);
        expect(viewModel.current.perSet.map((draft) => draft.value)).toEqual(['10', '8', '6', '6']);
        viewModel.setSetCount('2');
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        expect(((await env.repository.getExercise(id)) as Exercise).sets.map((set) => set.value)).toEqual([10, 8]);
    });

    // E4
    it('names the field that could not be read', async () =>
    {
        const viewModel = await openExercise();
        viewModel.setName('Squat');
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '1.2.3' }));
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter a valid weight for each set.');
        viewModel.setUniform(false);
        viewModel.updateSet(0, (draft) => ({ ...draft, weight: '100' }));
        viewModel.updateSet(2, (draft) => ({ ...draft, weight: '100' }));
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter a valid weight for set 2.');
        viewModel.updateSet(1, (draft) => ({ ...draft, weight: '', value: '0' }));
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter a valid reps value for set 2.');
    });

    // E5: the buttons stay pressable until the screen has finished closing.
    it('saves a new exercise, routine and schedule once however often Save is pressed', async () =>
    {
        const exerciseEditor = await openExercise();
        exerciseEditor.setName('Row');
        exerciseEditor.updateUniform((draft) => ({ ...draft, value: '8' }));
        exerciseEditor.save();
        exerciseEditor.save();
        await until(() => exerciseEditor.current, (value) => value.saved);
        exerciseEditor.save();
        const row = (await env.repository.getAllExercises())[0] as Exercise;

        const routineEditor = new RoutineEditorViewModel(env.repository);
        await until(() => routineEditor.current, (value) => !value.loading && value.availableExercises.length === 1);
        routineEditor.setName('Pull');
        routineEditor.addSlots([row.id]);
        routineEditor.save();
        await until(() => routineEditor.current, (value) => value.saved);
        routineEditor.save();

        const scheduleEditor = new ScheduleEditorViewModel(env.repository);
        await until(() => scheduleEditor.current, (value) => !value.loading);
        scheduleEditor.setName('Plan');
        scheduleEditor.save();
        await until(() => scheduleEditor.current, (value) => value.saved);
        scheduleEditor.save();
        scheduleEditor.dispose();
        routineEditor.dispose();

        await flush();
        expect((await env.repository.getAllExercises()).map((exercise) => exercise.name)).toEqual(['Row']);
        expect((await env.repository.getAllRoutines()).map((routine) => routine.name)).toEqual(['Pull']);
        expect((await env.repository.getAllSchedules()).map((schedule) => schedule.name)).toEqual(['Plan']);
    });

    // X1: a rejected read used to leave the spinner up for good.
    it('leaves the spinner and offers no form when an item cannot be read', async () =>
    {
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        jest.spyOn(env.repository, 'getExercise').mockRejectedValue(new Error('disk'));
        jest.spyOn(env.repository, 'getRoutine').mockRejectedValue(new Error('disk'));
        jest.spyOn(env.repository, 'getSchedule').mockRejectedValue(new Error('disk'));
        const exerciseEditor = await openExercise(7);
        const routineEditor = new RoutineEditorViewModel(env.repository, 7);
        const scheduleEditor = new ScheduleEditorViewModel(env.repository, 7);
        await until(() => routineEditor.current, (value) => !value.loading);
        await until(() => scheduleEditor.current, (value) => !value.loading);
        expect([exerciseEditor.current.loadFailed, routineEditor.current.loadFailed, scheduleEditor.current.loadFailed]).toEqual([true, true, true]);
        exerciseEditor.setName('Ghost');
        exerciseEditor.save();
        expect(exerciseEditor.current.saving).toBe(false);
        expect(exerciseEditor.current.errorMessage).toBeNull();
        routineEditor.dispose();
        scheduleEditor.dispose();
    });

    // H3: outcomes and paused sessions are kept per routine and day.
    it('refuses a routine that is already on that day', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        const viewModel = new ScheduleEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableRoutines.length === 1);
        viewModel.addRoutine(1, legs.id);
        viewModel.addRoutine(1, legs.id);
        expect(viewModel.current.days[1]?.map((routine) => routine.name)).toEqual(['Legs']);
        expect(viewModel.current.errorMessage).toBe('Legs is already on this day.');
        viewModel.addRoutine(2, legs.id);
        expect(viewModel.current.errorMessage).toBeNull();
        expect(viewModel.current.days[2]?.map((routine) => routine.name)).toEqual(['Legs']);
        viewModel.dispose();
    });

    // S12: the switch flips at once, while the code on screen is still the previous one.
    it('marks the share code as being rebuilt until it matches the progress switch', async () =>
    {
        const legs = await saveRoutine('Legs', [await saveExercise('Squat')]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[legs], [], [], [], [], [], []] }));
        const viewModel = new ShareViewModel(env.repository, 'schedule', id);
        await until(() => viewModel.current, (value) => !value.loading);
        const withoutHistory = viewModel.current.code;
        const pending = viewModel.setIncludeProgress(true);
        expect(viewModel.current.includeProgress).toBe(true);
        expect(viewModel.current.rebuilding).toBe(true);
        expect(viewModel.current.code).toBe(withoutHistory);
        await pending;
        expect(viewModel.current.rebuilding).toBe(false);
    });
});

describe('Home and progress audit fixes', () =>
{
    afterEach(() =>
    {
        jest.restoreAllMocks();
    });

    // H1: the tab screens stay mounted for the life of the process, so nothing else re-reads the date.
    it('moves the dashboard on to the new day when midnight passes while the app stays open', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const arms = await saveRoutine('Arms', [squat]);
        const id = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today.minusDays(7), days: [[legs], [arms], [], [], [], [], []] }));
        await env.repository.setActiveSchedule(id);
        await env.settings.setDateOverride(null);
        const clock = jest.spyOn(Date, 'now').mockReturnValue(new Date(2026, 9, 4, 23, 50).getTime());
        env.settings.refreshToday();
        const viewModel = new HomeViewModel(env.repository, env.settings);
        const states : HomeUiState[] = [];
        const unsubscribe = viewModel.uiState.subscribe((state) => states.push(state));
        const shown = () : [string, string[]] | null =>
        {
            const latest = states[states.length - 1];
            return latest == null ? null : [latest.today.toString(), latest.todayRoutines.map((item) => item.routine.name)];
        };
        await flush();
        expect(shown()).toEqual(['2026-10-04', ['Legs']]);

        clock.mockReturnValue(new Date(2026, 9, 5, 0, 1).getTime());
        expect(env.settings.refreshToday()).toBe(true);
        await flush();
        expect(shown()).toEqual(['2026-10-05', ['Arms']]);
        unsubscribe();
    });

    // P1: a session back-filled for last week is saved now, but the exercise was not trained today.
    it('orders cards by the day last trained rather than by when the session was saved', () =>
    {
        const squat = new Exercise({ id: 1, name: 'Squat' });
        const bench = new Exercise({ id: 2, name: 'Bench' });
        const summaries = new Map<number, ProgressSummary>([
            [1, { exerciseId: 1, sessionCount: 1, lastCompletedAt: 900, lastDate: today.minusDays(7) }],
            [2, { exerciseId: 2, sessionCount: 1, lastCompletedAt: 100, lastDate: today.minusDays(1) }]
        ]);
        const cards = buildProgressCards([squat, bench], summaries, new Map());
        expect(cards.map((card) => [card.exercise.name, card.lastDate?.toString()])).toEqual([['Bench', '2026-10-03'], ['Squat', '2026-09-27']]);
    });

    // P3: 200 reps logged before a switch to time would otherwise be charted, and reported as the record, as 3:20.
    it('charts only the sessions logged in the exercise\'s current metric', () =>
    {
        const plank = new Exercise({ id: 1, name: 'Plank', metric: ExerciseMetric.TIME });
        const reps = entry(1, null, 1, [new ExerciseSet(200, 0)], 1);
        const timed = new ProgressEntry({ ...entry(1, null, 2, [new ExerciseSet(90, 0)], 2), metric: ExerciseMetric.TIME });
        const state = buildExerciseProgress(plank, [reps, timed]);
        expect(state.entries.map((item) => item.id)).toEqual([2]);
        expect(state.otherMetricCount).toBe(1);
        expect(buildExerciseProgress(null, [reps])).toEqual({ loading: false, exercise: null, entries: [], otherMetricCount: 0, rests: [] });
    });

    // P4: plans saved before H3 can hold one routine twice on a day.
    it('gives a routine that is on a day twice a single section', () =>
    {
        const squat = new Exercise({ id: 1, name: 'Squat' });
        const legs = new Routine({ id: 10, name: 'Legs', slots: [new RoutineSlot([squat])] });
        const schedule = new Schedule({ id: 5, name: 'Plan', startDate: today.minusDays(7), days: [[legs, legs], [], [], [], [], [], []] });
        const state = buildDayDetail({ date: today, today, schedule, completions: [], entries: [entry(1, 10, 1, [new ExerciseSet(5, 100)], 1)], exercises: [squat], routines: [legs] });
        expect(state.sections.map((section) => [section.routine.name, section.logged.length, section.notDone.length])).toEqual([['Legs', 1, 0]]);
    });
});

describe('Exercise editor warm-ups, bodyweight and muscle groups', () =>
{
    async function openEditor(exerciseId : number = 0) : Promise<ExerciseEditorViewModel>
    {
        const viewModel = new ExerciseEditorViewModel(env.repository, env.settings, exerciseId);
        await until(() => viewModel.current, (value) => !value.loading);
        return viewModel;
    }

    async function saved(viewModel : ExerciseEditorViewModel) : Promise<Exercise>
    {
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        return (await env.repository.getAllExercises())[0] as Exercise;
    }

    function warmupFields(viewModel : ExerciseEditorViewModel) : string[][]
    {
        return viewModel.current.warmups.map((draft) => [draft.value, draft.weight]);
    }

    it('saves warm-ups in front of the working sets and loads them back as their own list', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setName('Squat');
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '185' }));
        viewModel.addWarmup();
        viewModel.updateWarmup(0, (draft) => ({ ...draft, value: '5', weight: '95', note: ' easy ' }));
        // A new warm-up starts as a copy of the one before it.
        viewModel.addWarmup();
        expect(viewModel.current.warmups[1]).toEqual(viewModel.current.warmups[0]);
        viewModel.updateWarmup(1, (draft) => ({ ...draft, value: '3', weight: '135', note: '' }));
        const squat = await saved(viewModel);
        expect(squat.sets.map((set) => [set.value, set.weight, set.warmup, set.note])).toEqual([
            [5, 95, true, 'easy'],
            [3, 135, true, ''],
            [5, 185, false, ''],
            [5, 185, false, ''],
            [5, 185, false, '']
        ]);
        expect([squat.uniformSets, squat.setCount]).toEqual([true, 3]);

        const editor = await openEditor(squat.id);
        expect([editor.current.setCount, editor.current.uniformSets, editor.current.uniform.weight]).toEqual(['3', true, '185']);
        expect(warmupFields(editor)).toEqual([['5', '95'], ['3', '135']]);
        editor.removeWarmup(0);
        const edited = await saved(editor);
        expect(edited.sets.map((set) => [set.weight, set.warmup])).toEqual([[135, true], [185, false], [185, false], [185, false]]);
    });

    it('suggests warm-ups from the first working set, replacing the ones there', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setBarExercise(true);
        viewModel.addWarmup();
        viewModel.updateUniform((draft) => ({ ...draft, value: '10', weight: '135' }));
        viewModel.suggestWarmups();
        expect(viewModel.current.warmups.map((draft) => [draft.value, draft.weight, draft.perSide])).toEqual([['8', '70', '12.5'], ['5', '95', '25'], ['3', '115', '35']]);
        expect(viewModel.current.errorMessage).toBeNull();
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '225' }));
        viewModel.suggestWarmups();
        expect(warmupFields(viewModel)).toEqual([['5', '115'], ['5', '160'], ['3', '190']]);
    });

    it('suggests from set 1 when the sets differ', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setUniform(false);
        viewModel.updateSet(0, (draft) => ({ ...draft, value: '5', weight: '200' }));
        viewModel.updateSet(1, (draft) => ({ ...draft, value: '3', weight: '300' }));
        viewModel.suggestWarmups();
        expect(warmupFields(viewModel)).toEqual([['5', '100'], ['5', '140'], ['3', '170']]);
    });

    it('says what is missing instead of suggesting from nothing', async () =>
    {
        const viewModel = await openEditor();
        viewModel.suggestWarmups();
        expect(viewModel.current.errorMessage).toBe('Enter the reps and weight of your first working set, then suggest the warm-ups.');
        viewModel.setBarExercise(true);
        viewModel.updateUniform((draft) => ({ ...draft, value: '10', weight: '45' }));
        viewModel.suggestWarmups();
        expect(viewModel.current.errorMessage).toBe('That weight is too light to need warm-up sets.');
        expect(viewModel.current.warmups).toEqual([]);
        // Typing clears the message again.
        viewModel.updateUniform((draft) => ({ ...draft, weight: '135' }));
        expect(viewModel.current.errorMessage).toBeNull();
    });

    it('names the warm-up whose fields cannot be read', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setName('Squat');
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '185' }));
        viewModel.addWarmup();
        viewModel.updateWarmup(0, (draft) => ({ ...draft, value: '5', weight: '95' }));
        viewModel.addWarmup();
        viewModel.updateWarmup(1, (draft) => ({ ...draft, value: '' }));
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter a valid reps value for warm-up 2.');
        viewModel.updateWarmup(1, (draft) => ({ ...draft, value: '3', weight: 'heavy' }));
        viewModel.save();
        expect(viewModel.current.errorMessage).toBe('Enter a valid weight for warm-up 2.');
        expect(await env.repository.getAllExercises()).toHaveLength(0);
    });

    it('stops at eight warm-ups', async () =>
    {
        const viewModel = await openEditor();
        for (let count = 0; count < 12; count++)
        {
            viewModel.addWarmup();
        }
        expect(viewModel.current.warmups).toHaveLength(8);
        viewModel.removeWarmup(20);
        expect(viewModel.current.warmups).toHaveLength(8);
    });

    it('converts the warm-ups with the working sets when the weight unit changes', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setBarExercise(true);
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '225' }));
        viewModel.addWarmup();
        viewModel.updateWarmup(0, (draft) => ({ ...draft, value: '5', weight: '135' }));
        expect(viewModel.current.warmups[0]?.perSide).toBe('45');
        viewModel.setWeightUnit(WeightUnit.KG);
        // Converted weights land on the nearest half, like every weight in the app.
        expect([viewModel.current.uniform.weight, viewModel.current.warmups[0]?.weight, viewModel.current.warmups[0]?.perSide]).toEqual(['102', '61', '20.5']);
        // Typing plates per side on a warm-up fills in its total, as on a working set.
        viewModel.updateWarmup(0, (draft) => ({ ...draft, perSide: '20' }));
        expect(viewModel.current.warmups[0]?.weight).toBe('60');
    });

    it('opens an exercise as "same values" from its working sets, whatever its warm-ups are', async () =>
    {
        const warm = new ExerciseSet(5, 95, '', false, null, true);
        const same = await env.repository.saveExercise(new Exercise({ name: 'Same', sets: [warm, new ExerciseSet(5, 185), new ExerciseSet(5, 185)] }));
        const mixed = await env.repository.saveExercise(new Exercise({ name: 'Mixed', sets: [warm, new ExerciseSet(5, 185), new ExerciseSet(3, 205)] }));
        const first = await openEditor(same);
        expect([first.current.uniformSets, first.current.uniform.value, first.current.uniform.weight, first.current.setCount]).toEqual([true, '5', '185', '2']);
        const second = await openEditor(mixed);
        expect([second.current.uniformSets, second.current.perSet.map((draft) => draft.weight)]).toEqual([false, ['185', '205']]);
    });

    it('lets an exercise be barbell or bodyweight, never both', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setBodyweight(true);
        expect([viewModel.current.bodyweight, viewModel.current.barExercise]).toEqual([true, false]);
        viewModel.setBarExercise(true);
        expect([viewModel.current.bodyweight, viewModel.current.barExercise]).toEqual([false, true]);
        viewModel.setBodyweight(true);
        expect([viewModel.current.bodyweight, viewModel.current.barExercise]).toEqual([true, false]);
        viewModel.setBodyweight(false);
        expect([viewModel.current.bodyweight, viewModel.current.barExercise]).toEqual([false, false]);
    });

    it('saves a bodyweight exercise with nothing added, and one with weight added', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setName('Pull-ups');
        viewModel.setBodyweight(true);
        viewModel.updateUniform((draft) => ({ ...draft, value: '8' }));
        const pullUps = await saved(viewModel);
        expect([pullUps.bodyweight, pullUps.barExercise, pullUps.sets.map((set) => set.weight)]).toEqual([true, false, [0, 0, 0]]);

        const editor = await openEditor(pullUps.id);
        expect(editor.current.bodyweight).toBe(true);
        editor.updateUniform((draft) => ({ ...draft, weight: '25' }));
        const weighted = await saved(editor);
        expect([weighted.bodyweight, weighted.sets.map((set) => set.weight)]).toEqual([true, [25, 25, 25]]);
    });

    it('tags muscle groups in the list\'s own order and loads them back', async () =>
    {
        const viewModel = await openEditor();
        viewModel.setName('Squat');
        viewModel.updateUniform((draft) => ({ ...draft, value: '5', weight: '185' }));
        viewModel.toggleMuscleGroup(MuscleGroup.QUADS);
        viewModel.toggleMuscleGroup(MuscleGroup.CHEST);
        viewModel.toggleMuscleGroup(MuscleGroup.GLUTES);
        expect(viewModel.current.muscleGroups).toEqual([MuscleGroup.CHEST, MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        viewModel.toggleMuscleGroup(MuscleGroup.CHEST);
        const squat = await saved(viewModel);
        expect(squat.muscleGroups).toEqual([MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        expect((await openEditor(squat.id)).current.muscleGroups).toEqual([MuscleGroup.GLUTES, MuscleGroup.QUADS]);
    });
});

describe('Exercise list muscle filter', () =>
{
    async function saveTagged(name : string, ...muscleGroups : MuscleGroup[]) : Promise<Exercise>
    {
        const id = await env.repository.saveExercise(Exercise.uniform({ name, sets: 3, value: 8, weight: 100, muscleGroups }));
        return (await env.repository.getExercise(id)) as Exercise;
    }

    it('offers only the groups in use, in the list\'s own order', () =>
    {
        const exercises = [new Exercise({ name: 'Squat', muscleGroups: [MuscleGroup.QUADS, MuscleGroup.GLUTES] }), new Exercise({ name: 'Bench', muscleGroups: [MuscleGroup.CHEST] }), new Exercise({ name: 'Mystery' })];
        expect(groupsInUse(exercises)).toEqual([MuscleGroup.CHEST, MuscleGroup.GLUTES, MuscleGroup.QUADS]);
        expect(groupsInUse([])).toEqual([]);
        expect(activeFilter(MuscleGroup.CHEST, [MuscleGroup.CHEST])).toBe(MuscleGroup.CHEST);
        expect(activeFilter(MuscleGroup.CORE, [MuscleGroup.CHEST])).toBeNull();
        expect(activeFilter(null, [MuscleGroup.CHEST])).toBeNull();
    });

    it('narrows a search to one muscle group', () =>
    {
        const exercises = [new Exercise({ name: 'Back Squat', muscleGroups: [MuscleGroup.QUADS] }), new Exercise({ name: 'Split Squat', muscleGroups: [MuscleGroup.GLUTES] }), new Exercise({ name: 'Bench' })];
        expect(filterExercises(exercises, 'squat', MuscleGroup.QUADS).map((exercise) => exercise.name)).toEqual(['Back Squat']);
        expect(filterExercises(exercises, '', MuscleGroup.GLUTES).map((exercise) => exercise.name)).toEqual(['Split Squat']);
        expect(filterExercises(exercises, 'bench', MuscleGroup.GLUTES)).toEqual([]);
        expect(filterExercises(exercises, 'squat', null)).toHaveLength(2);
    });

    it('filters the list and reports the groups to offer', async () =>
    {
        await saveTagged('Bench', MuscleGroup.CHEST, MuscleGroup.TRICEPS);
        await saveTagged('Squat', MuscleGroup.QUADS);
        await saveTagged('Mystery');
        const viewModel = new ExerciseListViewModel(env.repository, env.settings);
        const all = await firstValue(viewModel.uiState);
        expect(all.muscleGroups).toEqual([MuscleGroup.CHEST, MuscleGroup.TRICEPS, MuscleGroup.QUADS]);
        expect([all.exercises.length, all.totalCount, all.muscleFilter]).toEqual([3, 3, null]);
        viewModel.setMuscleFilter(MuscleGroup.TRICEPS);
        const filtered = await firstValue(viewModel.uiState);
        expect([filtered.exercises.map((exercise) => exercise.name), filtered.totalCount, filtered.muscleFilter]).toEqual([['Bench'], 3, MuscleGroup.TRICEPS]);
        viewModel.setQuery('squ');
        expect((await firstValue(viewModel.uiState)).exercises).toEqual([]);
        viewModel.setMuscleFilter(null);
        expect((await firstValue(viewModel.uiState)).exercises.map((exercise) => exercise.name)).toEqual(['Squat']);
    });

    // A filter left on after its chip disappeared would hide the whole list with nothing to switch it off.
    it('drops a filter once no exercise carries its group any more', async () =>
    {
        const squat = await saveTagged('Squat', MuscleGroup.QUADS);
        await saveTagged('Bench', MuscleGroup.CHEST);
        const viewModel = new ExerciseListViewModel(env.repository, env.settings);
        viewModel.setMuscleFilter(MuscleGroup.QUADS);
        expect((await firstValue(viewModel.uiState)).exercises.map((exercise) => exercise.name)).toEqual(['Squat']);
        await env.repository.saveExercise(squat.copy({ muscleGroups: [] }));
        const state = await firstValue(viewModel.uiState);
        expect([state.muscleFilter, state.muscleGroups, state.exercises.map((exercise) => exercise.name)]).toEqual([null, [MuscleGroup.CHEST], ['Bench', 'Squat']]);
    });

    it('keeps the tags, warm-ups and bodyweight flag on a duplicate', async () =>
    {
        const id = await env.repository.saveExercise(new Exercise({ name: 'Dips', bodyweight: true, muscleGroups: [MuscleGroup.CHEST], sets: [new ExerciseSet(5, 0, '', false, null, true), new ExerciseSet(8, 25)] }));
        const dips = (await env.repository.getExercise(id)) as Exercise;
        await new ExerciseListViewModel(env.repository, env.settings).duplicate(dips);
        const copy = (await env.repository.getAllExercises()).find((exercise) => exercise.name === 'Dips (copy)') as Exercise;
        expect([copy.bodyweight, copy.muscleGroups, copy.sets]).toEqual([true, [MuscleGroup.CHEST], dips.sets]);
        expect(copy.syncId).not.toBe(dips.syncId);
    });
});

describe('Routine editor supersets', () =>
{
    async function editorWith(...names : string[]) : Promise<RoutineEditorViewModel>
    {
        const exercises : Exercise[] = [];
        for (const name of names)
        {
            exercises.push(await saveExercise(name));
        }
        const viewModel = new RoutineEditorViewModel(env.repository);
        await until(() => viewModel.current, (value) => !value.loading && value.availableExercises.length === names.length);
        viewModel.setName('Legs');
        viewModel.addSlots(exercises.map((exercise) => exercise.id));
        return viewModel;
    }

    function groups(viewModel : RoutineEditorViewModel) : number[]
    {
        return slotGroups(viewModel.current.slots);
    }

    function names(viewModel : RoutineEditorViewModel) : string[]
    {
        return viewModel.current.slots.map((slot) => slot.options.map((option) => option.name).join('/'));
    }

    it('links neighbours into a superset, grows it into a circuit and splits it again', async () =>
    {
        const viewModel = await editorWith('Squat', 'Curl', 'Raise');
        expect(groups(viewModel)).toEqual([0, 0, 0]);
        viewModel.linkWithNext(1);
        expect(groups(viewModel)).toEqual([0, 1, 1]);
        viewModel.linkWithNext(0);
        expect(groups(viewModel)).toEqual([1, 1, 1]);
        viewModel.unlinkFromNext(0);
        expect(groups(viewModel)).toEqual([0, 1, 1]);
        // The last slot has nothing below it to link with.
        viewModel.linkWithNext(2);
        expect(groups(viewModel)).toEqual([0, 1, 1]);
    });

    it('saves the links and loads them back for editing', async () =>
    {
        const viewModel = await editorWith('Squat', 'Curl', 'Raise');
        viewModel.linkWithNext(1);
        viewModel.save();
        await until(() => viewModel.current, (value) => value.saved);
        const routine = (await env.repository.getAllRoutines())[0] as Routine;
        expect(routine.groups).toEqual([0, 1, 1]);
        const editor = new RoutineEditorViewModel(env.repository, routine.id);
        await until(() => editor.current, (value) => !value.loading && value.slots.length === 3);
        expect(groups(editor)).toEqual([0, 1, 1]);
        editor.unlinkFromNext(1);
        editor.save();
        await until(() => editor.current, (value) => value.saved);
        expect(((await env.repository.getRoutine(routine.id)) as Routine).hasSupersets).toBe(false);
    });

    it('keeps a superset through a reorder inside it and ends it when a member moves away', async () =>
    {
        const viewModel = await editorWith('Curl', 'Raise', 'Squat');
        viewModel.linkWithNext(0);
        viewModel.moveSlot(0, 1);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Raise', 'Curl', 'Squat'], [1, 1, 0]]);
        viewModel.moveSlot(0, 2);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Curl', 'Squat', 'Raise'], [0, 0, 0]]);
    });

    it('takes a slot that is moved into the middle of a superset into it', async () =>
    {
        const viewModel = await editorWith('Curl', 'Raise', 'Squat');
        viewModel.linkWithNext(0);
        viewModel.moveSlot(2, 1);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Curl', 'Squat', 'Raise'], [1, 1, 1]]);
    });

    it('ends a superset that is left with one exercise', async () =>
    {
        const viewModel = await editorWith('Curl', 'Raise', 'Squat');
        viewModel.linkWithNext(0);
        viewModel.linkWithNext(1);
        viewModel.removeSlot(1);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Curl', 'Squat'], [1, 1]]);
        viewModel.removeSlot(0);
        expect(groups(viewModel)).toEqual([0]);
    });

    it('keeps a slot\'s link when its alternatives change, and tidies up when a slot is emptied into another', async () =>
    {
        const viewModel = await editorWith('Curl', 'Raise', 'Squat');
        const [curl, , squat] = viewModel.current.slots.map((slot) => slot.options[0] as Exercise);
        viewModel.linkWithNext(0);
        // Squat becomes an alternative to the raise: its own slot goes and the superset stays.
        viewModel.addOption(1, squat.id);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Curl', 'Raise/Squat'], [1, 1]]);
        viewModel.removeOption(1, 0);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Curl', 'Squat'], [1, 1]]);
        // The curl moves in as an alternative too, which leaves a single slot and so no superset.
        viewModel.addOption(1, curl.id);
        expect([names(viewModel), groups(viewModel)]).toEqual([['Squat/Curl'], [0]]);
    });

    it('adds new slots on their own, after any superset', async () =>
    {
        const viewModel = await editorWith('Curl', 'Raise');
        viewModel.linkWithNext(0);
        const lunge = await saveExercise('Lunge');
        await until(() => viewModel.current, (value) => value.availableExercises.length === 3);
        viewModel.addSlots([lunge.id]);
        expect(groups(viewModel)).toEqual([1, 1, 0]);
    });
});

describe('Home week summary and usual times', () =>
{
    // Today is a Sunday: legs are planned for Sundays and arms for Mondays, starting two weeks ago.
    async function plan() : Promise<{ legs : Routine; arms : Routine; scheduleId : number }>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const arms = await saveRoutine('Arms', [squat]);
        const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today.minusDays(14), days: [[legs], [arms], [], [], [], [], []] }));
        await env.repository.setActiveSchedule(scheduleId);
        return { legs, arms, scheduleId };
    }

    async function finish(routine : Routine, date : LocalDate, durationSeconds : number | null, status : CompletionStatus = CompletionStatus.COMPLETED) : Promise<void>
    {
        const times = durationSeconds == null ? undefined : { startedAt: date.toEpochMillisAtStartOfDay(), durationSeconds };
        await env.repository.recordCompletion(date, null, routine.id, routine.name, status, times);
    }

    it('measures the week against the plan and counts the streak', async () =>
    {
        const { legs, arms } = await plan();
        await finish(legs, today.minusDays(7), 3000);
        await finish(arms, today.minusDays(6), 1800);
        await finish(legs, today, 3300);
        const state = await firstValue(new HomeViewModel(env.repository, env.settings).uiState);
        expect(state.week).toEqual({ done: 1, planned: 2, extra: 0, trainingSeconds: 3300, streak: 3 });
        expect(state.todayRoutines[0]?.usual).toEqual({ seconds: 3150, samples: 2 });
        expect(state.usualByRoutine.get(arms.id)).toEqual({ seconds: 1800, samples: 1 });
        expect(state.usualByRoutine.size).toBe(2);
    });

    it('breaks the streak at a planned workout that was missed', async () =>
    {
        const { legs } = await plan();
        // Last Monday's arms were never done.
        await finish(legs, today.minusDays(7), 3000);
        await finish(legs, today, null);
        const state = await firstValue(new HomeViewModel(env.repository, env.settings).uiState);
        expect([state.week.streak, state.week.trainingSeconds, state.week.done]).toEqual([1, 0, 1]);
    });

    it('has no streak without an active schedule, and counts what was trained', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const before = await firstValue(new HomeViewModel(env.repository, env.settings).uiState);
        expect(before.week).toEqual({ done: 0, planned: 0, extra: 0, trainingSeconds: 0, streak: null });
        await finish(legs, today, 1500);
        const after = await firstValue(new HomeViewModel(env.repository, env.settings).uiState);
        expect(after.week).toEqual({ done: 0, planned: 0, extra: 1, trainingSeconds: 1500, streak: null });
        expect(after.usualByRoutine.get(legs.id)).toEqual({ seconds: 1500, samples: 1 });
    });

    it('updates as soon as a workout is finished', async () =>
    {
        const { legs } = await plan();
        const viewModel = new HomeViewModel(env.repository, env.settings);
        const seen : number[] = [];
        const unsubscribe = viewModel.uiState.subscribe((state) => seen.push(state.week.done));
        await flush();
        await finish(legs, today, 1200);
        await flush();
        unsubscribe();
        expect([seen[0], seen[seen.length - 1]]).toEqual([0, 1]);
    });

    it('only takes finished, timed workouts as a routine\'s usual length', () =>
    {
        const legs = new Routine({ id: 4, name: 'Legs' });
        const make = (status : CompletionStatus, durationSeconds : number | null) : WorkoutCompletion =>
            new WorkoutCompletion({ date: today, scheduleId: null, routineId: 4, routineName: 'Legs', status, completedAt: 0, durationSeconds });
        expect(usualDurations([legs], [make(CompletionStatus.PARTIAL, 900), make(CompletionStatus.COMPLETED, null)]).size).toBe(0);
        expect(usualDurations([legs], [make(CompletionStatus.COMPLETED, 2400)]).get(4)).toEqual({ seconds: 2400, samples: 1 });
    });
});

describe('Insights, rest charts and late finishes', () =>
{
    const at = (base : number, seconds : number) : ExerciseSet => new ExerciseSet(5, 100, '', false, base + seconds * 1000);

    it('feeds the insights tab from logged workouts and sets', async () =>
    {
        const id = await env.repository.saveExercise(Exercise.uniform({ name: 'Bench', sets: 3, value: 8, weight: 100, muscleGroups: [MuscleGroup.CHEST] }));
        const push = await saveRoutine('Push', [(await env.repository.getExercise(id)) as Exercise]);
        const lastThursday = today.minusDays(3);
        await env.repository.recordCompletion(lastThursday, null, push.id, 'Push', CompletionStatus.COMPLETED, { startedAt: 1, durationSeconds: 2400 });
        await env.repository.recordCompletion(today, null, push.id, 'Push', CompletionStatus.COMPLETED, { startedAt: 2, durationSeconds: 3000 });
        const done = new ExerciseSet(8, 100);
        await env.repository.recordProgress(entry(id, push.id, 10, [new ExerciseSet(5, 45, '', false, null, true), done, done, done]));
        await env.repository.recordProgress(new ProgressEntry({ ...entry(id, push.id, 5, [done, done]), date: lastThursday }));
        const state = await firstValue(new InsightsViewModel(env.repository, env.settings).uiState);
        expect([state.loading, state.today]).toEqual([false, today]);
        expect(state.weeks).toHaveLength(8);
        expect(state.weeks.slice(-2).map((week) => [week.weekStart.toString(), week.seconds, week.workouts])).toEqual([['2026-09-27', 2400, 1], ['2026-10-04', 3000, 1]]);
        expect(state.routines.map((routine) => [routine.name, routine.workouts.length, routine.usual.seconds, routine.lastSeconds])).toEqual([['Push', 2, 2700, 3000]]);
        expect(state.muscles).toEqual([{ group: MuscleGroup.CHEST, thisWeek: 3, lastWeek: 2 }]);

        // A week on, this week's sets are last week's.
        await env.settings.setDateOverride(today.plusDays(7));
        const later = await firstValue(new InsightsViewModel(env.repository, env.settings).uiState);
        expect(later.muscles).toEqual([{ group: MuscleGroup.CHEST, thisWeek: 0, lastWeek: 3 }]);
        expect(later.weeks[later.weeks.length - 1]).toEqual({ weekStart: today.plusDays(7), seconds: 0, workouts: 0 });
    });

    it('charts the average rest of each timed session', () =>
    {
        const base = today.toEpochMillisAtStartOfDay();
        const timed = entry(1, null, 5, [at(base, 0), at(base, 200), at(base, 400)], 1);
        const untimed = new ProgressEntry({ ...entry(1, null, 6, [new ExerciseSet(5, 100), new ExerciseSet(5, 100)], 2), date: today.plusDays(1) });
        expect(buildRestPoints([timed, untimed], new Map())).toEqual([{ date: today, seconds: 200 }]);
        // In a superset the rest runs from the partner's set, which was done in between.
        expect(buildRestPoints([timed], new Map([[today.toString(), [base + 120_000, base + 330_000]]]))).toEqual([{ date: today, seconds: 75 }]);
        // Another day's sets are not this day's neighbours.
        expect(buildRestPoints([timed], new Map([[today.plusDays(1).toString(), [base + 120_000]]]))).toEqual([{ date: today, seconds: 200 }]);
    });

    it('leaves a session with only warm-ups out of an exercise\'s charts', () =>
    {
        const squat = new Exercise({ id: 1, name: 'Squat' });
        const onlyWarmups = entry(1, null, 1, [new ExerciseSet(5, 95, '', false, null, true), new ExerciseSet(5, 185, '', true)], 1);
        const worked = entry(1, null, 2, [new ExerciseSet(5, 95, '', false, null, true), new ExerciseSet(5, 185)], 2);
        const state = buildExerciseProgress(squat, [onlyWarmups, worked]);
        expect(state.entries.map((item) => item.id)).toEqual([2]);
        expect(state.otherMetricCount).toBe(0);
    });

    it('streams an exercise\'s rests with its superset partner\'s set times', async () =>
    {
        const curl = await saveExercise('Curl');
        const raise = await saveExercise('Raise');
        const base = today.toEpochMillisAtStartOfDay();
        await env.repository.recordProgress(entry(curl.id, null, base + 500_000, [at(base, 0), at(base, 200)]));
        await env.repository.recordProgress(entry(raise.id, null, base + 600_000, [at(base, 120), at(base, 330)]));
        const state = await firstValue(new ExerciseProgressViewModel(env.repository, curl.id).uiState);
        expect(state.rests).toEqual([{ date: today, seconds: 80 }]);
    });

    describe('a workout that was never marked finished', () =>
    {
        const yesterday : LocalDate = today.minusDays(1);
        const evening : number = yesterday.toEpochMillisAtStartOfDay() + 18 * 3_600_000;

        // Legs (squat, then lunge) planned for Saturdays, which is yesterday.
        async function trainedYesterday(both : boolean) : Promise<{ viewModel : DayDetailViewModel; legs : Routine; scheduleId : number }>
        {
            const squat = await saveExercise('Squat');
            const lunge = await saveExercise('Lunge');
            const legs = await saveRoutine('Legs', [squat], [lunge]);
            const scheduleId = await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today.minusDays(14), days: [[], [], [], [], [], [], [legs]] }));
            await env.repository.setActiveSchedule(scheduleId);
            const log = (exercise : Exercise, startedAt : number, sets : ExerciseSet[]) : Promise<number> =>
                env.repository.recordProgress(new ProgressEntry({ ...entry(exercise.id, legs.id, startedAt + 600_000, sets), date: yesterday, scheduleId, startedAt, durationSeconds: 600 }));
            await log(squat, evening, [at(evening, 120), at(evening, 540)]);
            if (both)
            {
                await log(lunge, evening + 700_000, [at(evening, 900), at(evening, 1500)]);
            }
            return { viewModel: new DayDetailViewModel(env.repository, env.settings, yesterday), legs, scheduleId };
        }

        it('can be marked finished from the day log, timed from its logged sets', async () =>
        {
            const { viewModel, legs, scheduleId } = await trainedYesterday(false);
            const before = await firstValue(viewModel.uiState);
            const section = before.sections[0] as RoutineSection;
            expect([section.status, section.routineExists, allSlotsLogged(section)]).toEqual([null, true, false]);
            expect(canMarkFinished(section, yesterday, today)).toBe(true);
            await viewModel.markFinished(section, before.scheduleId);
            const [completion] = await env.repository.getCompletionsForDate(yesterday);
            expect([completion.status, completion.startedAt, completion.completedAt, completion.durationSeconds]).toEqual([CompletionStatus.PARTIAL, evening, evening + 540_000, 540]);
            expect([completion.scheduleId, completion.routineId, completion.routineName]).toEqual([scheduleId, legs.id, 'Legs']);
            await flush();
            const after = await firstValue(viewModel.uiState);
            expect(after.sections[0]?.status).toBe(CompletionStatus.PARTIAL);
            expect(canMarkFinished(after.sections[0] as RoutineSection, yesterday, today)).toBe(false);
        });

        it('counts as completed when nothing of the routine was left undone', async () =>
        {
            const { viewModel } = await trainedYesterday(true);
            const state = await firstValue(viewModel.uiState);
            const section = state.sections[0] as RoutineSection;
            expect(allSlotsLogged(section)).toBe(true);
            await viewModel.markFinished(section, state.scheduleId);
            const [completion] = await env.repository.getCompletionsForDate(yesterday);
            expect([completion.status, completion.startedAt, completion.completedAt, completion.durationSeconds]).toEqual([CompletionStatus.COMPLETED, evening, evening + 1_500_000, 1500]);
        });

        it('is offered only for an earlier day, a routine that still exists and something logged', async () =>
        {
            const { viewModel, legs } = await trainedYesterday(false);
            const section = (await firstValue(viewModel.uiState)).sections[0] as RoutineSection;
            expect(canMarkFinished(section, today, today)).toBe(false);
            expect(canMarkFinished({ ...section, logged: [] }, yesterday, today)).toBe(false);
            expect(canMarkFinished({ ...section, status: CompletionStatus.SKIPPED }, yesterday, today)).toBe(false);
            await env.repository.deleteRoutine(legs.id);
            await flush();
            const orphaned = await firstValue(viewModel.uiState);
            expect(orphaned.sections.every((item) => !canMarkFinished(item, yesterday, today))).toBe(true);
        });

        it('gets the time of the marking when its sets carry no times', async () =>
        {
            const squat = await saveExercise('Squat');
            const legs = await saveRoutine('Legs', [squat]);
            await env.repository.recordProgress(new ProgressEntry({ ...entry(squat.id, legs.id, 5, [new ExerciseSet(5, 100)]), date: yesterday }));
            const viewModel = new DayDetailViewModel(env.repository, env.settings, yesterday);
            const state = await firstValue(viewModel.uiState);
            await viewModel.markFinished(state.sections[0] as RoutineSection, state.scheduleId);
            const [completion] = await env.repository.getCompletionsForDate(yesterday);
            expect([completion.status, completion.startedAt, completion.durationSeconds, completion.completedAt]).toEqual([CompletionStatus.COMPLETED, null, null, env.clock.now()]);
        });
    });

    it('corrects when a finished workout ended', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        const startedAt = new Date(2026, 9, 4, 18, 0, 0).getTime();
        // Marked done four hours after it began, though it was over within the hour.
        await env.repository.recordCompletion(today, null, legs.id, 'Legs', CompletionStatus.COMPLETED, { startedAt, durationSeconds: 4 * 3600 }, startedAt + 4 * 3_600_000);
        const viewModel = new DayDetailViewModel(env.repository, env.settings, today);
        const completion = (await firstValue(viewModel.uiState)).sections[0]?.completion as WorkoutCompletion;
        const now = startedAt + 5 * 3_600_000;
        expect(viewModel.endAt(completion, { hour: 17, minute: 0 }, now)).toBeNull();
        expect(viewModel.endAt(completion, { hour: 23, minute: 30 }, now)).toBeNull();
        const moved = viewModel.endAt(completion, { hour: 18, minute: 50 }, now);
        expect(moved).toEqual({ completedAt: startedAt + 3_000_000, durationSeconds: 3000 });
        await viewModel.moveEnd(completion, moved as MovedEnd);
        await flush();
        const after = (await firstValue(viewModel.uiState)).sections[0]?.completion as WorkoutCompletion;
        expect([after.startedAt, after.completedAt, after.durationSeconds, after.status]).toEqual([startedAt, startedAt + 3_000_000, 3000, CompletionStatus.COMPLETED]);
    });

    it('cannot move the end of a workout that was logged without a clock', async () =>
    {
        const squat = await saveExercise('Squat');
        const legs = await saveRoutine('Legs', [squat]);
        await env.repository.recordCompletion(today, null, legs.id, 'Legs', CompletionStatus.COMPLETED);
        const viewModel = new DayDetailViewModel(env.repository, env.settings, today);
        const completion = (await firstValue(viewModel.uiState)).sections[0]?.completion as WorkoutCompletion;
        expect(viewModel.endAt(completion, { hour: 8, minute: 0 }, env.clock.now())).toBeNull();
    });
});
