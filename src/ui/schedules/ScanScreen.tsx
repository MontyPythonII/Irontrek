import { BarcodeScanningResult, CameraView, useCameraPermissions } from 'expo-camera';
import React, { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import * as ShareCodec from '../../data/share/ShareCodec';
import { LocalDate } from '../../domain/model/LocalDate';
import { EmptyState } from '../components/Common';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';

const MESSAGE_MILLIS = 2000;

// True when the text is a share code this app can read; anything else on a QR code is rejected with a message.
export function isImportableCode(text : string) : boolean
{
    try
    {
        ShareCodec.decode(text, LocalDate.now());
        return true;
    }
    catch
    {
        return false;
    }
}

/*
 * ScanScreen
 * Camera QR scanner for share codes. The platform barcode scanner decodes frames; the first frame that contains a valid Iron Trek code is handed back to the import screen.
 */
export function ScanScreen() : React.JSX.Element
{
    const navigation = useAppNavigation();
    const theme = useAppTheme();
    const [permission, requestPermission] = useCameraPermissions();
    const [asked, setAsked] = useState<boolean>(false);
    const [message, setMessage] = useState<string | null>(null);
    const handled = useRef<boolean>(false);
    const lastRejected = useRef<string | null>(null);

    useEffect(() =>
    {
        if (permission != null && !permission.granted && permission.canAskAgain && !asked)
        {
            setAsked(true);
            void requestPermission();
        }
    }, [permission, asked, requestPermission]);

    useEffect(() =>
    {
        if (message == null)
        {
            return undefined;
        }
        const timer = setTimeout(() => setMessage(null), MESSAGE_MILLIS);
        return () => clearTimeout(timer);
    }, [message]);

    const onScanned = (result : BarcodeScanningResult) : void =>
    {
        if (handled.current)
        {
            return;
        }
        const text = result.data;
        if (isImportableCode(text))
        {
            handled.current = true;
            navigation.popTo('Import', { scanned: text }, { merge: true });
        }
        else if (lastRejected.current !== text || message == null)
        {
            lastRejected.current = text;
            setMessage('That QR code is not an Iron Trek share code.');
        }
    };

    const ask = async () : Promise<void> =>
    {
        setAsked(true);
        const result = await requestPermission();
        if (!result.granted && !result.canAskAgain)
        {
            await Linking.openSettings();
        }
    };

    const body = () : React.JSX.Element | null =>
    {
        if (permission == null)
        {
            return null;
        }
        if (!permission.granted)
        {
            return (
                <View style={styles.centered}>
                    <EmptyState
                        icon={AppIcons.qrScanner}
                        title="Camera access needed"
                        subtitle="Iron Trek only uses the camera to read share codes. Nothing is recorded or uploaded."
                        actionLabel="Allow camera"
                        onAction={() => void ask()}
                    />
                    {asked ? <Button mode="outlined" onPress={() => void Linking.openSettings()} testID="openSettings">Open app settings</Button> : null}
                </View>
            );
        }
        return (
            <View style={styles.cameraBox}>
                <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScanned} testID="camera" />
                <View style={styles.reticleLayer} pointerEvents="none">
                    <View style={[styles.reticle, { borderRadius: theme.shapes.large }]} />
                </View>
                <View style={styles.bottom}>
                    {message != null ? (
                        <View style={[styles.bubble, { backgroundColor: theme.colors.errorContainer, borderRadius: theme.shapes.medium }]}>
                            <Text style={[styles.centerText, { color: theme.colors.onErrorContainer }]}>{message}</Text>
                        </View>
                    ) : null}
                    <View style={[styles.bubble, styles.hint, { borderRadius: theme.shapes.medium }]}>
                        <Text variant="bodyMedium" style={[styles.centerText, styles.hintText]}>Point the camera at a share code from another phone.</Text>
                    </View>
                    <Button mode="contained" onPress={() => navigation.goBack()} testID="cancelScan">Cancel</Button>
                </View>
            </View>
        );
    };

    return (
        <ScreenScaffold title="Scan QR code" onBack={() => navigation.goBack()} insetBottom testID="scanScreen">
            {body()}
        </ScreenScaffold>
    );
}

const styles = StyleSheet.create({
    centered: { alignItems: 'center' },
    cameraBox: { flex: 1, backgroundColor: '#000000' },
    reticleLayer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
    reticle: { width: 260, height: 260, borderWidth: 3, borderColor: 'rgba(255, 255, 255, 0.85)' },
    bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 24, alignItems: 'center', gap: 12 },
    bubble: { paddingHorizontal: 16, paddingVertical: 10 },
    hint: { backgroundColor: 'rgba(0, 0, 0, 0.55)' },
    hintText: { color: '#FFFFFF' },
    centerText: { textAlign: 'center' }
});
