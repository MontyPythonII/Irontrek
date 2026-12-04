/*
 * Byte-level helpers for share codes: UTF-8 and unpadded base64url, written out so they behave identically on Hermes and Node and match java.util.Base64's URL decoder strictness.
 */

const BASE64_URL_ALPHABET : string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const REPLACEMENT_CHARACTER : number = 0xFFFD;

const DECODE_TABLE : Int16Array = (() =>
{
    const table = new Int16Array(128).fill(-1);
    for (let index = 0; index < BASE64_URL_ALPHABET.length; index++)
    {
        table[BASE64_URL_ALPHABET.charCodeAt(index)] = index;
    }
    return table;
})();

export function utf8Encode(text : string) : Uint8Array
{
    const bytes : number[] = [];
    for (const symbol of text)
    {
        let code = symbol.codePointAt(0) as number;
        // Lone surrogates cannot be encoded; Java substitutes '?' for them.
        if (code >= 0xD800 && code <= 0xDFFF)
        {
            code = 0x3F;
        }
        if (code < 0x80)
        {
            bytes.push(code);
        }
        else if (code < 0x800)
        {
            bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
        }
        else if (code < 0x10000)
        {
            bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
        }
        else
        {
            bytes.push(0xF0 | (code >> 18), 0x80 | ((code >> 12) & 0x3F), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
        }
    }
    return Uint8Array.from(bytes);
}

// Malformed sequences decode to U+FFFD rather than failing, as Java's String(bytes, UTF_8) does.
export function utf8Decode(bytes : Uint8Array) : string
{
    const codes : number[] = [];
    let index = 0;
    while (index < bytes.length)
    {
        const lead = bytes[index];
        const width = lead < 0x80 ? 1 : lead >= 0xF0 && lead <= 0xF4 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC2 && lead < 0xE0 ? 2 : 0;
        if (width === 0)
        {
            codes.push(REPLACEMENT_CHARACTER);
            index += 1;
            continue;
        }
        if (width === 1)
        {
            codes.push(lead);
            index += 1;
            continue;
        }
        let code = lead & (0xFF >> (width + 1));
        let valid = index + width <= bytes.length;
        for (let offset = 1; valid && offset < width; offset++)
        {
            const next = bytes[index + offset];
            valid = (next & 0xC0) === 0x80;
            code = (code << 6) | (next & 0x3F);
        }
        const overlong = (width === 3 && code < 0x800) || (width === 4 && (code < 0x10000 || code > 0x10FFFF));
        if (!valid || overlong || (code >= 0xD800 && code <= 0xDFFF))
        {
            codes.push(REPLACEMENT_CHARACTER);
            index += 1;
            continue;
        }
        codes.push(code);
        index += width;
    }
    let result = '';
    for (let start = 0; start < codes.length; start += 4096)
    {
        result += String.fromCodePoint(...codes.slice(start, start + 4096));
    }
    return result;
}

export function base64UrlEncode(bytes : Uint8Array) : string
{
    let output = '';
    for (let index = 0; index < bytes.length; index += 3)
    {
        const chunk = (bytes[index] << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
        const remaining = bytes.length - index;
        output += BASE64_URL_ALPHABET[(chunk >> 18) & 0x3F] + BASE64_URL_ALPHABET[(chunk >> 12) & 0x3F];
        if (remaining > 1)
        {
            output += BASE64_URL_ALPHABET[(chunk >> 6) & 0x3F];
        }
        if (remaining > 2)
        {
            output += BASE64_URL_ALPHABET[chunk & 0x3F];
        }
    }
    return output;
}

// Throws on characters outside the URL alphabet or an impossible length, accepting optional trailing padding like java.util.Base64.getUrlDecoder().
export function base64UrlDecode(text : string) : Uint8Array
{
    const padding = /=*$/.exec(text)?.[0].length ?? 0;
    const body = text.slice(0, text.length - padding);
    if (body.length % 4 === 1 || padding > 2 || (padding > 0 && (body.length + padding) % 4 !== 0))
    {
        throw new Error('Invalid base64 length');
    }
    const output : number[] = [];
    let buffer = 0;
    let bits = 0;
    for (let index = 0; index < body.length; index++)
    {
        const code = body.charCodeAt(index);
        const value = code < 128 ? DECODE_TABLE[code] : -1;
        if (value < 0)
        {
            throw new Error(`Illegal base64 character ${body[index]}`);
        }
        buffer = (buffer << 6) | value;
        bits += 6;
        if (bits >= 8)
        {
            bits -= 8;
            output.push((buffer >> bits) & 0xFF);
        }
    }
    return Uint8Array.from(output);
}
