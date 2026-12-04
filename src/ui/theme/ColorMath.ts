/*
 * ColorMath
 * Colour helpers that reproduce AndroidX ColorUtils (blendARGB, colorToHSL, HSLToColor) so accent schemes derive exactly as in the original app, plus WCAG contrast maths for choosing readable foregrounds. Colours are handled as packed 0xAARRGGBB numbers and emitted as CSS hex strings.
 */

export type Argb = number;

// Java's ColorUtils works in 32-bit floats; rounding every step the same way keeps channel truncation identical.
const f : (value : number) => number = Math.fround;

const WHITE : Argb = 0xFFFFFFFF;
const BLACK : Argb = 0xFF000000;

function channel(color : Argb, shift : number) : number
{
    return Math.floor(color / 2 ** shift) % 256;
}

function alphaOf(color : Argb) : number
{
    return channel(color, 24);
}

function redOf(color : Argb) : number
{
    return channel(color, 16);
}

function greenOf(color : Argb) : number
{
    return channel(color, 8);
}

function blueOf(color : Argb) : number
{
    return channel(color, 0);
}

// Packs channels with unsigned arithmetic; bit operators would turn opaque colours into negative numbers.
export function argb(alpha : number, red : number, green : number, blue : number) : Argb
{
    return ((alpha * 256 + red) * 256 + green) * 256 + blue;
}

function clampByte(value : number) : number
{
    return Math.min(255, Math.max(0, value));
}

export function toHex(color : Argb) : string
{
    const hex = (value : number) : string => value.toString(16).padStart(2, '0').toUpperCase();
    return `#${hex(redOf(color))}${hex(greenOf(color))}${hex(blueOf(color))}`;
}

// Accepts "#RRGGBB" or "#AARRGGBB"; a missing alpha means opaque.
export function fromHex(hex : string) : Argb
{
    const digits = hex.replace('#', '');
    const value = parseInt(digits, 16);
    return digits.length === 6 ? argb(255, redOf(value), greenOf(value), blueOf(value)) : value;
}

// CSS colour for a hex colour at a fraction of its opacity, used for scrims, tints and disabled states.
export function withAlpha(hex : string, alpha : number) : string
{
    const color = fromHex(hex);
    const scaled = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 1000;
    return `rgba(${redOf(color)}, ${greenOf(color)}, ${blueOf(color)}, ${scaled})`;
}

// AndroidX ColorUtils.blendARGB: linear per-channel interpolation in 32-bit float, truncated to integers.
export function blendArgb(from : Argb, to : Argb, ratio : number) : Argb
{
    const ratioF = f(ratio);
    const inverse = f(1 - ratioF);
    const mix = (a : number, b : number) : number => Math.trunc(f(f(a * inverse) + f(b * ratioF)));
    return argb(mix(alphaOf(from), alphaOf(to)), mix(redOf(from), redOf(to)), mix(greenOf(from), greenOf(to)), mix(blueOf(from), blueOf(to)));
}

// WCAG 2 relative luminance of the sRGB channels, ignoring alpha.
export function relativeLuminance(color : Argb) : number
{
    const linear = (value : number) : number =>
    {
        const unit = value / 255;
        return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(redOf(color)) + 0.7152 * linear(greenOf(color)) + 0.0722 * linear(blueOf(color));
}

// WCAG 2 contrast ratio between two hex colours, from 1 (identical) to 21 (black on white).
export function contrastRatio(first : string, second : string) : number
{
    const a = relativeLuminance(fromHex(first));
    const b = relativeLuminance(fromHex(second));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function lighten(color : Argb, amount : number) : Argb
{
    return blendArgb(color, WHITE, amount);
}

export function darken(color : Argb, amount : number) : Argb
{
    return blendArgb(color, BLACK, amount);
}

export type Hsl = [number, number, number];

function constrain(value : number, low : number, high : number) : number
{
    return Math.min(high, Math.max(low, value));
}

export function toHsl(color : Argb) : Hsl
{
    const red = f(redOf(color) / 255);
    const green = f(greenOf(color) / 255);
    const blue = f(blueOf(color) / 255);
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const delta = f(max - min);
    const lightness = f(f(max + min) / 2);
    let hue = 0;
    let saturation = 0;
    if (max !== min)
    {
        if (max === red)
        {
            hue = f(f(f(green - blue) / delta) % 6);
        }
        else if (max === green)
        {
            hue = f(f(f(blue - red) / delta) + 2);
        }
        else
        {
            hue = f(f(f(red - green) / delta) + 4);
        }
        saturation = f(delta / f(1 - Math.abs(f(f(2 * lightness) - 1))));
    }
    hue = f(f(hue * 60) % 360);
    if (hue < 0)
    {
        hue = f(hue + 360);
    }
    return [constrain(hue, 0, 360), constrain(saturation, 0, 1), constrain(lightness, 0, 1)];
}

// AndroidX ColorUtils.HSLToColor; the result is always opaque.
export function fromHsl(hsl : Hsl) : Argb
{
    const [hue, saturation, lightness] = hsl.map(f);
    const chroma = f(f(1 - Math.abs(f(f(2 * lightness) - 1))) * saturation);
    const m = f(lightness - f(0.5 * chroma));
    const x = f(chroma * f(1 - Math.abs(f(f(f(hue / 60) % 2) - 1))));
    const high = Math.round(f(255 * f(chroma + m)));
    const mid = Math.round(f(255 * f(x + m)));
    const low = Math.round(f(255 * m));
    const segments : readonly [number, number, number][] = [
        [high, mid, low],
        [mid, high, low],
        [low, high, mid],
        [low, mid, high],
        [mid, low, high],
        [high, low, mid],
        [high, low, mid]
    ];
    const [red, green, blue] = segments[Math.trunc(Math.trunc(hue) / 60)] ?? [0, 0, 0];
    return argb(255, clampByte(red), clampByte(green), clampByte(blue));
}

export function desaturate(color : Argb, amount : number) : Argb
{
    const [hue, saturation, lightness] = toHsl(color);
    return fromHsl([hue, constrain(f(saturation * f(1 - f(amount))), 0, 1), lightness]);
}

export function shiftHue(color : Argb, degrees : number) : Argb
{
    const [hue, saturation, lightness] = toHsl(color);
    return fromHsl([f(f(f(hue + f(degrees)) + 360) % 360), saturation, lightness]);
}
