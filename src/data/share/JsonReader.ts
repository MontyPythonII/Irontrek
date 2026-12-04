/*
 * Lenient JSON accessors with the semantics of Android's org.json opt* methods, so share codes and backups written by the original app (or hand-edited) decode to exactly the same values.
 */

export class JsonFormatError extends Error
{
}

function toNumber(value : unknown) : number | null
{
    if (typeof value === 'number')
    {
        return value;
    }
    if (typeof value === 'string')
    {
        const trimmed = value.trim();
        if (trimmed.length === 0)
        {
            return null;
        }
        const parsed = Number(trimmed);
        return Number.isNaN(parsed) && trimmed !== 'NaN' ? null : parsed;
    }
    return null;
}

// Java's (int) / (long) cast of a double: truncation, with NaN as zero.
function toInteger(value : number) : number
{
    return Number.isNaN(value) ? 0 : Math.trunc(value);
}

function toText(value : unknown) : string | null
{
    if (value === undefined)
    {
        return null;
    }
    if (value === null)
    {
        return 'null';
    }
    if (typeof value === 'string')
    {
        return value;
    }
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function toBoolean(value : unknown) : boolean | null
{
    if (typeof value === 'boolean')
    {
        return value;
    }
    if (typeof value === 'string')
    {
        const lower = value.toLowerCase();
        return lower === 'true' ? true : lower === 'false' ? false : null;
    }
    return null;
}

function isPlainObject(value : unknown) : value is Record<string, unknown>
{
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/*
 * JsonObject
 * Read-only view of a parsed JSON object with org.json-style lenient getters.
 */
export class JsonObject
{
    constructor(private readonly raw : Record<string, unknown>)
    {
    }

    // Parses text that must be a JSON object; anything else is a format error.
    static parse(text : string) : JsonObject
    {
        let parsed : unknown;
        try
        {
            parsed = JSON.parse(text);
        }
        catch
        {
            throw new JsonFormatError('Not JSON');
        }
        if (!isPlainObject(parsed))
        {
            throw new JsonFormatError('Not a JSON object');
        }
        return new JsonObject(parsed);
    }

    has(key : string) : boolean
    {
        return Object.prototype.hasOwnProperty.call(this.raw, key);
    }

    keys() : string[]
    {
        return Object.keys(this.raw);
    }

    isNull(key : string) : boolean
    {
        return !this.has(key) || this.raw[key] === null;
    }

    optString(key : string, fallback : string = '') : string
    {
        return toText(this.has(key) ? this.raw[key] : undefined) ?? fallback;
    }

    optDouble(key : string, fallback : number = Number.NaN) : number
    {
        return toNumber(this.raw[key]) ?? fallback;
    }

    optInt(key : string, fallback : number = 0) : number
    {
        const value = toNumber(this.raw[key]);
        return value == null ? fallback : toInteger(value);
    }

    optLong(key : string, fallback : number = 0) : number
    {
        return this.optInt(key, fallback);
    }

    optBoolean(key : string, fallback : boolean = false) : boolean
    {
        return toBoolean(this.raw[key]) ?? fallback;
    }

    optJSONArray(key : string) : JsonArray | null
    {
        const value = this.raw[key];
        return Array.isArray(value) ? new JsonArray(value) : null;
    }

    optJSONObject(key : string) : JsonObject | null
    {
        const value = this.raw[key];
        return isPlainObject(value) ? new JsonObject(value) : null;
    }

    getJSONObject(key : string) : JsonObject
    {
        const value = this.optJSONObject(key);
        if (value == null)
        {
            throw new JsonFormatError(`Value at ${key} is not a JSON object`);
        }
        return value;
    }
}

/*
 * JsonArray
 * Read-only view of a parsed JSON array with org.json-style lenient getters.
 */
export class JsonArray
{
    constructor(private readonly raw : readonly unknown[])
    {
    }

    length() : number
    {
        return this.raw.length;
    }

    get(index : number) : unknown
    {
        return this.raw[index];
    }

    optString(index : number, fallback : string = '') : string
    {
        return toText(this.raw[index]) ?? fallback;
    }

    optDouble(index : number, fallback : number = Number.NaN) : number
    {
        return toNumber(this.raw[index]) ?? fallback;
    }

    optInt(index : number, fallback : number = 0) : number
    {
        const value = toNumber(this.raw[index]);
        return value == null ? fallback : toInteger(value);
    }

    optLong(index : number, fallback : number = 0) : number
    {
        return this.optInt(index, fallback);
    }

    optJSONArray(index : number) : JsonArray | null
    {
        const value = this.raw[index];
        return Array.isArray(value) ? new JsonArray(value) : null;
    }

    optJSONObject(index : number) : JsonObject | null
    {
        const value = this.raw[index];
        return isPlainObject(value) ? new JsonObject(value) : null;
    }

    getJSONObject(index : number) : JsonObject
    {
        const value = this.optJSONObject(index);
        if (value == null)
        {
            throw new JsonFormatError(`Value at ${index} is not a JSON object`);
        }
        return value;
    }

    // Wraps the element as a JsonArray or JsonObject when it is one, for legacy formats that accept either.
    element(index : number) : JsonArray | JsonObject | null
    {
        return this.optJSONArray(index) ?? this.optJSONObject(index);
    }

    objects() : JsonObject[]
    {
        const result : JsonObject[] = [];
        for (let index = 0; index < this.raw.length; index++)
        {
            const value = this.optJSONObject(index);
            if (value != null)
            {
                result.push(value);
            }
        }
        return result;
    }
}

export const EMPTY_ARRAY : JsonArray = new JsonArray([]);
