import * as ShareCodec from '../../data/share/ShareCodec';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ProgressSummary, SparklinePoint, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { createTestEnvironment, firstValue, flush, TestEnvironment } from '../../testSupport/TestDatabase';
import { ExerciseEditorViewModel } from '../exercises/ExerciseEditorViewModel';
import { ExerciseListViewModel, filterExercises } from '../exercises/ExerciseListViewModel';
import { HomeViewModel } from '../home/HomeViewModel';
import { buildDayDetail, buildProgressCards, DayDetailViewModel, ExerciseProgressViewModel, groupByDate, ProgressGridViewModel } from '../progress/ProgressViewModels';
import { RoutineEditorViewModel } from '../routines/RoutineEditorViewModel';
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
});
