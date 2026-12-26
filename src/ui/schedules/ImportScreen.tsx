import { RouteProp, useRoute } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, ScrollViewInstance, StyleSheet, View } from 'react-native';
import { Button, Checkbox, HelperText, RadioButton, Text, TextInput, TouchableRipple } from 'react-native-paper';
import { DayIndex } from '../../domain/model/Schedule';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { pickTextDocument } from '../common/Documents';
import { AppCard, ChipRow, SectionLabel } from '../components/Common';
import { AppDialog } from '../components/Dialogs';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import * as Formatters from '../../domain/logic/Formatters';
import { ImportUiState, ImportViewModel, initialImportState, ScheduleChoice, sessionCount, UpdateTarget } from './ImportViewModel';

const MONOSPACE = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

/*
 * ImportScreen
 * Paste, scan or open a share code, preview what it contains, and import it, or update one of this phone's schedules with it (the linked copy, a same-named one, or one the user picks).
 */
export function ImportScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'Import'>>();
    const viewModel = useViewModel(() => new ImportViewModel(container.repository, route.params?.code ?? ''));
    const state = useObservable(viewModel.state, initialImportState());
    const theme = useAppTheme();
    const [picking, setPicking] = useState<boolean>(false);
    const scroller = useRef<ScrollViewInstance>(null);
    const scanned = route.params?.scanned;
    const outcomeShown = state.importedMessage != null || state.importError != null;

    // The outcome is added under the Import button, which sits at the bottom edge of the screen behind a schedule's preview, so the page follows it down once it has been laid out. Without that a failed import looks like a tap that did nothing, and Done stays out of sight.
    const followOutcome = () : void =>
    {
        if (outcomeShown)
        {
            scroller.current?.scrollToEnd({ animated: true });
        }
    };

    // The scanner hands its result back through this screen's params; consume it once so a re-render does not re-apply it.
    useEffect(() =>
    {
        if (scanned != null)
        {
            viewModel.setCode(scanned);
            navigation.setParams({ scanned: undefined });
        }
    }, [scanned, viewModel, navigation]);

    // Reading the clipboard can be refused by the system (iOS asks every time), which must not surface as an unhandled rejection.
    const paste = async () : Promise<void> =>
    {
        try
        {
            const text = await Clipboard.getStringAsync();
            if (text.length > 0)
            {
                viewModel.setCode(text.trim());
            }
        }
        catch (error)
        {
            console.warn('Reading the clipboard failed', error);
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
            <ScrollView ref={scroller} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" onContentSizeChange={followOutcome}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    Paste a share code from another Iron Trek user. A new plan is added alongside yours. Scanning a schedule you already have updates your copy instead, keeping your weights, reps and history.
                </Text>
                <View>
                    <TextInput
                        mode="outlined"
                        label="Share code"
                        value={state.code}
                        onChangeText={(text) => viewModel.setCode(text)}
                        multiline
                        numberOfLines={4}
                        editable={!state.importing}
                        error={state.error != null}
                        style={[styles.codeField, { fontFamily: MONOSPACE }]}
                        testID="shareCodeInput"
                    />
                    {state.error != null ? <HelperText type="error" visible testID="importError">{state.error}</HelperText> : null}
                </View>
                <ChipRow>
                    <Button mode="contained" icon={AppIcons.qrScanner} onPress={() => navigation.navigate('Scan')} disabled={state.importing} testID="scanButton">Scan QR</Button>
                    <Button mode="outlined" icon={AppIcons.paste} onPress={() => void paste()} disabled={state.importing} testID="pasteButton">Paste</Button>
                    <Button mode="outlined" icon={AppIcons.fileOpen} onPress={() => void openFile()} disabled={state.importing} testID="openFileButton">Open file</Button>
                </ChipRow>
                {state.payload != null ? (
                    <>
                        <SectionLabel text="Preview" />
                        <Preview state={state} onToggleActivate={() => viewModel.setActivateSchedule(!state.activateSchedule)} />
                        {state.payload.kind === 'schedule' && state.choices.length > 0 ? (
                            <UpdateChoice state={state} onChoose={(update) => viewModel.setUpdateExisting(update)} onPickTarget={() => setPicking(true)} />
                        ) : null}
                        <Button mode="contained" onPress={() => void viewModel.import()} disabled={state.importing || state.importedMessage != null} testID="importButton">
                            {importButtonLabel(state)}
                        </Button>
                    </>
                ) : null}
                {state.importError != null ? <Text variant="bodyMedium" style={{ color: theme.colors.error }} testID="importFailure">{state.importError}</Text> : null}
                {state.importedMessage != null ? (
                    <>
                        <Text variant="bodyMedium" style={{ color: theme.colors.primary }} testID="importedMessage">{state.importedMessage}</Text>
                        <Button mode="outlined" onPress={() => navigation.goBack()} testID="doneButton">Done</Button>
                    </>
                ) : null}
            </ScrollView>
            {picking ? (
                <TargetPickerDialog
                    choices={state.choices}
                    selectedId={state.target?.id ?? null}
                    onPick={(scheduleId) =>
                    {
                        setPicking(false);
                        void viewModel.chooseTarget(scheduleId);
                    }}
                    onDismiss={() => setPicking(false)}
                />
            ) : null}
        </ScreenScaffold>
    );
}

function importButtonLabel(state : ImportUiState) : string
{
    const updating = state.target != null && state.updateExisting;
    if (state.importedMessage != null)
    {
        return updating ? 'Updated' : 'Imported';
    }
    return updating ? 'Update my copy' : 'Import';
}

const MERGE_DETAIL : string = 'Adds new exercises and routines and applies the sender\'s plan changes. Your weights, reps, history and own edits stay as they are.';
const FIRST_UPDATE_DETAIL : string = 'Takes the sender\'s plan: names, sets, rest times, rep ranges, and new exercises and routines. Exercises you have trained keep your weights and reps. Nothing is removed and your history stays.';

function targetTitle(target : UpdateTarget | null) : string
{
    if (target == null)
    {
        return 'Already have this schedule under another name?';
    }
    switch (target.match)
    {
        case 'linked':
            return `You already have "${target.name}"`;
        case 'name':
            return `You have a schedule named "${target.name}"`;
        case 'chosen':
            return `Update "${target.name}"?`;
    }
}

// Lands on the linked copy, else a same-named one, by default; any other schedule can be picked, which is how a renamed copy gets updated.
function UpdateChoice({ state, onChoose, onPickTarget } : { state : ImportUiState; onChoose : (update : boolean) => void; onPickTarget : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const target = state.target;
    const updating = target != null && state.updateExisting;
    const updateDetail = target == null ? 'Pick which of your schedules to update.' : (target.firstUpdate ? FIRST_UPDATE_DETAIL : MERGE_DETAIL);
    const options : { update : boolean; title : string; detail : string; testID : string; onPress : () => void }[] = [
        { update: true, title: target == null ? 'Update one of my schedules' : 'Update my copy', detail: updateDetail, testID: 'importModeUpdate', onPress: target == null ? onPickTarget : () => onChoose(true) },
        { update: false, title: 'Import as a new copy', detail: 'Adds a separate schedule and leaves yours untouched.', testID: 'importModeCopy', onPress: () => onChoose(false) }
    ];
    return (
        <AppCard testID="linkedSchedule">
            <Text variant="titleSmall" testID="updateTargetTitle">{targetTitle(target)}</Text>
            {options.map((option) => (
                <TouchableRipple key={option.testID} onPress={option.onPress} style={styles.choiceRow} testID={option.testID}>
                    <View style={styles.row}>
                        <RadioButton.Android value={option.testID} status={updating === option.update ? 'checked' : 'unchecked'} onPress={option.onPress} />
                        <View style={styles.choiceText}>
                            <Text variant="bodyLarge">{option.title}</Text>
                            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{option.detail}</Text>
                        </View>
                    </View>
                </TouchableRipple>
            ))}
            {target != null ? (
                <View style={styles.targetRow}>
                    <Text variant="bodyMedium" style={[styles.choiceText, { color: theme.colors.onSurfaceVariant }]} testID="updateTargetName">{`Updates: ${target.name}`}</Text>
                    <Button mode="text" onPress={onPickTarget} testID="changeTarget">Change</Button>
                </View>
            ) : null}
        </AppCard>
    );
}

function TargetPickerDialog({ choices, selectedId, onPick, onDismiss } : { choices : readonly ScheduleChoice[]; selectedId : number | null; onPick : (scheduleId : number) => void; onDismiss : () => void }) : React.JSX.Element
{
    return (
        <AppDialog title="Schedule to update" onDismiss={onDismiss} scrollable testID="targetPicker" actions={<Button onPress={onDismiss}>Cancel</Button>}>
            {choices.map((choice) => (
                <TouchableRipple key={choice.id} onPress={() => onPick(choice.id)} style={styles.pickerRow} testID={`targetOption-${choice.name}`}>
                    <View style={styles.row}>
                        <RadioButton.Android value={String(choice.id)} status={choice.id === selectedId ? 'checked' : 'unchecked'} onPress={() => onPick(choice.id)} />
                        <Text variant="bodyLarge" style={styles.choiceText}>{choice.name}</Text>
                    </View>
                </TouchableRipple>
            ))}
        </AppDialog>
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
    const sessions = sessionCount(payload);
    const updating = state.target != null && state.updateExisting;
    return (
        <AppCard testID="importPreview">
            <Text variant="titleMedium">{schedule.name}</Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{`${schedule.activeDayCount}/7 training days · ${schedule.allRoutines.length} routines`}</Text>
            <View style={styles.previewLines}>
                {schedule.days.map((routines, index) => (
                    <Text key={index} variant="bodyMedium">{`${DayIndex.shortNames[index]}: ${routines.length === 0 ? 'Rest' : routines.map((routine) => routine.name).join(', ')}`}</Text>
                ))}
            </View>
            {sessions > 0 ? (
                <Text variant="bodySmall" style={[styles.historyLine, { color: theme.colors.onSurfaceVariant }]} testID="importHistory">
                    {updating ? `Includes workout history (${Formatters.count(sessions, 'exercise log')}), which is not merged into an existing copy` : `Includes workout history (${Formatters.count(sessions, 'exercise log')})`}
                </Text>
            ) : null}
            {updating ? null : (
                <TouchableRipple onPress={onToggleActivate} style={styles.activateRow} testID="activateToggle">
                    <View style={styles.row}>
                        <Checkbox.Android status={state.activateSchedule ? 'checked' : 'unchecked'} onPress={onToggleActivate} />
                        <Text variant="bodyLarge">Make it my active schedule</Text>
                    </View>
                </TouchableRipple>
            )}
        </AppCard>
    );
}

const styles = StyleSheet.create({
    content: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    codeField: { minHeight: 110, maxHeight: 200, fontSize: 12 },
    row: { flexDirection: 'row', alignItems: 'center' },
    previewLines: { marginTop: 8 },
    activateRow: { marginTop: 8 },
    historyLine: { marginTop: 8 },
    choiceRow: { marginTop: 8, paddingVertical: 4 },
    choiceText: { flex: 1, paddingRight: 8 },
    targetRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4, paddingLeft: 8 },
    pickerRow: { paddingHorizontal: 16, paddingVertical: 4 }
});
