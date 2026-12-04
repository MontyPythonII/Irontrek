import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import * as ShareCodec from '../../data/share/ShareCodec';
import * as Formatters from '../../domain/logic/Formatters';
import { isUpToDate, ScheduleUpdateSummary } from '../../domain/logic/ScheduleSync';
import { LocalDate } from '../../domain/model/LocalDate';
import { Schedule } from '../../domain/model/Schedule';
import { Disposable } from '../common/AppContext';

// The recipient's existing copy of a scanned schedule, found through the schedule's sync id.
export interface LinkedSchedule
{
    readonly id : number;
    readonly name : string;
}

/*
 * ImportUiState
 * The pasted code, what it decodes to, whether this phone already holds a copy of that schedule, and the outcome of importing it.
 */
export interface ImportUiState
{
    code : string;
    payload : ShareCodec.SharePayload | null;
    error : string | null;
    linked : LinkedSchedule | null;
    updateExisting : boolean;
    activateSchedule : boolean;
    importing : boolean;
    importedMessage : string | null;
}

export function initialImportState() : ImportUiState
{
    return { code: '', payload: null, error: null, linked: null, updateExisting: false, activateSchedule: true, importing: false, importedMessage: null };
}

// The result line after an update, naming only what actually changed.
export function describeUpdate(name : string, summary : ScheduleUpdateSummary) : string
{
    if (isUpToDate(summary))
    {
        return `"${name}" is already up to date`;
    }
    const parts : string[] = [];
    const add = (amount : number, noun : string, verb : string) : void =>
    {
        if (amount > 0)
        {
            parts.push(`${Formatters.count(amount, noun)} ${verb}`);
        }
    };
    add(summary.exercisesChanged, 'exercise', 'updated');
    add(summary.exercisesAdded, 'exercise', 'added');
    add(summary.routinesChanged, 'routine', 'updated');
    add(summary.routinesAdded, 'routine', 'added');
    if (summary.assignmentsAdded > 0 || summary.detailsChanged)
    {
        parts.push('weekly plan updated');
    }
    return `Updated "${name}": ${parts.join(', ')}`;
}

export function sessionCount(payload : ShareCodec.SharePayload | null) : number
{
    return payload?.kind === 'schedule' ? (payload.history?.progress.length ?? 0) : 0;
}

/*
 * ImportViewModel
 * Decodes a share code into a preview and either imports it as new exercises, routines and optionally a schedule (with the sender's history when the code carries it), or, when this phone already holds that schedule, updates the existing copy in place.
 */
export class ImportViewModel implements Disposable
{
    private readonly subject : ValueSubject<ImportUiState> = new ValueSubject(initialImportState());
    private disposed : boolean = false;

    constructor(private readonly repository : WorkoutRepository, initialCode : string = '', private readonly today : () => LocalDate = () => LocalDate.now())
    {
        if (initialCode.trim().length > 0)
        {
            this.setCode(initialCode);
        }
    }

    get state() : Observable<ImportUiState>
    {
        return this.subject;
    }

    get current() : ImportUiState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.disposed = true;
    }

    private update(transform : (state : ImportUiState) => ImportUiState) : void
    {
        if (!this.disposed)
        {
            this.subject.update(transform);
        }
    }

    // Decoding is deferred a tick so typing stays responsive; a result is dropped if the text changed meanwhile.
    setCode(value : string) : void
    {
        this.update((state) => ({ ...state, code: value, payload: null, error: null, linked: null, updateExisting: false, importedMessage: null }));
        if (value.trim().length === 0)
        {
            return;
        }
        setTimeout(() => void this.resolve(value), 0);
    }

    setActivateSchedule(enabled : boolean) : void
    {
        this.update((state) => ({ ...state, activateSchedule: enabled }));
    }

    setUpdateExisting(enabled : boolean) : void
    {
        this.update((state) => ({ ...state, updateExisting: enabled && state.linked != null }));
    }

    // The preview and the existing-copy check land together, so Import can never run as a fresh import before the app knows an update was possible.
    private async resolve(code : string) : Promise<void>
    {
        let payload : ShareCodec.SharePayload | null = null;
        let error : string | null = null;
        try
        {
            payload = ShareCodec.decode(code, this.today());
        }
        catch (failure)
        {
            error = failure instanceof Error && failure.message.length > 0 ? failure.message : 'This code could not be read.';
        }
        const linked = payload?.kind === 'schedule' ? await this.findLinked(payload.schedule) : null;
        this.update((state) => state.code !== code ? state : { ...state, payload, error, linked, updateExisting: linked != null });
    }

    private async findLinked(schedule : Schedule) : Promise<LinkedSchedule | null>
    {
        try
        {
            const existing = await this.repository.findScheduleBySyncId(schedule.syncId);
            return existing == null ? null : { id: existing.id, name: existing.name };
        }
        catch (failure)
        {
            console.warn('Looking up an existing copy failed', failure);
            return null;
        }
    }

    async import() : Promise<void>
    {
        const state = this.current;
        const payload = state.payload;
        if (payload == null || state.importing)
        {
            return;
        }
        this.update((current) => ({ ...current, importing: true }));
        let message : string;
        try
        {
            message = await this.store(payload, state);
        }
        catch (failure)
        {
            message = `Import failed: ${failure instanceof Error ? failure.message : String(failure)}`;
        }
        this.update((current) => ({ ...current, importing: false, importedMessage: message }));
    }

    private async store(payload : ShareCodec.SharePayload, state : ImportUiState) : Promise<string>
    {
        if (payload.kind === 'routine')
        {
            await this.repository.importRoutine(payload.routine);
            return `Imported routine "${payload.routine.name}"`;
        }
        if (state.linked != null && state.updateExisting)
        {
            const summary = await this.repository.updateSharedSchedule(state.linked.id, payload.schedule);
            return describeUpdate(state.linked.name, summary);
        }
        // A second, separate copy must not share sync ids with the linked one, or later updates could not tell them apart.
        await this.repository.importSchedule(payload.schedule, { activate: state.activateSchedule, history: payload.history, linked: state.linked == null });
        const sessions = sessionCount(payload);
        const withHistory = sessions > 0 ? ` with ${Formatters.count(sessions, 'exercise log')}` : '';
        return `Imported schedule "${payload.schedule.name}"${withHistory}`;
    }
}
