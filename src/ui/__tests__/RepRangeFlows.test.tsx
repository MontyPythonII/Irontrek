import { act, screen, waitFor } from '@testing-library/react-native';
import { Exercise, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { pressId, pressTab, renderApp, typeInto } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';

const today : LocalDate = LocalDate.of(2026, 10, 5);

let env : TestEnvironment;

// Paper animates selections and outlined labels on real timers; letting those frames land inside act stops them surfacing as warnings after the test has asserted.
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

describe('Suggested rep range', () =>
{
    it('offers the range fields only for rep exercises', async () =>
    {
        await renderApp(env);
        await pressTab('Exercises');
        await pressId('newExerciseFab');
        expect(await screen.findByTestId('repRangeMin')).toBeTruthy();
        await pressId('metric-time');
        await waitFor(() => expect(screen.queryByTestId('repRangeCard')).toBeNull());
        await settleAnimations();
    });

    it('shows the range above the reps but logs whatever count is entered', async () =>
    {
        const curlId = await env.repository.saveExercise(Exercise.uniform({ name: 'Curl', sets: 1, value: 10, weight: 30, repRange: new RepRange(8, 12) }));
        const curl = (await env.repository.getExercise(curlId)) as Exercise;
        await env.repository.saveRoutine(new Routine({ name: 'Arms', slots: [RoutineSlot.single(curl)] }));
        await renderApp(env);
        await pressTab('Routines');
        await pressId('startRoutine-Arms');
        await pressId('slot1-start');
        expect((await screen.findByTestId('s1set1-repRange')).props.children).toBe('Suggested 8–12 reps');

        await typeInto('s1set1-value', '20');
        await pressId('s1set1-done');
        await waitFor(() => expect(screen.queryByTestId('s1set1-repRange')).toBeNull());
        await pressId('slot1-complete');
        await waitFor(async () => expect((await env.repository.getAllProgress()).map((entry) => entry.sets[0].value)).toEqual([20]));
    });
});
