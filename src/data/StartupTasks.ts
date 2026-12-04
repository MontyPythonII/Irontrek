import { LocalDate } from '../domain/model/LocalDate';
import { WorkoutRepository } from './repository/WorkoutRepository';
import * as SampleData from './sample/SampleData';
import { SettingsRepository } from './settings/SettingsRepository';

// Seeds the sample plan on a brand-new install and drops paused sessions from earlier days that can no longer be resumed.
export async function runStartupTasks(repository : WorkoutRepository, settings : SettingsRepository, today : LocalDate = LocalDate.now()) : Promise<void>
{
    try
    {
        const current = settings.current();
        if (!current.sampleSeeded)
        {
            if (await repository.isEmpty())
            {
                await SampleData.seed(repository, true, today);
            }
            await settings.setSampleSeeded(true);
        }
        const effectiveYesterday = (current.dateOverride ?? today).minusDays(1);
        const realYesterday = today.minusDays(1);
        await repository.pruneSessionsBefore(effectiveYesterday.isAfter(realYesterday) ? realYesterday : effectiveYesterday);
    }
    catch (error)
    {
        console.warn('Startup tasks failed', error);
    }
}
