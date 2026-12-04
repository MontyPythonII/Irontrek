// Minimal typing for the QR encoder core of the qrcode package; only the matrix generator is used.
declare module 'qrcode/lib/core/qrcode'
{
    interface QrBitMatrix
    {
        size : number;
        data : Uint8Array;
        get(row : number, col : number) : number;
    }

    interface QrSymbol
    {
        modules : QrBitMatrix;
        version : number;
    }

    interface QrOptions
    {
        errorCorrectionLevel? : 'L' | 'M' | 'Q' | 'H';
    }

    export function create(text : string, options? : QrOptions) : QrSymbol;
}
