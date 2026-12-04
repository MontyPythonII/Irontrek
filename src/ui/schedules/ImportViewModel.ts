import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import * as ShareCodec from '../../data/share/ShareCodec';
import { LocalDate } from '../../domain/model/LocalDate';
import { Disposable } from '../common/AppContext';

/*
 * ImportUiState
 * The pasted code, what it decodes to, and the outcome of importing it.
 */
export interface ImportUiState
{
    code : string;
    payload : ShareCodec.SharePayload | null;
    error : string | null;
    activateSchedule : boolean;
    importing : boolean;
    importedMessage : string | null;
}

export function initialImportState() : ImportUiState
{
    return { code: '', payload: null, error: null, activateSchedule: true, importing: false, importedMessage: null };
}

/*
 * ImportViewModel
 * Decodes a share code into a preview and imports it as new exercises, routines, and optionally a schedule.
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
        this.update((state) => ({ ...state, code: value, payload: null, error: null, importedMessage: null }));
        if (value.trim().length === 0)
        {
            return;
        }
        setTimeout(() =>
        {
            let payload : ShareCodec.SharePayload | null = null;
            let error : string | null = null;
            try
            {
                payload = ShareCodec.decode(value, this.today());
            }
            catch (failure)
            {
                error = failure instanceof Error && failure.message.length > 0 ? failure.message : 'This code could not be read.';
            }
            this.update((state) => state.code !== value ? state : { ...state, payload, error });
        }, 0);
    }

    setActivateSchedule(enabled : boolean) : void
    {
        this.update((state) => ({ ...state, activateSchedule: enabled }));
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
            if (payload.kind === 'routine')
            {
                await this.repository.importRoutine(payload.routine);
                message = `Imported routine "${payload.routine.name}"`;
            }
            else
            {
                await this.repository.importSchedule(payload.schedule, state.activateSchedule);
                message = `Imported schedule "${payload.schedule.name}"`;
            }
        }
        catch (failure)
        {
            message = `Import failed: ${failure instanceof Error ? failure.message : String(failure)}`;
        }
        this.update((current) => ({ ...current, importing: false, importedMessage: message }));
    }
}
