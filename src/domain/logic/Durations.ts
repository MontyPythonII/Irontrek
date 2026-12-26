import { parseIntOrNull } from './NumberFormat';

/*
 * Durations
 * Reads a minutes and seconds pair typed by the user. The exercise editor and the duration dialog share this reader and its limit, so a time one of them accepts is never rejected or cut short by the other.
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
