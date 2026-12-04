import { Observable, Unsubscribe, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine } from '../../domain/model/Routine';
import { emptyWeek, Schedule } from '../../domain/model/Schedule';
import { Disposable } from '../common/AppContext';

/*
 * ScheduleEditorState
 * Form state for the schedule editor: name, date range, the seven day lists, and the routine pool for the picker.
 */
export interface ScheduleEditorState
{
    loading : boolean;
    missing : boolean;
    isEdit : boolean;
    name : string;
    startDate : LocalDate;
    endDate : LocalDate | null;
    days : (readonly Routine[])[];
    makeActive : boolean;
    availableRoutines : Routine[];
    nameError : boolean;
    errorMessage : string | null;
    saving : boolean;
    saved : boolean;
}

export function initialScheduleEditorState() : ScheduleEditorState
{
    return {
        loading: true,
        missing: false,
        isEdit: false,
        name: '',
        startDate: LocalDate.now(),
        endDate: null,
        days: emptyWeek(),
        makeActive: true,
        availableRoutines: [],
        nameError: false,
        errorMessage: null,
        saving: false,
        saved: false
    };
}

/*
 * ScheduleEditorViewModel
 * Builds a weekly plan. Any day may hold several routines in order; an empty day is a rest day. New schedules default to becoming active when none exists yet.
 */
export class ScheduleEditorViewModel implements Disposable
{
    private readonly subject : ValueSubject<ScheduleEditorState> = new ValueSubject(initialScheduleEditorState());
    private readonly routinesSubscription : Unsubscribe;
    private disposed : boolean = false;

    constructor(private readonly repository : WorkoutRepository, private readonly scheduleId : number = 0)
    {
        this.routinesSubscription = repository.observeRoutines().subscribe((routines) => this.update((state) => ({ ...state, availableRoutines: routines })));
        void this.load();
    }

    get state() : Observable<ScheduleEditorState>
    {
        return this.subject;
    }

    get current() : ScheduleEditorState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.disposed = true;
        this.routinesSubscription();
    }

    private update(transform : (state : ScheduleEditorState) => ScheduleEditorState) : void
    {
        if (!this.disposed)
        {
            this.subject.update(transform);
        }
    }

    private async load() : Promise<void>
    {
        if (this.scheduleId === 0)
        {
            const hasActive = (await this.repository.getActiveSchedule()) != null;
            this.update((state) => ({ ...state, loading: false, makeActive: !hasActive }));
            return;
        }
        const schedule = await this.repository.getSchedule(this.scheduleId);
        if (schedule == null)
        {
            this.update((state) => ({ ...state, loading: false, missing: true }));
            return;
        }
        this.update((state) => ({
            ...state,
            loading: false,
            isEdit: true,
            name: schedule.name,
            startDate: schedule.startDate,
            endDate: schedule.endDate,
            days: schedule.days.map((day) => [...day]),
            makeActive: schedule.isActive
        }));
    }

    setName(value : string) : void
    {
        this.update((state) => ({ ...state, name: value, nameError: false, errorMessage: null }));
    }

    // An end date before the new start no longer makes sense, so it is dropped rather than silently moved.
    setStartDate(date : LocalDate) : void
    {
        this.update((state) => ({ ...state, startDate: date, endDate: state.endDate != null && !state.endDate.isBefore(date) ? state.endDate : null }));
    }

    setEndDate(date : LocalDate | null) : void
    {
        this.update((state) => ({ ...state, endDate: date == null ? null : (date.isBefore(state.startDate) ? state.startDate : date) }));
    }

    setMakeActive(active : boolean) : void
    {
        this.update((state) => ({ ...state, makeActive: active }));
    }

    addRoutine(dayIndex : number, routineId : number) : void
    {
        this.update((state) =>
        {
            const routine = state.availableRoutines.find((candidate) => candidate.id === routineId);
            if (routine == null)
            {
                return state;
            }
            const days = [...state.days];
            days[dayIndex] = [...(days[dayIndex] ?? []), routine];
            return { ...state, days, errorMessage: null };
        });
    }

    removeRoutine(dayIndex : number, position : number) : void
    {
        this.update((state) =>
        {
            const days = [...state.days];
            days[dayIndex] = (days[dayIndex] ?? []).filter((_, index) => index !== position);
            return { ...state, days };
        });
    }

    moveRoutine(dayIndex : number, from : number, to : number) : void
    {
        this.update((state) =>
        {
            const day = [...(state.days[dayIndex] ?? [])];
            if (from < 0 || from >= day.length || to < 0 || to >= day.length)
            {
                return state;
            }
            const [item] = day.splice(from, 1);
            if (item != null)
            {
                day.splice(to, 0, item);
            }
            const days = [...state.days];
            days[dayIndex] = day;
            return { ...state, days };
        });
    }

    save() : void
    {
        const state = this.current;
        if (state.saving)
        {
            return;
        }
        const name = state.name.trim();
        if (name.length === 0)
        {
            this.update((current) => ({ ...current, nameError: true, errorMessage: 'Give the schedule a name.' }));
            return;
        }
        const schedule = new Schedule({
            id: this.scheduleId,
            name,
            isActive: state.makeActive,
            startDate: state.startDate,
            endDate: state.endDate,
            days: state.days
        });
        this.update((current) => ({ ...current, saving: true }));
        void this.persist(schedule, state.makeActive);
    }

    private async persist(schedule : Schedule, makeActive : boolean) : Promise<void>
    {
        try
        {
            const id = await this.repository.saveSchedule(schedule);
            // Turning the active flag off on an edited schedule has to clear it explicitly because saveSchedule only sets it on.
            if (this.scheduleId !== 0 && !makeActive)
            {
                const active = await this.repository.getActiveSchedule();
                if (active?.id === id)
                {
                    await this.repository.setActiveSchedule(null);
                }
            }
            this.update((current) => ({ ...current, saving: false, saved: true }));
        }
        catch (error)
        {
            console.warn('Saving the schedule failed', error);
            this.update((current) => ({ ...current, saving: false, errorMessage: 'Could not save the schedule.' }));
        }
    }
}
