import jsQR from 'jsqr';
import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import * as SampleData from '../sample/SampleData';
import * as ShareCodec from '../share/ShareCodec';
import { encodeQr, QrMatrix, qrPath } from '../share/QrMatrix';

// Rasterises the matrix as the camera would see it: a white quiet zone around black modules, each module scale pixels wide.
function rasterise(matrix : QrMatrix, scale : number, margin : number) : { data : Uint8ClampedArray; width : number }
{
    const width = (matrix.size + margin * 2) * scale;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let row = 0; row < matrix.size; row++)
    {
        for (let col = 0; col < matrix.size; col++)
        {
            if (!matrix.isDark(row, col))
            {
                continue;
            }
            for (let dy = 0; dy < scale; dy++)
            {
                for (let dx = 0; dx < scale; dx++)
                {
                    const offset = (((row + margin) * scale + dy) * width + (col + margin) * scale + dx) * 4;
                    data[offset] = 0;
                    data[offset + 1] = 0;
                    data[offset + 2] = 0;
                }
            }
        }
    }
    return { data, width };
}

function decode(matrix : QrMatrix) : string | null
{
    const { data, width } = rasterise(matrix, 4, 4);
    return jsQR(data, width, width)?.data ?? null;
}

describe('QrMatrix', () =>
{
    it('encodes a routine share code that decodes back to the same text', () =>
    {
        const routine = new Routine({ name: 'Pull', slots: [RoutineSlot.single(Exercise.uniform({ name: 'Row', sets: 3, value: 8, weight: 100 }))] });
        const code = ShareCodec.encodeRoutine(routine);
        const matrix = encodeQr(code);
        expect(matrix).not.toBeNull();
        expect(decode(matrix as QrMatrix)).toBe(code);
    });

    it('fits the full sample schedule into a scannable code', () =>
    {
        const code = ShareCodec.encodeSchedule(SampleData.buildSchedule(LocalDate.of(2026, 12, 4)));
        const matrix = encodeQr(code);
        expect(matrix).not.toBeNull();
        expect(decode(matrix as QrMatrix)).toBe(code);
    });

    it('reports text beyond QR capacity instead of throwing', () =>
    {
        expect(encodeQr('x'.repeat(3000))).toBeNull();
    });

    it('draws one rectangle per horizontal run of dark modules', () =>
    {
        const matrix : QrMatrix = { size: 3, isDark: (row, col) => row === 1 && col < 2 };
        expect(qrPath(matrix, 1)).toBe('M1 2h2v1h-2z');
    });
});
