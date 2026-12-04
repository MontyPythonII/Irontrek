import { mapObservable, Observable } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { Schedule } from '../../domain/model/Schedule';
import { Disposable } from '../common/AppContext';

/*
 * ScheduleListUiState
 * All schedules, active one first.
 */
export interface ScheduleListUiState
{
    loading : boolean;
    schedules : Schedule[];
}

export function initialScheduleListState() : ScheduleListUiState
{
    return { loading: true, schedules: [] };
}

/*
 * ScheduleListViewModel
 * Reactive schedule list with activate, duplicate, and delete actions.
 */
export class ScheduleListViewModel implements Disposable
{
    readonly uiState : Observable<ScheduleListUiState>;

    constructor(private readonly repository : WorkoutRepository)
    {
        this.uiState = mapObservable(repository.observeSchedules(), (schedules) : ScheduleListUiState => ({ loading: false, schedules }));
    }

    dispose() : void
    {
    }

    setActive(schedule : Schedule, active : boolean) : Promise<void>
    {
        return this.repository.setActiveSchedule(active ? schedule.id : null);
    }

    delete(schedule : Schedule, deleteUnusedContent : boolean) : Promise<void>
    {
        return this.repository.deleteSchedule(schedule.id, deleteUnusedContent);
    }

    // A copy gets its own sync id so scanning the sender's next share updates the original, never the copy.
    async duplicate(schedule : Schedule) : Promise<void>
    {
        await this.repository.saveSchedule(schedule.copy({ id: 0, syncId: '', isActive: false, name: `${schedule.name} (copy)` }));
    }
}
