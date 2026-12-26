import { RouteProp, useRoute } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import React, { useState } from 'react';
import { LayoutChangeEvent, Platform, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, LoadingBox } from '../components/Common';
import { ToggleRow } from '../components/Forms';
import { QrCodeView } from '../components/QrCodeView';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { initialShareState, ShareViewModel } from './ShareViewModel';

const QR_PADDING = 12;
const MONOSPACE = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

/*
 * ShareScreen
 * Shows a routine or schedule as a QR code and a copyable share code, with a system share action so it can be sent to another phone. A schedule can optionally include the sender's progress.
 */
export function ShareScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'Share'>>();
    const viewModel = useViewModel(() => new ShareViewModel(container.repository, route.params.kind, route.params.id));
    const state = useObservable(viewModel.state, initialShareState());
    const theme = useAppTheme();
    const snackbar = useSnackbar();
    const [qrWidth, setQrWidth] = useState<number>(0);

    const copy = async () : Promise<void> =>
    {
        try
        {
            await Clipboard.setStringAsync(state.code);
            snackbar.show('Code copied');
        }
        catch (error)
        {
            console.warn('Copying the share code failed', error);
            snackbar.show('The code could not be copied.');
        }
    };

    const send = async () : Promise<void> =>
    {
        try
        {
            await Share.share({ message: state.code, title: `Iron Trek: ${state.title}` }, { dialogTitle: `Share ${state.title}`, subject: `Iron Trek: ${state.title}` });
        }
        catch (error)
        {
            console.warn('Sharing failed', error);
        }
    };

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.error != null)
        {
            return <EmptyState icon={AppIcons.share} title="Nothing to share" subtitle={state.error} />;
        }
        return (
            <ScrollView contentContainerStyle={styles.content}>
                <Text variant="headlineSmall" style={styles.centerText}>{state.title}</Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} testID="shareSummary">{state.summary}</Text>
                {state.canIncludeProgress ? (
                    <AppCard style={styles.fullWidth} padding={12}>
                        <ToggleRow
                            title="Include my progress"
                            subtitle="Adds your logged sets and workout calendar so they can carry on from where you are. Codes with history are usually too large for a QR code."
                            checked={state.includeProgress}
                            onCheckedChange={(value) => void viewModel.setIncludeProgress(value)}
                            testID="includeProgressToggle"
                        />
                    </AppCard>
                ) : null}
                {state.qr != null ? (
                    <>
                        <View
                            style={[styles.qrFrame, { borderRadius: theme.shapes.large }]}
                            onLayout={(event : LayoutChangeEvent) => setQrWidth(event.nativeEvent.layout.width - QR_PADDING * 2)}
                        >
                            {qrWidth > 0 ? <QrCodeView matrix={state.qr} size={qrWidth} accessibilityLabel={`QR code for ${state.title}`} /> : null}
                        </View>
                        <Text variant="bodySmall" style={[styles.centerText, { color: theme.colors.onSurfaceVariant }]}>
                            Scan with the other phone&apos;s camera, then paste the code into Iron Trek&apos;s import screen.
                        </Text>
                    </>
                ) : null}
                {state.qrTooLarge ? (
                    <Text variant="bodyMedium" style={[styles.centerText, { color: theme.colors.onSurfaceVariant }]} testID="qrTooLarge">
                        {state.includeProgress ? 'This plan with its history is too large for a QR code. Send the code below instead.' : 'This plan is too large for a QR code. Send the code below instead.'}
                    </Text>
                ) : null}
                {state.canIncludeProgress ? (
                    <Text variant="bodySmall" style={[styles.centerText, { color: theme.colors.onSurfaceVariant }]}>
                        Changed this schedule since you last shared it? Share it again: importing it on their phone updates their copy without overwriting their own weights, reps or edits.
                    </Text>
                ) : null}
                <View style={styles.buttons}>
                    <Button mode="outlined" icon={AppIcons.copy} onPress={() => void copy()} disabled={state.rebuilding} testID="copyCode">Copy code</Button>
                    <Button mode="contained" icon={AppIcons.share} onPress={() => void send()} disabled={state.rebuilding} testID="sendCode">Send</Button>
                </View>
                <AppCard style={styles.fullWidth}>
                    <Text variant="labelMedium" style={[styles.codeLabel, { color: theme.colors.onSurfaceVariant }]}>Share code</Text>
                    <Text variant="bodySmall" selectable numberOfLines={12} style={{ fontFamily: MONOSPACE }} testID="shareCode">{state.code}</Text>
                </AppCard>
            </ScrollView>
        );
    };

    return (
        <ScreenScaffold title="Share" onBack={() => navigation.goBack()} snackbar={snackbar} insetBottom testID="shareScreen">
            {body()}
        </ScreenScaffold>
    );
}

const styles = StyleSheet.create({
    content: { paddingHorizontal: 16, paddingBottom: 32, alignItems: 'center', gap: 12 },
    centerText: { textAlign: 'center' },
    qrFrame: { width: '100%', aspectRatio: 1, backgroundColor: '#FFFFFF', padding: QR_PADDING },
    buttons: { flexDirection: 'row', gap: 12 },
    fullWidth: { alignSelf: 'stretch' },
    codeLabel: { marginBottom: 6 }
});
