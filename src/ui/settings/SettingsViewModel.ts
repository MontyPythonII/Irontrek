import { Observable, Signal } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import * as SampleData from '../../data/sample/SampleData';
import { AccentPalette, SettingsRepository, ThemeMode, UserSettings } from '../../data/settings/SettingsRepository';
import * as BackupCodec from '../../data/share/BackupCodec';
import { LocalDate } from '../../domain/model/LocalDate';
import { WeightUnit } from '../../domain/model/Units';
import { Disposable } from '../common/AppContext';

/*
 * PendingAction
 * Destructive or heavyweight actions that need a confirmation dialog before running; a restore carries the backup text it will apply.
 */
export type PendingAction =
    | { kind : 'loadSample' }
    | { kind : 'resetDefaults' }
    | { kind : 'clearProgress' }
    | { kind : 'deleteAll' }
    | { kind : 'restore'; json : string };

export interface ConfirmText
{
    title : string;
    message : string;
    confirmLabel : string;
    destructive : boolean;
}

export function confirmText(action : PendingAction) : ConfirmText
{
    switch (action.kind)
    {
        case 'loadSample':
            return { title: 'Load sample plan?', message: 'A starter schedule with routines and exercises will be added alongside your current data.', confirmLabel: 'Add', destructive: false };
        case 'resetDefaults':
            return { title: 'Reset exercise defaults?', message: 'Every exercise will use its first set\'s value and weight for all sets.', confirmLabel: 'Reset', destructive: true };
        case 'clearProgress':
            return { title: 'Clear workout history?', message: 'All logged sessions, completions, and paused workouts will be deleted. Exercises, routines, and schedules stay.', confirmLabel: 'Clear', destructive: true };
        case 'deleteAll':
            return { title: 'Delete all data?', message: 'Everything will be removed permanently. Consider making a backup first.', confirmLabel: 'Delete', destructive: true };
        case 'restore':
            return { title: 'Restore backup?', message: 'Your current data will be replaced with the contents of this file.', confirmLabel: 'Restore', destructive: true };
    }
}

// The backup file name carries the real calendar date, not the developer override, so files sort by when they were made.
export function backupFileName(today : LocalDate = LocalDate.now()) : string
{
    return `irontrek-backup-${today.toString()}.json`;
}

function errorMessage(error : unknown, fallback : string) : string
{
    return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

/*
 * SettingsViewModel
 * Exposes the settings stream and every settings action, including whole-database backup and restore. Outcomes are reported through a message signal the screen shows as snackbars.
 */
export class SettingsViewModel implements Disposable
{
    readonly uiState : Observable<UserSettings>;
    readonly messages : Signal<string> = new Signal<string>();

    constructor(private readonly repository : WorkoutRepository, private readonly settings : SettingsRepository)
    {
        this.uiState = settings.settings;
    }

    dispose() : void
    {
    }

    current() : UserSettings
    {
        return this.settings.current();
    }

    // The repository has already put the switch back when storage refused a change; this tells the user why it moved.
    private save(change : Promise<void>) : void
    {
        change.catch((error : unknown) =>
        {
            console.warn('Saving a setting failed', error);
            this.messages.emit('That setting could not be saved');
        });
    }

    setThemeMode(mode : ThemeMode) : void
    {
        this.save(this.settings.setThemeMode(mode));
    }

    setDynamicColor(enabled : boolean) : void
    {
        this.save(this.settings.setDynamicColor(enabled));
    }

    setAccent(accent : AccentPalette) : void
    {
        this.save(this.settings.setAccent(accent));
    }

    setDefaultWeightUnit(unit : WeightUnit) : void
    {
        this.save(this.settings.setDefaultWeightUnit(unit));
    }

    setShowDescriptions(enabled : boolean) : void
    {
        this.save(this.settings.setShowDescriptions(enabled));
    }

    setAutoStartRestTimer(enabled : boolean) : void
    {
        this.save(this.settings.setAutoStartRestTimer(enabled));
    }

    setKeepScreenOn(enabled : boolean) : void
    {
        this.save(this.settings.setKeepScreenOn(enabled));
    }

    setSoundCues(enabled : boolean) : void
    {
        this.save(this.settings.setSoundCues(enabled));
    }

    setHapticCues(enabled : boolean) : void
    {
        this.save(this.settings.setHapticCues(enabled));
    }

    setRememberAlternativeChoice(enabled : boolean) : void
    {
        this.save(this.settings.setRememberAlternativeChoice(enabled));
    }

    setBackgroundTimerAlerts(enabled : boolean) : void
    {
        this.save(this.settings.setBackgroundTimerAlerts(enabled));
    }

    setBarWeightPerSide(enabled : boolean) : void
    {
        this.save(this.settings.setBarWeightPerSide(enabled));
    }

    setDateOverride(date : LocalDate | null) : void
    {
        this.save(this.settings.setDateOverride(date));
    }

    // Runs a confirmed action; failures surface as a message instead of an unhandled rejection.
    async perform(action : PendingAction) : Promise<void>
    {
        try
        {
            switch (action.kind)
            {
                case 'loadSample':
                    await SampleData.seed(this.repository, true);
                    this.messages.emit('Sample plan added');
                    return;
                case 'resetDefaults':
                    await this.repository.resetExerciseDefaults();
                    this.messages.emit('Exercise defaults reset');
                    return;
                case 'clearProgress':
                    await this.repository.clearAllProgress();
                    this.messages.emit('All workout history cleared');
                    return;
                case 'deleteAll':
                    await this.repository.deleteEverything();
                    this.messages.emit('All data deleted');
                    return;
                case 'restore':
                    await this.restoreBackup(action.json);
                    return;
            }
        }
        catch (error)
        {
            this.messages.emit(errorMessage(error, 'Something went wrong'));
        }
    }

    // Serialises the whole database; the screen writes the result to the file the user picked.
    async buildBackup(now : number = Date.now()) : Promise<string>
    {
        const [exercises, routines, schedules, completions, progress] = await Promise.all([
            this.repository.getAllExercises(),
            this.repository.getAllRoutines(),
            this.repository.getAllSchedules(),
            this.repository.getAllCompletions(),
            this.repository.getAllProgress()
        ]);
        return BackupCodec.encode({ exportedAt: now, exercises, routines, schedules, completions, progress });
    }

    async restoreBackup(json : string) : Promise<void>
    {
        try
        {
            const data = BackupCodec.decode(json);
            await this.repository.restoreEverything(data.exercises, data.routines, data.schedules, data.completions, data.progress);
            this.messages.emit(`Backup restored: ${data.exercises.length} exercises, ${data.routines.length} routines, ${data.schedules.length} schedules`);
        }
        catch (error)
        {
            this.messages.emit(errorMessage(error, 'Could not read that backup file'));
        }
    }

    notify(message : string) : void
    {
        this.messages.emit(message);
    }
}
