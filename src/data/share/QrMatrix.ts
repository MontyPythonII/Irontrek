import { create } from 'qrcode/lib/core/qrcode';

/*
 * QrMatrix
 * Square grid of dark/light modules for a QR code, row-major. Rendering is left to the UI so the encoding can be tested without a device.
 */
export interface QrMatrix
{
    size : number;
    isDark(row : number, col : number) : boolean;
}

// Low error correction maximises capacity, matching the original's encoder settings; null when the text exceeds what a QR code can hold.
export function encodeQr(text : string) : QrMatrix | null
{
    try
    {
        const symbol = create(text, { errorCorrectionLevel: 'L' });
        const modules = symbol.modules;
        return {
            size: modules.size,
            isDark: (row : number, col : number) : boolean => modules.get(row, col) !== 0
        };
    }
    catch
    {
        return null;
    }
}

// Path data that draws every dark module as a unit square, offset by the quiet-zone margin.
export function qrPath(matrix : QrMatrix, margin : number) : string
{
    const parts : string[] = [];
    for (let row = 0; row < matrix.size; row++)
    {
        let col = 0;
        while (col < matrix.size)
        {
            if (!matrix.isDark(row, col))
            {
                col++;
                continue;
            }
            // Runs of dark modules on a row become one rectangle to keep the path short.
            const start = col;
            while (col < matrix.size && matrix.isDark(row, col))
            {
                col++;
            }
            parts.push(`M${start + margin} ${row + margin}h${col - start}v1h${start - col}z`);
        }
    }
    return parts.join('');
}
