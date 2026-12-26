import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Divider, Icon, Text, TouchableRipple } from 'react-native-paper';
import { AccentPalette, ThemeMode } from '../../data/settings/SettingsRepository';
import * as Formatters from '../../domain/logic/Formatters';
import { LocalDate } from '../../domain/model/LocalDate';
import { WeightUnit } from '../../domain/model/Units';
import { IronTrekNative } from '../../native/IronTrekNative';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { pickTextDocument, saveTextDocument } from '../common/Documents';
import { AppCard, SectionLabel } from '../components/Common';
import { DatePickerDialog } from '../components/DatePickerDialog';
import { ConfirmDialog } from '../components/Dialogs';
import { SegmentedRow, SegmentOption, ToggleRow } from '../components/Forms';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { useAppNavigation } from '../navigation/Routes';
import { toHex } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { backupFileName, confirmText, PendingAction, SettingsViewModel } from './SettingsViewModel';

const THEME_OPTIONS : SegmentOption<ThemeMode>[] = ThemeMode.entries.map((mode) => ({ value: mode, label: mode.displayName, key: mode.storageKey }));
const WEIGHT_OPTIONS : SegmentOption<WeightUnit>[] = WeightUnit.entries.map((unit) => ({ value: unit, label: unit.label, key: unit.storageKey }));

// Material You palettes exist from Android 12 (API 31); elsewhere the switch is hidden, as in the original.
const SUPPORTS_DYNAMIC_COLOR : boolean = Platform.OS === 'android' && Number(Platform.Version) >= 31;

// Only the Android module can say whether notifications are allowed and open their settings. Where it cannot, a row claiming "Notifications allowed" would be a guess, so there is none.
const CAN_READ_NOTIFICATION_STATUS : boolean = Platform.OS === 'android' && IronTrekNative != null;

/*
 * SettingsScreen
 * Grouped preferences: appearance, workout behaviour, data management (backup, restore, sample plan, resets), and a developer date override for previewing other days.
 */
export function SettingsScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const viewModel = useViewModel(() => new SettingsViewModel(container.repository, container.settings));
    const settings = useObservable(viewModel.uiState, viewModel.current());
    const snackbar = useSnackbar(viewModel.messages);
    const [pending, setPending] = useState<PendingAction | null>(null);
    const [showDatePicker, setShowDatePicker] = useState<boolean>(false);

    // One backup at a time: a second tap while the file picker is opening would start a second save that the first then resolves as cancelled. "Backup saved" is only said when the file is known to have been written; the share sheet used off Android gives its own feedback and does not report back.
    const backingUp = useRef<boolean>(false);
    const backUp = async () : Promise<void> =>
    {
        if (backingUp.current)
        {
            return;
        }
        backingUp.current = true;
        try
        {
            const json = await viewModel.buildBackup();
            if (await saveTextDocument(backupFileName(), 'application/json', json) === 'saved')
            {
                viewModel.notify('Backup saved');
            }
        }
        catch (error)
        {
            viewModel.notify(`Backup failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        finally
        {
            backingUp.current = false;
        }
    };

    const restore = async () : Promise<void> =>
    {
        try
        {
            const json = await pickTextDocument();
            if (json != null)
            {
                setPending({ kind: 'restore', json });
            }
        }
        catch (error)
        {
            viewModel.notify(`Could not read the file: ${error instanceof Error ? error.message : String(error)}`);
        }
    };

    const confirm = pending != null ? confirmText(pending) : null;

    return (
        <ScreenScaffold title="Settings" onBack={() => navigation.goBack()} snackbar={snackbar} insetBottom testID="settingsScreen">
            <ScrollView contentContainerStyle={styles.content} testID="settingsScroll">
                <SectionLabel text="Appearance" />
                <AppCard>
                    <Text variant="titleSmall">Theme</Text>
                    <SegmentedRow options={THEME_OPTIONS} selected={settings.themeMode} onSelect={(mode) => viewModel.setThemeMode(mode)} style={styles.gapTop} testIDPrefix="theme" />
                    {SUPPORTS_DYNAMIC_COLOR ? (
                        <View style={styles.gapTop}>
                            <ToggleRow
                                title="Dynamic colour"
                                subtitle="Match your wallpaper's colours"
                                checked={settings.dynamicColor}
                                onCheckedChange={(enabled) => viewModel.setDynamicColor(enabled)}
                                testID="dynamicColorToggle"
                            />
                        </View>
                    ) : null}
                    {!settings.dynamicColor ? (
                        <View style={styles.accentBlock}>
                            <Text variant="titleSmall">Accent</Text>
                            <View style={styles.swatchRow}>
                                {AccentPalette.entries.map((accent) => (
                                    <AccentSwatch key={accent.storageKey} accent={accent} selected={settings.accent === accent} onPress={() => viewModel.setAccent(accent)} />
                                ))}
                            </View>
                        </View>
                    ) : null}
                    <View style={styles.smallGap}>
                        <ToggleRow
                            title="Show descriptions"
                            subtitle="Routine and exercise notes on cards"
                            checked={settings.showDescriptions}
                            onCheckedChange={(enabled) => viewModel.setShowDescriptions(enabled)}
                            testID="showDescriptionsToggle"
                        />
                    </View>
                </AppCard>

                <SectionLabel text="Workout" />
                <AppCard>
                    <View style={styles.unitRow}>
                        <View style={styles.flex}>
                            <Text variant="bodyLarge">Default weight unit</Text>
                            <WeightUnitCaption />
                        </View>
                        <SegmentedRow options={WEIGHT_OPTIONS} selected={settings.defaultWeightUnit} onSelect={(unit) => viewModel.setDefaultWeightUnit(unit)} style={styles.unitToggle} testIDPrefix="defaultUnit" />
                    </View>
                    <Divider style={styles.divider} />
                    <ToggleRow title="Auto-start rest timer" subtitle="Begin resting as soon as a set is done" checked={settings.autoStartRestTimer} onCheckedChange={(enabled) => viewModel.setAutoStartRestTimer(enabled)} testID="autoRestToggle" />
                    <ToggleRow title="Keep screen on" subtitle="While a workout is open" checked={settings.keepScreenOn} onCheckedChange={(enabled) => viewModel.setKeepScreenOn(enabled)} testID="keepScreenOnToggle" />
                    <ToggleRow title="Sound cues" subtitle="Chime when timers finish" checked={settings.soundCues} onCheckedChange={(enabled) => viewModel.setSoundCues(enabled)} testID="soundCuesToggle" />
                    <ToggleRow title="Vibration cues" subtitle="Buzz on timer and set events" checked={settings.hapticCues} onCheckedChange={(enabled) => viewModel.setHapticCues(enabled)} testID="hapticCuesToggle" />
                    <ToggleRow title="Remember exercise choice" subtitle="Pre-select the alternative you picked last time" checked={settings.rememberAlternativeChoice} onCheckedChange={(enabled) => viewModel.setRememberAlternativeChoice(enabled)} testID="rememberChoiceToggle" />
                    <ToggleRow title="Barbell weight per side" subtitle="Type the plates on one side during a workout; the bar is added for you" checked={settings.barWeightPerSide} onCheckedChange={(enabled) => viewModel.setBarWeightPerSide(enabled)} testID="barPerSideToggle" />
                    <ToggleRow title="Background timer alerts" subtitle="Keep counting down and notify you when the app is not open" checked={settings.backgroundTimerAlerts} onCheckedChange={(enabled) => viewModel.setBackgroundTimerAlerts(enabled)} testID="backgroundAlertsToggle" />
                    {settings.backgroundTimerAlerts && CAN_READ_NOTIFICATION_STATUS ? <NotificationStatusRow /> : null}
                </AppCard>

                <SectionLabel text="Data" />
                <AppCard>
                    <ActionRow title="Back up to file" subtitle="Save every exercise, routine, schedule, and log as JSON" onPress={() => void backUp()} testID="backupRow" />
                    <Divider />
                    <ActionRow title="Restore from file" subtitle="Replace everything with a backup" onPress={() => void restore()} testID="restoreRow" />
                    <Divider />
                    <ActionRow title="Load sample plan" subtitle="Add a starter schedule with routines and exercises" onPress={() => setPending({ kind: 'loadSample' })} testID="loadSampleRow" />
                    <Divider />
                    <ActionRow title="Reset exercise defaults" subtitle="Make every exercise's sets uniform again" danger onPress={() => setPending({ kind: 'resetDefaults' })} testID="resetDefaultsRow" />
                    <Divider />
                    <ActionRow title="Clear workout history" subtitle="Delete all logged sessions and completions" danger onPress={() => setPending({ kind: 'clearProgress' })} testID="clearHistoryRow" />
                    <Divider />
                    <ActionRow title="Delete all data" subtitle="Remove everything and start from scratch" danger onPress={() => setPending({ kind: 'deleteAll' })} testID="deleteAllRow" />
                </AppCard>

                <SectionLabel text="Developer" />
                <AppCard>
                    <ActionRow
                        title="Date override"
                        subtitle={settings.dateOverride != null ? `App behaves as if today is ${Formatters.fullDate(settings.dateOverride)}` : 'Using the real date'}
                        onPress={() => setShowDatePicker(true)}
                        testID="dateOverrideRow"
                    />
                    {settings.dateOverride != null
                        ? <Button mode="text" onPress={() => viewModel.setDateOverride(null)} style={styles.clearButton} testID="clearOverride">Clear override</Button>
                        : null}
                </AppCard>

                <Footer />
            </ScrollView>

            {pending != null && confirm != null ? (
                <ConfirmDialog
                    title={confirm.title}
                    message={confirm.message}
                    confirmLabel={confirm.confirmLabel}
                    destructive={confirm.destructive}
                    onDismiss={() => setPending(null)}
                    onConfirm={() =>
                    {
                        void viewModel.perform(pending);
                        setPending(null);
                    }}
                />
            ) : null}

            {showDatePicker ? (
                <DatePickerDialog
                    initial={settings.dateOverride ?? LocalDate.now()}
                    label="Date override"
                    onDismiss={() => setShowDatePicker(false)}
                    onConfirm={(date) =>
                    {
                        viewModel.setDateOverride(date);
                        setShowDatePicker(false);
                    }}
                />
            ) : null}
        </ScreenScaffold>
    );
}

function WeightUnitCaption() : React.JSX.Element
{
    const theme = useAppTheme();
    return <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>Used for new exercises</Text>;
}

function Footer() : React.JSX.Element
{
    const theme = useAppTheme();
    return <Text variant="bodySmall" style={[styles.footer, { color: theme.colors.onSurfaceVariant }]}>Iron Trek · personal workout tracker</Text>;
}

function readNotificationsEnabled() : boolean
{
    return IronTrekNative?.areNotificationsEnabled() ?? true;
}

// Shows whether the system will actually display timer alerts and offers the quickest way to fix it: the runtime permission prompt on Android 13+, otherwise the app's notification settings.
function NotificationStatusRow() : React.JSX.Element
{
    const [enabled, setEnabled] = useState<boolean>(readNotificationsEnabled);
    const refresh = useCallback(() => setEnabled(readNotificationsEnabled()), []);

    useEffect(() =>
    {
        const subscription = AppState.addEventListener('change', (state) =>
        {
            if (state === 'active')
            {
                refresh();
            }
        });
        return () => subscription.remove();
    }, [refresh]);

    const fix = async () : Promise<void> =>
    {
        try
        {
            const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
            const needsRuntimePermission = Platform.OS === 'android' && Number(Platform.Version) >= 33 && !(await PermissionsAndroid.check(permission));
            if (needsRuntimePermission)
            {
                const result = await PermissionsAndroid.request(permission);
                // A permanent denial no longer shows the prompt, so fall through to the settings page.
                if (result !== PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)
                {
                    refresh();
                    return;
                }
            }
            IronTrekNative?.openNotificationSettings();
        }
        catch (error)
        {
            console.warn('Opening the notification permission failed', error);
        }
    };

    return (
        <ActionRow
            title={enabled ? 'Notifications allowed' : 'Notifications are off'}
            subtitle={enabled ? 'Alerts will show when a rest or timed set finishes in the background' : 'Tap to allow Iron Trek to post timer alerts'}
            danger={!enabled}
            onPress={() => void fix()}
            testID="notificationStatus"
        />
    );
}

function ActionRow({ title, subtitle, danger = false, onPress, testID } : { title : string; subtitle : string; danger? : boolean; onPress : () => void; testID? : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <TouchableRipple onPress={onPress} accessibilityRole="button" accessibilityLabel={title} testID={testID}>
            <View style={styles.actionRow}>
                <View style={styles.flex}>
                    <Text variant="bodyLarge" style={{ color: danger ? theme.colors.error : theme.colors.onSurface }}>{title}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text>
                </View>
                <Icon source={AppIcons.chevronRight} size={24} color={theme.colors.onSurfaceVariant} />
            </View>
        </TouchableRipple>
    );
}

function AccentSwatch({ accent, selected, onPress } : { accent : AccentPalette; selected : boolean; onPress : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <TouchableRipple
            onPress={onPress}
            borderless
            style={[
                styles.swatch,
                {
                    backgroundColor: toHex(accent.seedArgb),
                    borderWidth: selected ? 3 : 1,
                    borderColor: selected ? theme.colors.onSurface : theme.colors.outlineVariant
                }
            ]}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={accent.displayName}
            testID={`accent-${accent.displayName}`}
        >
            <View style={styles.swatchInner}>
                {selected ? <Icon source={AppIcons.check} size={18} color="#FFFFFF" /> : null}
            </View>
        </TouchableRipple>
    );
}

const styles = StyleSheet.create({
    content: { paddingHorizontal: 16, paddingBottom: 32 },
    gapTop: { marginTop: 8 },
    smallGap: { marginTop: 4 },
    accentBlock: { marginTop: 12 },
    swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 },
    swatch: { width: 36, height: 36, borderRadius: 18, overflow: 'hidden' },
    swatchInner: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    unitRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    unitToggle: { width: 132 },
    flex: { flex: 1 },
    divider: { marginVertical: 8 },
    actionRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
    clearButton: { alignSelf: 'flex-start' },
    footer: { textAlign: 'center', padding: 8, marginTop: 24 }
});
