import { parseIntOrNull } from './NumberFormat';

/*
 * Durations
 * Reads the times a user types: a minutes and seconds pair, and a time of day. The exercise editor and the duration dialog share the first reader and its limit, so a time one of them accepts is never rejected or cut short by the other.
 */

// The longest time a three-digit minutes field next to a seconds field can show: 999:59.
export const MAX_DURATION_SECONDS : number = 999 * 60 + 59;

// Digits each field accepts while typing.
export const MINUTES_DIGITS : number = 3;
export const SECONDS_DIGITS : number = 2;

// Total seconds for a typed pair, capped at MAX_DURATION_SECONDS. A field that is blank or not a whole number counts as zero, and seconds above 59 simply add up: "90" seconds is a minute and a half.
export function secondsFromFields(minutesText : string, secondsText : string) : number
{
    const total = wholeNumber(minutesText) * 60 + wholeNumber(secondsText);
    return Math.min(MAX_DURATION_SECONDS, Math.max(0, total));
}

// The text a duration's minutes field starts with; blank rather than "0" so the label shows as the hint.
export function minutesField(totalSeconds : number) : string
{
    const minutes = Math.trunc(Math.max(0, totalSeconds) / 60);
    return minutes > 0 ? String(minutes) : '';
}

// The text a duration's seconds field starts with; blank rather than "0".
export function secondsField(totalSeconds : number) : string
{
    const seconds = Math.trunc(Math.max(0, totalSeconds)) % 60;
    return seconds > 0 ? String(seconds) : '';
}

function wholeNumber(text : string) : number
{
    return parseIntOrNull(text.trim()) ?? 0;
}

/*
 * ClockTime
 * A time of day on the 24-hour clock.
 */
export interface ClockTime
{
    readonly hour : number;
    readonly minute : number;
}

/*
 * ClockFields
 * A time of day as it is typed on a 12-hour clock: the hour, the minute, and which half of the day.
 */
export interface ClockFields
{
    readonly hour : string;
    readonly minute : string;
    readonly pm : boolean;
}

// The fields a moment starts out as, in the phone's own time zone: 18:05 is "6", "05", PM.
export function clockFields(epochMillis : number) : ClockFields
{
    const date = new Date(epochMillis);
    const hours = date.getHours();
    return { hour: String(hours % 12 === 0 ? 12 : hours % 12), minute: String(date.getMinutes()).padStart(2, '0'), pm: hours >= 12 };
}

// Reads a typed 12-hour time. Null unless the hour is 1 to 12 and the minute 0 to 59; a blank minute means on the hour. Twelve is the odd one out: 12 AM is midnight and 12 PM is noon.
export function clockTime(fields : ClockFields) : ClockTime | null
{
    const hour = parseIntOrNull(fields.hour.trim());
    const minute = fields.minute.trim().length === 0 ? 0 : parseIntOrNull(fields.minute.trim());
    if (hour == null || minute == null || hour < 1 || hour > 12 || minute < 0 || minute > 59)
    {
        return null;
    }
    return { hour: (hour % 12) + (fields.pm ? 12 : 0), minute };
}
