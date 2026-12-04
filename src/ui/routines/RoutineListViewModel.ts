import { combineObservables, Observable } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import { Routine } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { Disposable } from '../common/AppContext';

/*
 * RoutineListUiState
 * Routines plus the active schedule so a workout started from the list is attributed to the right schedule.
 */
export interface RoutineListUiState
{
    loading : boolean;
    routines : Routine[];
    activeSchedule : Schedule | null;
    showDescriptions : boolean;
}

export function initialRoutineListState() : RoutineListUiState
{
    return { loading: true, routines: [], activeSchedule: null, showDescriptions: true };
}

/*
 * RoutineListViewModel
 * Reactive routine library with duplicate and delete actions.
 */
export class RoutineListViewModel implements Disposable
{
    readonly uiState : Observable<RoutineListUiState>;

    constructor(private readonly repository : WorkoutRepository, settings : SettingsRepository)
    {
        this.uiState = combineObservables(
            [repository.observeRoutines(), repository.observeActiveSchedule(), settings.settings] as const,
            (routines, schedule, userSettings) : RoutineListUiState => ({ loading: false, routines, activeSchedule: schedule, showDescriptions: userSettings.showDescriptions })
        );
    }

    dispose() : void
    {
    }

    delete(routine : Routine) : Promise<void>
    {
        return this.repository.deleteRoutine(routine.id);
    }

    // A copy gets its own sync id so a re-shared plan only ever updates the original.
    async duplicate(routine : Routine) : Promise<void>
    {
        await this.repository.saveRoutine(routine.copy({ id: 0, syncId: '', name: `${routine.name} (copy)` }));
    }
}
