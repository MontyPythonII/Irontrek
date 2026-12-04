import { act, screen, waitFor, within } from '@testing-library/react-native';
import * as ShareCodec from '../../data/share/ShareCodec';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry } from '../../domain/model/Tracking';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { pressId, pressTab, renderApp, typeInto } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';

const today : LocalDate = LocalDate.of(2026, 10, 5);
const WAIT = { timeout: 3000 };

let env : TestEnvironment;

// Paper animates tab switches, switches, radios and outlined labels on real timers. A tab screen ignores presses until its switch finishes, and frames landing outside act surface as warnings after the test has asserted.
async function settleAnimations() : Promise<void>
{
    await act(async () =>
    {
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });
}

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(today);
});

afterEach(() =>
{
    env.executor.close();
});

describe('Sharing a schedule', () =>
{
    it('adds the sender\'s progress only after the toggle is switched on', async () =>
    {
        const squatId = await env.repository.saveExercise(Exercise.uniform({ name: 'Squat', sets: 3, value: 5, weight: 225 }));
        const squat = (await env.repository.getExercise(squatId)) as Exercise;
        const legsId = await env.repository.saveRoutine(new Routine({ name: 'Legs', slots: [RoutineSlot.single(squat)] }));
        const legs = (await env.repository.getRoutine(legsId)) as Routine;
        await env.repository.saveSchedule(new Schedule({ name: 'Plan', startDate: today, days: [[], [legs], [], [], [], [], []] }));
        await env.repository.recordProgress(new ProgressEntry({
            exerciseId: squatId,
            routineId: legsId,
            scheduleId: null,
            date: today,
            completedAt: 1,
            metric: ExerciseMetric.REPS,
            weightUnit: WeightUnit.LBS,
            distanceUnit: DistanceUnit.METERS,
            sets: [new ExerciseSet(5, 225)]
        }));

        await renderApp(env);
        await pressTab('Schedules');
        await settleAnimations();
        await pressId('scheduleMenu-Plan');
        await pressId('menuShare');
        expect((await screen.findByTestId('shareSummary', {}, WAIT)).props.children).toBe('1/7 training days · 1 routines');
        await pressId('includeProgressToggle');
        await waitFor(() => expect(screen.getByTestId('shareSummary').props.children).toBe('1/7 training days · 1 routines · 1 exercise log'), WAIT);
        await settleAnimations();
    });

    it('offers to update the copy already on the phone, or import a new one', async () =>
    {
        const squat = Exercise.uniform({ name: 'Squat', sets: 3, value: 5, weight: 225 }).copy({ syncId: '00000000000000a1' });
        const legs = new Routine({ syncId: '00000000000000b1', name: 'Legs', slots: [RoutineSlot.single(squat)] });
        const plan = new Schedule({ syncId: '00000000000000c1', name: 'Plan', startDate: today, days: [[], [legs], [], [], [], [], []] });
        await env.repository.importSchedule(plan, { activate: true });
        const changed = ShareCodec.encodeSchedule(plan.copy({ days: plan.days.map((day, index) => index === 3 ? [legs] : day) }));

        await renderApp(env);
        await pressTab('Schedules');
        await settleAnimations();
        await pressId('importAction');
        await typeInto('shareCodeInput', changed);
        expect(await screen.findByTestId('linkedSchedule', {}, WAIT)).toBeTruthy();
        expect(within(screen.getByTestId('importButton')).getByText('Update my copy')).toBeTruthy();
        expect(screen.queryByTestId('activateToggle')).toBeNull();

        await pressId('importModeCopy');
        expect(await screen.findByTestId('activateToggle', {}, WAIT)).toBeTruthy();
        await pressId('importModeUpdate');
        await waitFor(() => expect(screen.queryByTestId('activateToggle')).toBeNull(), WAIT);

        await pressId('importButton');
        expect((await screen.findByTestId('importedMessage', {}, WAIT)).props.children).toBe('Updated "Plan": weekly plan updated');
        const schedules = await env.repository.getAllSchedules();
        expect(schedules).toHaveLength(1);
        expect(schedules[0].days[3].map((routine) => routine.name)).toEqual(['Legs']);
        await settleAnimations();
    });
});
