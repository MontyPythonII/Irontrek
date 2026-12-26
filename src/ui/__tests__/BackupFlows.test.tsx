import { act, screen, waitFor } from '@testing-library/react-native';
import { LocalDate } from '../../domain/model/LocalDate';
import { pressId, renderApp } from '../../testSupport/RenderApp';
import { createTestEnvironment, TestEnvironment } from '../../testSupport/TestDatabase';
import { SaveOutcome, saveTextDocument } from '../common/Documents';

// The real helpers reach for the file system, the share sheet and the native module; only what the Settings screen does with the outcome is under test.
jest.mock('../common/Documents', () => ({
    TEXT_DOCUMENT_TYPES: [],
    pickTextDocument: jest.fn(async () => null),
    saveTextDocument: jest.fn()
}));

const save = saveTextDocument as jest.MockedFunction<typeof saveTextDocument>;
const WAIT = { timeout: 3000 };

let env : TestEnvironment;

async function settleAnimations() : Promise<void>
{
    await act(async () =>
    {
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });
}

async function openSettings() : Promise<void>
{
    await renderApp(env);
    await pressId('settingsButton');
    await screen.findByTestId('backupRow', {}, WAIT);
}

beforeEach(async () =>
{
    env = await createTestEnvironment();
    await env.settings.setDateOverride(LocalDate.of(2026, 10, 5));
    save.mockReset();
});

afterEach(() =>
{
    env.executor.close();
});

describe('Backing up', () =>
{
    it('says the backup was saved when the file was written', async () =>
    {
        save.mockResolvedValue('saved');
        await openSettings();
        await pressId('backupRow');
        expect(await screen.findByText('Backup saved', {}, WAIT)).toBeTruthy();
        expect(save).toHaveBeenCalledWith(expect.stringMatching(/^irontrek-backup-\d{4}-\d{2}-\d{2}\.json$/), 'application/json', expect.stringContaining('"type": "backup"'));
        await settleAnimations();
    });

    // T1: the share sheet used off Android does not report what the user did, and cancelling the picker saves nothing.
    it.each<SaveOutcome>(['shared', 'cancelled'])('does not claim a backup was saved when the outcome is "%s"', async (outcome) =>
    {
        save.mockResolvedValue(outcome);
        await openSettings();
        await pressId('backupRow');
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1), WAIT);
        await settleAnimations();
        expect(screen.queryByText('Backup saved')).toBeNull();
    });

    // N5: a second tap used to open a second picker and abandon the first request, leaving an empty file behind.
    it('ignores the row while a backup is still being saved', async () =>
    {
        let finish : (outcome : SaveOutcome) => void = () => undefined;
        save.mockImplementation(() => new Promise<SaveOutcome>((resolve) =>
        {
            finish = resolve;
        }));
        await openSettings();
        await pressId('backupRow');
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1), WAIT);
        await pressId('backupRow');
        await settleAnimations();
        expect(save).toHaveBeenCalledTimes(1);
        await act(async () => finish('saved'));
        expect(await screen.findByText('Backup saved', {}, WAIT)).toBeTruthy();
        await pressId('backupRow');
        await waitFor(() => expect(save).toHaveBeenCalledTimes(2), WAIT);
        await settleAnimations();
    });

    it('reports a failed backup', async () =>
    {
        save.mockRejectedValue(new Error('No space left'));
        await openSettings();
        await pressId('backupRow');
        expect(await screen.findByText('Backup failed: No space left', {}, WAIT)).toBeTruthy();
        await settleAnimations();
    });
});
