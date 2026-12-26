import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { encodeQr, QrMatrix } from '../../data/share/QrMatrix';
import * as ShareCodec from '../../data/share/ShareCodec';
import * as Formatters from '../../domain/logic/Formatters';
import { Disposable } from '../common/AppContext';
import { ShareKind } from '../navigation/Routes';

/*
 * ShareUiState
 * The share code for a routine or schedule plus an optional QR rendering of it, and whether a schedule's code carries the sender's workout history. rebuilding is on while the code shown no longer matches the progress switch, so it must not be copied or sent yet.
 */
export interface ShareUiState
{
    loading : boolean;
    title : string;
    summary : string;
    code : string;
    qr : QrMatrix | null;
    qrTooLarge : boolean;
    canIncludeProgress : boolean;
    includeProgress : boolean;
    rebuilding : boolean;
    error : string | null;
}

export function initialShareState() : ShareUiState
{
    return {
        loading: true,
        title: '',
        summary: '',
        code: '',
        qr: null,
        qrTooLarge: false,
        canIncludeProgress: false,
        includeProgress: false,
        rebuilding: false,
        error: null
    };
}

interface BuiltShare
{
    title : string;
    summary : string;
    code : string;
}

/*
 * ShareViewModel
 * Encodes a routine or schedule as a share code and its QR matrix. A schedule can optionally carry the sender's progress logs and workout calendar (off by default); large plans and most codes with history exceed QR capacity, in which case only the text code is offered.
 */
export class ShareViewModel implements Disposable
{
    private readonly subject : ValueSubject<ShareUiState>;
    private disposed : boolean = false;
    private generation : number = 0;

    constructor(private readonly repository : WorkoutRepository, private readonly kind : ShareKind, private readonly id : number)
    {
        this.subject = new ValueSubject({ ...initialShareState(), canIncludeProgress: kind === 'schedule' });
        void this.load();
    }

    get state() : Observable<ShareUiState>
    {
        return this.subject;
    }

    get current() : ShareUiState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.disposed = true;
    }

    // The previous code stays on screen while the new one is built, so the toggle does not flash a spinner. It is flagged as being rebuilt meanwhile, because it no longer says what the switch does.
    setIncludeProgress(enabled : boolean) : Promise<void>
    {
        if (!this.current.canIncludeProgress || this.current.includeProgress === enabled)
        {
            return Promise.resolve();
        }
        this.subject.update((state) => ({ ...state, includeProgress: enabled, rebuilding: true }));
        return this.load();
    }

    private async build(includeProgress : boolean) : Promise<BuiltShare>
    {
        if (this.kind === 'routine')
        {
            const routine = await this.repository.getRoutine(this.id);
            if (routine == null)
            {
                throw new Error('Routine not found');
            }
            return { title: routine.name, summary: `${routine.exerciseCount} exercises · ${routine.totalSets} sets`, code: ShareCodec.encodeRoutine(routine) };
        }
        const schedule = await this.repository.getSchedule(this.id);
        if (schedule == null)
        {
            throw new Error('Schedule not found');
        }
        const summary = `${schedule.activeDayCount}/7 training days · ${schedule.allRoutines.length} routines`;
        if (!includeProgress)
        {
            return { title: schedule.name, summary, code: ShareCodec.encodeSchedule(schedule) };
        }
        const history = await this.repository.getScheduleHistory(schedule);
        return { title: schedule.name, summary: `${summary} · ${Formatters.count(history.progress.length, 'exercise log')}`, code: ShareCodec.encodeSchedule(schedule, history) };
    }

    // A generation counter drops a slow build that a later toggle has already superseded.
    private async load() : Promise<void>
    {
        const generation = ++this.generation;
        const includeProgress = this.current.includeProgress;
        let next : ShareUiState;
        try
        {
            const built = await this.build(includeProgress);
            const qr = encodeQr(built.code);
            next = { ...this.current, loading: false, rebuilding: false, error: null, ...built, qr, qrTooLarge: qr == null };
        }
        catch (error)
        {
            const message = error instanceof Error && error.message.length > 0 ? error.message : 'Could not build the share code';
            next = { ...this.current, loading: false, rebuilding: false, code: '', qr: null, qrTooLarge: false, error: message };
        }
        if (!this.disposed && generation === this.generation)
        {
            this.subject.set(next);
        }
    }
}
