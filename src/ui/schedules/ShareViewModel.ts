import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { encodeQr, QrMatrix } from '../../data/share/QrMatrix';
import * as ShareCodec from '../../data/share/ShareCodec';
import { Disposable } from '../common/AppContext';
import { ShareKind } from '../navigation/Routes';

/*
 * ShareUiState
 * The share code for a routine or schedule plus an optional QR rendering of it.
 */
export interface ShareUiState
{
    loading : boolean;
    title : string;
    summary : string;
    code : string;
    qr : QrMatrix | null;
    qrTooLarge : boolean;
    error : string | null;
}

export function initialShareState() : ShareUiState
{
    return { loading: true, title: '', summary: '', code: '', qr: null, qrTooLarge: false, error: null };
}

interface BuiltShare
{
    title : string;
    summary : string;
    code : string;
}

/*
 * ShareViewModel
 * Encodes a routine or schedule as a share code and its QR matrix. Large plans may exceed QR capacity, in which case only the text code is offered.
 */
export class ShareViewModel implements Disposable
{
    private readonly subject : ValueSubject<ShareUiState> = new ValueSubject(initialShareState());
    private disposed : boolean = false;

    constructor(private readonly repository : WorkoutRepository, private readonly kind : ShareKind, private readonly id : number)
    {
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

    private async build() : Promise<BuiltShare>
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
        return { title: schedule.name, summary: `${schedule.activeDayCount}/7 training days · ${schedule.allRoutines.length} routines`, code: ShareCodec.encodeSchedule(schedule) };
    }

    private async load() : Promise<void>
    {
        let next : ShareUiState;
        try
        {
            const built = await this.build();
            const qr = encodeQr(built.code);
            next = { ...initialShareState(), loading: false, ...built, qr, qrTooLarge: qr == null };
        }
        catch (error)
        {
            next = { ...initialShareState(), loading: false, error: error instanceof Error && error.message.length > 0 ? error.message : 'Could not build the share code' };
        }
        if (!this.disposed)
        {
            this.subject.set(next);
        }
    }
}
