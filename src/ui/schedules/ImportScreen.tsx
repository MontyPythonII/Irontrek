import { RouteProp, useRoute } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import React, { useEffect } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Checkbox, HelperText, Text, TextInput, TouchableRipple } from 'react-native-paper';
import { DayIndex } from '../../domain/model/Schedule';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { pickTextDocument } from '../common/Documents';
import { AppCard, ChipRow, SectionLabel } from '../components/Common';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { ImportUiState, ImportViewModel, initialImportState } from './ImportViewModel';

const MONOSPACE = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

/*
 * ImportScreen
 * Paste, scan or open a share code, preview what it contains, and import it.
 */
export function ImportScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'Import'>>();
    const viewModel = useViewModel(() => new ImportViewModel(container.repository, route.params?.code ?? ''));
    const state = useObservable(viewModel.state, initialImportState());
    const theme = useAppTheme();
    const scanned = route.params?.scanned;

    // The scanner hands its result back through this screen's params; consume it once so a re-render does not re-apply it.
    useEffect(() =>
    {
        if (scanned != null)
        {
            viewModel.setCode(scanned);
            navigation.setParams({ scanned: undefined });
        }
    }, [scanned, viewModel, navigation]);

    const paste = async () : Promise<void> =>
    {
        const text = await Clipboard.getStringAsync();
        if (text.length > 0)
        {
            viewModel.setCode(text.trim());
        }
    };

    const openFile = async () : Promise<void> =>
    {
        try
        {
            const text = await pickTextDocument();
            if (text != null)
            {
                viewModel.setCode(text.trim());
            }
        }
        catch (error)
        {
            console.warn('Opening the share file failed', error);
        }
    };

    return (
        <ScreenScaffold title="Import" onBack={() => navigation.goBack()} insetBottom testID="importScreen">
            <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    Paste a share code from another Iron Trek user. Everything in it is added as new exercises and routines, so your existing data is never changed.
                </Text>
                <View>
                    <TextInput
                        mode="outlined"
                        label="Share code"
                        value={state.code}
                        onChangeText={(text) => viewModel.setCode(text)}
                        multiline
                        numberOfLines={4}
                        error={state.error != null}
                        style={[styles.codeField, { fontFamily: MONOSPACE }]}
                        testID="shareCodeInput"
                    />
                    {state.error != null ? <HelperText type="error" visible testID="importError">{state.error}</HelperText> : null}
                </View>
                <ChipRow>
                    <Button mode="contained" icon={AppIcons.qrScanner} onPress={() => navigation.navigate('Scan')} testID="scanButton">Scan QR</Button>
                    <Button mode="outlined" icon={AppIcons.paste} onPress={() => void paste()} testID="pasteButton">Paste</Button>
                    <Button mode="outlined" icon={AppIcons.fileOpen} onPress={() => void openFile()} testID="openFileButton">Open file</Button>
                </ChipRow>
                {state.payload != null ? (
                    <>
                        <SectionLabel text="Preview" />
                        <Preview state={state} onToggleActivate={() => viewModel.setActivateSchedule(!state.activateSchedule)} />
                        <Button mode="contained" onPress={() => void viewModel.import()} disabled={state.importing || state.importedMessage != null} testID="importButton">
                            {state.importedMessage != null ? 'Imported' : 'Import'}
                        </Button>
                    </>
                ) : null}
                {state.importedMessage != null ? (
                    <>
                        <Text variant="bodyMedium" style={{ color: theme.colors.primary }} testID="importedMessage">{state.importedMessage}</Text>
                        <Button mode="outlined" onPress={() => navigation.goBack()} testID="doneButton">Done</Button>
                    </>
                ) : null}
            </ScrollView>
        </ScreenScaffold>
    );
}

function Preview({ state, onToggleActivate } : { state : ImportUiState; onToggleActivate : () => void }) : React.JSX.Element | null
{
    const theme = useAppTheme();
    const payload = state.payload;
    if (payload == null)
    {
        return null;
    }
    if (payload.kind === 'routine')
    {
        const routine = payload.routine;
        return (
            <AppCard testID="importPreview">
                <Text variant="titleMedium">{routine.name}</Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{`${routine.exerciseCount} exercises · ${routine.totalSets} sets`}</Text>
                <View style={styles.previewLines}>
                    {routine.slots.map((slot, index) => <Text key={index} variant="bodyMedium">{`· ${slot.options.map((option) => option.name).join(' / ')}`}</Text>)}
                </View>
            </AppCard>
        );
    }
    const schedule = payload.schedule;
    return (
        <AppCard testID="importPreview">
            <Text variant="titleMedium">{schedule.name}</Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{`${schedule.activeDayCount}/7 training days · ${schedule.allRoutines.length} routines`}</Text>
            <View style={styles.previewLines}>
                {schedule.days.map((routines, index) => (
                    <Text key={index} variant="bodyMedium">{`${DayIndex.shortNames[index]}: ${routines.length === 0 ? 'Rest' : routines.map((routine) => routine.name).join(', ')}`}</Text>
                ))}
            </View>
            <TouchableRipple onPress={onToggleActivate} style={styles.activateRow} testID="activateToggle">
                <View style={styles.row}>
                    <Checkbox.Android status={state.activateSchedule ? 'checked' : 'unchecked'} onPress={onToggleActivate} />
                    <Text variant="bodyLarge">Make it my active schedule</Text>
                </View>
            </TouchableRipple>
        </AppCard>
    );
}

const styles = StyleSheet.create({
    content: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    codeField: { minHeight: 110, maxHeight: 200, fontSize: 12 },
    row: { flexDirection: 'row', alignItems: 'center' },
    previewLines: { marginTop: 8 },
    activateRow: { marginTop: 8 }
});
