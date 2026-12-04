import { LocalDate } from '../domain/model/LocalDate';
import { WorkoutRepository } from './repository/WorkoutRepository';
import { SettingsRepository } from './settings/SettingsRepository';

// Drops paused sessions from earlier days that can no longer be resumed. A fresh install deliberately starts empty; the sample plan is only added from Settings.
export async function runStartupTasks(repository : WorkoutRepository, settings : SettingsRepository, today : LocalDate = LocalDate.now()) : Promise<void>
{
    try
    {
        const current = settings.current();
        const effectiveYesterday = (current.dateOverride ?? today).minusDays(1);
        const realYesterday = today.minusDays(1);
        await repository.pruneSessionsBefore(effectiveYesterday.isAfter(realYesterday) ? realYesterday : effectiveYesterday);
    }
    catch (error)
    {
        console.warn('Startup tasks failed', error);
    }
}
