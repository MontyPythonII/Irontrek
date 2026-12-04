import React, { useMemo } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import { QrMatrix, qrPath } from '../../data/share/QrMatrix';

const QUIET_ZONE_MODULES = 1;

/*
 * QrCodeView
 * Crisp vector rendering of a QR matrix: black modules on white, scaled to whatever square it is given.
 */
export function QrCodeView({ matrix, size, accessibilityLabel } : { matrix : QrMatrix; size : number; accessibilityLabel? : string }) : React.JSX.Element
{
    const path = useMemo(() => qrPath(matrix, QUIET_ZONE_MODULES), [matrix]);
    const extent = matrix.size + QUIET_ZONE_MODULES * 2;
    return (
        <Svg width={size} height={size} viewBox={`0 0 ${extent} ${extent}`} accessibilityLabel={accessibilityLabel} testID="qrCode">
            <Rect x={0} y={0} width={extent} height={extent} fill="#FFFFFF" />
            <Path d={path} fill="#000000" />
        </Svg>
    );
}
