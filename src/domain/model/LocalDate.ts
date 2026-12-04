const MILLIS_PER_DAY : number = 86_400_000;
const ISO_PATTERN : RegExp = /^(\d{4})-(\d{2})-(\d{2})$/;

/*
 * LocalDate
 * Immutable calendar date with no time or zone, backed by an epoch-day count so arithmetic never trips over daylight saving or month lengths. Mirrors the subset of java.time.LocalDate the original app relies on, and serialises as ISO yyyy-MM-dd so stored keys sort lexically.
 */
export class LocalDate
{
    private constructor(readonly year : number, readonly month : number, readonly day : number, private readonly epochDay : number)
    {
    }

    static of(year : number, month : number, day : number) : LocalDate
    {
        if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month))
        {
            throw new RangeError(`Invalid date ${year}-${month}-${day}`);
        }
        return new LocalDate(year, month, day, Math.round(Date.UTC(year, month - 1, day) / MILLIS_PER_DAY));
    }

    static ofEpochDay(epochDay : number) : LocalDate
    {
        const date = new Date(epochDay * MILLIS_PER_DAY);
        return new LocalDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), epochDay);
    }

    // The device's current calendar date in its local time zone.
    static now(clock : () => number = Date.now) : LocalDate
    {
        return LocalDate.fromEpochMillis(clock());
    }

    // The local calendar date a timestamp falls on, so a session finished at 11pm stays on that day.
    static fromEpochMillis(millis : number) : LocalDate
    {
        const date = new Date(millis);
        return LocalDate.of(date.getFullYear(), date.getMonth() + 1, date.getDate());
    }

    // Strict ISO parse; throws on anything that is not a real yyyy-MM-dd date, like LocalDate.parse.
    static parse(text : string) : LocalDate
    {
        const match = ISO_PATTERN.exec(text);
        if (match == null)
        {
            throw new RangeError(`Text '${text}' could not be parsed as a date`);
        }
        return LocalDate.of(Number(match[1]), Number(match[2]), Number(match[3]));
    }

    static tryParse(text : string | null | undefined) : LocalDate | null
    {
        if (text == null)
        {
            return null;
        }
        try
        {
            return LocalDate.parse(text);
        }
        catch
        {
            return null;
        }
    }

    toEpochDay() : number
    {
        return this.epochDay;
    }

    // Midnight at the start of this date in the device's local zone.
    toEpochMillisAtStartOfDay() : number
    {
        return new Date(this.year, this.month - 1, this.day).getTime();
    }

    // ISO-8601 weekday: 1 = Monday through 7 = Sunday.
    get dayOfWeekIso() : number
    {
        const mondayBased = ((this.epochDay + 3) % 7 + 7) % 7;
        return mondayBased + 1;
    }

    get dayOfMonth() : number
    {
        return this.day;
    }

    lengthOfMonth() : number
    {
        return daysInMonth(this.year, this.month);
    }

    plusDays(days : number) : LocalDate
    {
        return days === 0 ? this : LocalDate.ofEpochDay(this.epochDay + days);
    }

    minusDays(days : number) : LocalDate
    {
        return this.plusDays(-days);
    }

    plusWeeks(weeks : number) : LocalDate
    {
        return this.plusDays(weeks * 7);
    }

    minusWeeks(weeks : number) : LocalDate
    {
        return this.plusDays(-weeks * 7);
    }

    // Month arithmetic clamps the day so Jan 31 plus one month is the last day of February, as java.time does.
    plusMonths(months : number) : LocalDate
    {
        const total = this.year * 12 + (this.month - 1) + months;
        const year = Math.floor(total / 12);
        const month = total - year * 12 + 1;
        return LocalDate.of(year, month, Math.min(this.day, daysInMonth(year, month)));
    }

    minusMonths(months : number) : LocalDate
    {
        return this.plusMonths(-months);
    }

    withDayOfMonth(day : number) : LocalDate
    {
        return LocalDate.of(this.year, this.month, day);
    }

    isBefore(other : LocalDate) : boolean
    {
        return this.epochDay < other.epochDay;
    }

    isAfter(other : LocalDate) : boolean
    {
        return this.epochDay > other.epochDay;
    }

    equals(other : LocalDate | null | undefined) : boolean
    {
        return other != null && this.epochDay === other.epochDay;
    }

    compareTo(other : LocalDate) : number
    {
        return this.epochDay - other.epochDay;
    }

    // Whole days from this date to the other; negative when the other date is earlier (ChronoUnit.DAYS.between).
    daysUntil(other : LocalDate) : number
    {
        return other.epochDay - this.epochDay;
    }

    toString() : string
    {
        return `${String(this.year).padStart(4, '0')}-${String(this.month).padStart(2, '0')}-${String(this.day).padStart(2, '0')}`;
    }

    toJSON() : string
    {
        return this.toString();
    }
}

function isLeapYear(year : number) : boolean
{
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year : number, month : number) : number
{
    if (month === 2)
    {
        return isLeapYear(year) ? 29 : 28;
    }
    return [4, 6, 9, 11].includes(month) ? 30 : 31;
}
