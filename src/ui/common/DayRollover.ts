import { useEffect } from 'react';
import { AppState } from 'react-native';
import { SettingsRepository } from '../../data/settings/SettingsRepository';

// How often an open app checks whether the calendar day has changed. The check is a date comparison, and a short poll avoids a day-long timer, which Android delays or drops.
const CHECK_MILLIS : number = 30_000;

// Moves the whole app on to the new day when midnight passes while it is running. The poll covers an app left open on screen; returning to the foreground covers the hours JavaScript timers did not run.
export function useDayRollover(settings : SettingsRepository) : void
{
    useEffect(() =>
    {
        const timer = setInterval(() => settings.refreshToday(), CHECK_MILLIS);
        const subscription = AppState.addEventListener('change', (state) =>
        {
            if (state === 'active')
            {
                settings.refreshToday();
            }
        });
        return () =>
        {
            clearInterval(timer);
            subscription.remove();
        };
    }, [settings]);
}
