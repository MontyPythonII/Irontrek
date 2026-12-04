import { screen } from '@testing-library/react-native';
import * as SampleData from '../../data/sample/SampleData';
import { LocalDate } from '../../domain/model/LocalDate';
import { pressTab, renderApp } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';

// A Monday, so the sample plan has a routine scheduled.
const today : LocalDate = LocalDate.of(2026, 10, 5);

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

describe('App shell', () =>
{
    it('opens on Home and switches tabs', async () =>
    {
        await SampleData.seed(env.repository, true, today);
        await renderApp(env);
        expect(await screen.findByText('Iron Trek')).toBeTruthy();
        await pressTab('Exercises');
        expect(await screen.findByTestId('exerciseSearch')).toBeTruthy();
    });
});
