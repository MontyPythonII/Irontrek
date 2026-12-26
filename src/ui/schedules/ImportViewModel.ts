import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import * as ShareCodec from '../../data/share/ShareCodec';
import * as Formatters from '../../domain/logic/Formatters';
import { isUpToDate, ScheduleUpdateSummary } from '../../domain/logic/ScheduleSync';
import { LocalDate } from '../../domain/model/LocalDate';
import { Schedule } from '../../domain/model/Schedule';
import { Disposable } from '../common/AppContext';

// How the copy an update would land on was found: it carries the code's sync id, it has the same name, or the user picked it.
export type UpdateTargetMatch = 'linked' | 'name' | 'chosen';

// A schedule on this phone that a scanned code could update.
export interface ScheduleChoice
{
    readonly id : number;
    readonly name : string;
}

// The schedule a scanned code would update, and whether that would be its first update from this sender (the sender's plan wins) rather than a merge.
export interface UpdateTarget extends ScheduleChoice
{
    readonly match : UpdateTargetMatch;
    readonly firstUpdate : boolean;
}

/*
 * ImportUiState
 * The pasted code, what it decodes to, which of this phone's schedules it would update (and the others it could update instead), and the outcome of importing it. linkedCopyId is the schedule that already carries the code's sync id, if any. importedMessage means the code is in and there is nothing left to do; importError is a failed attempt that can be retried.
 */
export interface ImportUiState
{
    code : string;
    payload : ShareCodec.SharePayload | null;
    error : string | null;
    target : UpdateTarget | null;
    choices : readonly ScheduleChoice[];
    linkedCopyId : number | null;
    updateExisting : boolean;
    activateSchedule : boolean;
    importing : boolean;
    importedMessage : string | null;
    importError : string | null;
}

export function initialImportState() : ImportUiState
{
    return {
        code: '',
        payload: null,
        error: null,
        target: null,
        choices: [],
        linkedCopyId: null,
        updateExisting: false,
        activateSchedule: true,
        importing: false,
        importedMessage: null,
        importError: null
    };
}

function failureText(failure : unknown) : string
{
    return failure instanceof Error && failure.message.length > 0 ? failure.message : String(failure);
}

interface CopyLookup
{
    readonly target : UpdateTarget | null;
    readonly choices : readonly ScheduleChoice[];
    readonly linkedCopyId : number | null;
}

const NO_COPIES : CopyLookup = { target: null, choices: [], linkedCopyId: null };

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
 * Decodes a share code into a preview and either imports it as new exercises, routines and optionally a schedule (with the sender's history when the code carries it), or updates one of this phone's schedules in place: the copy linked to the code, else one with the same name, else any the user picks.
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
        this.update((state) => ({ ...state, code: value, payload: null, error: null, ...NO_COPIES, updateExisting: false, importedMessage: null, importError: null }));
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
        this.update((state) => ({ ...state, updateExisting: enabled && state.target != null }));
    }

    // Picking a schedule also selects updating it, since that is the only reason to pick one.
    async chooseTarget(scheduleId : number) : Promise<void>
    {
        const state = this.current;
        const choice = state.choices.find((candidate) => candidate.id === scheduleId);
        if (state.payload?.kind !== 'schedule' || choice == null)
        {
            return;
        }
        try
        {
            const target = await this.describeTarget(choice, scheduleId === state.linkedCopyId ? 'linked' : 'chosen', state.payload.schedule);
            this.update((current) => current.code !== state.code ? current : { ...current, target, updateExisting: true, importError: null });
        }
        catch (failure)
        {
            this.update((current) => current.code !== state.code ? current : { ...current, importError: `That schedule could not be opened: ${failureText(failure)}` });
        }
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
        if (this.disposed)
        {
            return;
        }
        const copies = payload?.kind === 'schedule' ? await this.lookUpCopies(payload.schedule) : NO_COPIES;
        this.update((state) => state.code !== code ? state : { ...state, payload, error, ...copies, updateExisting: copies.target != null });
    }

    // The linked copy is the natural target; failing that, a same-named schedule is most likely the same plan brought over some other way.
    private async lookUpCopies(schedule : Schedule) : Promise<CopyLookup>
    {
        try
        {
            const linked = await this.repository.findScheduleBySyncId(schedule.syncId);
            const existing = linked ?? await this.repository.findScheduleByName(schedule.name);
            const choices = (await this.repository.getAllSchedules()).map((item) => ({ id: item.id, name: item.name }));
            const target = existing == null ? null : await this.describeTarget(existing, linked != null ? 'linked' : 'name', schedule);
            return { target, choices, linkedCopyId: linked?.id ?? null };
        }
        catch (failure)
        {
            console.warn('Looking up an existing copy failed', failure);
            return NO_COPIES;
        }
    }

    private async describeTarget(choice : ScheduleChoice, match : UpdateTargetMatch, incoming : Schedule) : Promise<UpdateTarget>
    {
        const firstUpdate = await this.repository.isFirstScheduleUpdate(choice.id, incoming);
        return { id: choice.id, name: choice.name, match, firstUpdate };
    }

    // A code is imported once: a second press, or one after it succeeded, does nothing, while a failed attempt can be repeated. The outcome is only shown against the code it belongs to; if the text changed while the write ran, the screen is already about another code.
    async import() : Promise<void>
    {
        const state = this.current;
        const payload = state.payload;
        if (payload == null || state.importing || state.importedMessage != null)
        {
            return;
        }
        this.update((current) => ({ ...current, importing: true, importError: null }));
        let outcome : Partial<ImportUiState>;
        try
        {
            outcome = { importedMessage: await this.store(payload, state) };
        }
        catch (failure)
        {
            const importError = `${state.target != null && state.updateExisting ? 'Update' : 'Import'} failed: ${failureText(failure)}`;
            outcome = { importError, ...(payload.kind === 'schedule' ? await this.refreshCopies(payload.schedule, state.target) : {}) };
        }
        this.update((current) => current.code !== state.code ? { ...current, importing: false } : { ...current, importing: false, ...outcome });
    }

    // The usual reason an update fails is that its target is gone, so the choices are read again before a retry. A target that still exists stays the user's choice; one that does not is replaced by whatever the lookup finds now.
    private async refreshCopies(schedule : Schedule, target : UpdateTarget | null) : Promise<Partial<ImportUiState>>
    {
        const copies = await this.lookUpCopies(schedule);
        const stillThere = target != null && copies.choices.some((choice) => choice.id === target.id);
        return stillThere ? { choices: copies.choices, linkedCopyId: copies.linkedCopyId } : { ...copies, updateExisting: copies.target != null };
    }

    private async store(payload : ShareCodec.SharePayload, state : ImportUiState) : Promise<string>
    {
        if (payload.kind === 'routine')
        {
            await this.repository.importRoutine(payload.routine);
            return `Imported routine "${payload.routine.name}"`;
        }
        if (state.target != null && state.updateExisting)
        {
            const summary = await this.repository.updateSharedSchedule(state.target.id, payload.schedule, { dated: payload.dated });
            return describeUpdate(state.target.name, summary);
        }
        // A second, separate copy must not share sync ids with the linked one, or later updates could not tell them apart.
        await this.repository.importSchedule(payload.schedule, { activate: state.activateSchedule, history: payload.history, linked: state.linkedCopyId == null });
        const sessions = sessionCount(payload);
        const withHistory = sessions > 0 ? ` with ${Formatters.count(sessions, 'exercise log')}` : '';
        return `Imported schedule "${payload.schedule.name}"${withHistory}`;
    }
}
