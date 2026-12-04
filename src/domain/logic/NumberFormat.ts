/*
 * Number helpers that reproduce the JVM behaviour the original app's output depends on, so every label reads exactly as it did in the Kotlin build.
 */

// Java's %.Nf rounds the shortest decimal representation half-up, so 0.15 becomes "0.2" where toFixed would give "0.1".
export function formatFixed(value : number, decimals : number) : string
{
    if (!Number.isFinite(value))
    {
        return Number.isNaN(value) ? 'NaN' : (value > 0 ? 'Infinity' : '-Infinity');
    }
    const magnitude = Math.abs(value);
    const shortest = magnitude.toString();
    if (shortest.includes('e'))
    {
        // Exponent forms only appear for tiny or astronomically large values, where binary rounding cannot matter at this precision.
        return value.toFixed(decimals);
    }
    const [integerPart, fractionPart = ''] = shortest.split('.');
    const sign = value < 0 ? '-' : '';
    if (fractionPart.length <= decimals)
    {
        return sign + joinDecimal(integerPart, fractionPart.padEnd(decimals, '0'));
    }
    const kept = integerPart + fractionPart.slice(0, decimals);
    const roundUp = fractionPart.charCodeAt(decimals) >= '5'.charCodeAt(0);
    const digits = roundUp ? incrementDigits(kept) : kept;
    const split = digits.length - decimals;
    return sign + joinDecimal(digits.slice(0, split), digits.slice(split));
}

// Kotlin's roundToInt: nearest integer with halves rounded towards positive infinity, matching Math.round.
export function roundToInt(value : number) : number
{
    if (Number.isNaN(value))
    {
        return 0;
    }
    return Math.round(value);
}

// Kotlin String.toIntOrNull: an optional sign followed by digits only, anything else is null.
export function parseIntOrNull(text : string) : number | null
{
    if (!/^[+-]?\d+$/.test(text))
    {
        return null;
    }
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed <= 2147483647 && parsed >= -2147483648 ? parsed : null;
}

// Kotlin String.toDoubleOrNull for the plain decimal forms a numeric keyboard can produce ("12", "12.", ".5", "-3.25").
export function parseDoubleOrNull(text : string) : number | null
{
    const trimmed = text.trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed))
    {
        return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
}

function joinDecimal(integerPart : string, fractionPart : string) : string
{
    const whole = integerPart.length === 0 ? '0' : integerPart;
    return fractionPart.length === 0 ? whole : `${whole}.${fractionPart}`;
}

function incrementDigits(digits : string) : string
{
    const chars = digits.split('');
    let index = chars.length - 1;
    while (index >= 0)
    {
        if (chars[index] === '9')
        {
            chars[index] = '0';
            index -= 1;
        }
        else
        {
            chars[index] = String(Number(chars[index]) + 1);
            return chars.join('');
        }
    }
    return '1' + chars.join('');
}
