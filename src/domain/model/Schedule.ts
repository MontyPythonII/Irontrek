import { LocalDate } from './LocalDate';
import { Routine } from './Routine';

export const DAYS_PER_WEEK : number = 7;

/*
 * Week-day indexing convention shared by the whole app: 0 = Sunday through 6 = Saturday. Centralised so the schedule editor, calendar, and dashboard never disagree about which index a date maps to.
 */
export const DayIndex =
{
    names: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as readonly string[],
    shortNames: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as readonly string[],
    initials: ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as readonly string[],

    of(date : LocalDate) : number
    {
        return date.dayOfWeekIso % 7;
    },

    // Number of days from `today` forward to the next occurrence of the given index, with 0 meaning today.
    daysUntil(today : LocalDate, index : number) : number
    {
        return ((index - DayIndex.of(today)) + 7) % 7;
    }
};

export function emptyWeek() : Routine[][]
{
    return Array.from({ length: DAYS_PER_WEEK }, () => []);
}

export interface ScheduleFields
{
    id : number;
    syncId : string;
    name : string;
    isActive : boolean;
    startDate : LocalDate;
    endDate : LocalDate | null;
    days : readonly (readonly Routine[])[];
}

/*
 * Schedule
 * A weekly plan assigning an ordered list of routines to each day. An empty day list is a rest day. The optional date range bounds when missed days count as skipped in the log. The syncId links copies of one shared plan across phones so a re-share updates the recipient's copy; empty means storage assigns one.
 */
export class Schedule implements ScheduleFields
{
    readonly id : number;
    readonly syncId : string;
    readonly name : string;
    readonly isActive : boolean;
    readonly startDate : LocalDate;
    readonly endDate : LocalDate | null;
    readonly days : readonly (readonly Routine[])[];

    constructor(init : Partial<ScheduleFields> & { name : string })
    {
        this.id = init.id ?? 0;
        this.syncId = init.syncId ?? '';
        this.name = init.name;
        this.isActive = init.isActive ?? false;
        this.startDate = init.startDate ?? LocalDate.now();
        this.endDate = init.endDate ?? null;
        this.days = init.days ?? emptyWeek();
        if (this.days.length !== DAYS_PER_WEEK)
        {
            throw new Error('A schedule needs exactly seven day lists.');
        }
    }

    copy(changes : Partial<ScheduleFields>) : Schedule
    {
        return new Schedule({
            id: this.id,
            syncId: this.syncId,
            name: this.name,
            isActive: this.isActive,
            startDate: this.startDate,
            endDate: this.endDate,
            days: this.days,
            ...changes
        });
    }

    routinesFor(day : number | LocalDate) : readonly Routine[]
    {
        return this.days[typeof day === 'number' ? day : DayIndex.of(day)];
    }

    get activeDayCount() : number
    {
        return this.days.filter((day) => day.length > 0).length;
    }

    // Each routine once, however many days use it. Routines that are not stored yet (a decoded share code) all carry id 0, so those are told apart by identity.
    get allRoutines() : Routine[]
    {
        const seenIds = new Set<number>();
        const result : Routine[] = [];
        for (const routine of this.days.flat())
        {
            const seen = routine.id === 0 ? result.includes(routine) : seenIds.has(routine.id);
            if (!seen)
            {
                seenIds.add(routine.id);
                result.push(routine);
            }
        }
        return result;
    }

    // Whether a date falls inside the schedule's active range; the end is inclusive and null means open-ended.
    covers(date : LocalDate) : boolean
    {
        if (date.isBefore(this.startDate))
        {
            return false;
        }
        return this.endDate == null || !date.isAfter(this.endDate);
    }

    withDay(dayIndex : number, routines : readonly Routine[]) : Schedule
    {
        const updated = [...this.days];
        updated[dayIndex] = routines;
        return this.copy({ days: updated });
    }
}
