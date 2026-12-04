import { RouteProp, useRoute } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Divider, Icon, IconButton, Text, TextInput, TouchableRipple } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import { Routine } from '../../domain/model/Routine';
import { DayIndex } from '../../domain/model/Schedule';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { BottomSheet } from '../components/BottomSheet';
import { AppCard, EmptyState, LoadingBox, SectionLabel } from '../components/Common';
import { DatePickerDialog } from '../components/DatePickerDialog';
import { AppSwitch } from '../components/Forms';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { initialScheduleEditorState, ScheduleEditorViewModel } from './ScheduleEditorViewModel';

type DateTarget = 'start' | 'end';

// Default length offered when an end date is first switched on.
const DEFAULT_SCHEDULE_WEEKS = 8;

/*
 * ScheduleEditorScreen
 * Create or edit a weekly schedule: name, date range, and the routines for each weekday (several per day allowed, in order).
 */
export function ScheduleEditorScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'ScheduleEditor'>>();
    const viewModel = useViewModel(() => new ScheduleEditorViewModel(container.repository, route.params?.scheduleId ?? 0));
    const state = useObservable(viewModel.state, initialScheduleEditorState());
    const theme = useAppTheme();
    const [pickerDay, setPickerDay] = useState<number | null>(null);
    const [dateTarget, setDateTarget] = useState<DateTarget | null>(null);

    useEffect(() =>
    {
        if (state.saved)
        {
            navigation.goBack();
        }
    }, [state.saved, navigation]);

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.missing)
        {
            return <EmptyState icon={AppIcons.delete} title="Schedule not found" subtitle="It may have been deleted." />;
        }
        return (
            <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
                <TextInput mode="outlined" label="Schedule name" value={state.name} onChangeText={(text) => viewModel.setName(text)} error={state.nameError} testID="scheduleName" />

                <SectionLabel text="Time period" />
                <AppCard>
                    <TouchableRipple onPress={() => setDateTarget('start')} testID="startDateRow">
                        <View style={styles.row}>
                            <Icon source={AppIcons.event} size={24} color={theme.colors.primary} />
                            <View style={[styles.flex, styles.rowText]}>
                                <Text variant="bodyLarge">Start date</Text>
                                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{Formatters.fullDate(state.startDate)}</Text>
                            </View>
                        </View>
                    </TouchableRipple>
                    <Divider style={styles.divider} />
                    <View style={styles.row}>
                        <Icon source={AppIcons.calendarOutline} size={24} color={theme.colors.primary} />
                        <TouchableRipple style={[styles.flex, styles.rowText]} onPress={() => setDateTarget('end')} disabled={state.endDate == null} testID="endDateRow">
                            <View>
                                <Text variant="bodyLarge">End date</Text>
                                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                                    {state.endDate != null ? Formatters.fullDate(state.endDate) : 'Ongoing — no end date'}
                                </Text>
                            </View>
                        </TouchableRipple>
                        <AppSwitch
                            value={state.endDate != null}
                            onValueChange={(enabled) =>
                            {
                                if (enabled)
                                {
                                    setDateTarget('end');
                                }
                                else
                                {
                                    viewModel.setEndDate(null);
                                }
                            }}
                            testID="endDateSwitch"
                        />
                    </View>
                    <Divider style={styles.divider} />
                    <TouchableRipple onPress={() => viewModel.setMakeActive(!state.makeActive)} testID="makeActiveRow">
                        <View style={styles.row}>
                            <View style={styles.flex}>
                                <Text variant="bodyLarge">Active schedule</Text>
                                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>Drives the dashboard and the workout log</Text>
                            </View>
                            <AppSwitch value={state.makeActive} onValueChange={(value) => viewModel.setMakeActive(value)} testID="makeActiveSwitch" />
                        </View>
                    </TouchableRipple>
                </AppCard>

                <SectionLabel text="Weekly plan" />
                {state.days.map((routines, dayIndex) => (
                    <DayCard
                        key={dayIndex}
                        dayIndex={dayIndex}
                        routines={routines}
                        onAdd={() => setPickerDay(dayIndex)}
                        onRemove={(position) => viewModel.removeRoutine(dayIndex, position)}
                    />
                ))}

                {state.errorMessage != null ? <Text variant="bodyMedium" style={{ color: theme.colors.error }} testID="errorMessage">{state.errorMessage}</Text> : null}
                <Button mode="contained" onPress={() => viewModel.save()} disabled={state.saving} testID="saveButton">
                    {state.isEdit ? 'Save changes' : 'Create schedule'}
                </Button>
            </ScrollView>
        );
    };

    return (
        <ScreenScaffold
            title={state.isEdit ? 'Edit schedule' : 'New schedule'}
            onBack={() => navigation.goBack()}
            actions={<Button onPress={() => viewModel.save()} disabled={state.loading || state.saving || state.missing} testID="saveAction">Save</Button>}
            insetBottom
            testID="scheduleEditor"
        >
            {body()}
            {pickerDay != null ? (
                <RoutinePickerSheet
                    dayName={DayIndex.names[pickerDay] ?? ''}
                    routines={state.availableRoutines}
                    onDismiss={() => setPickerDay(null)}
                    onPick={(routineId) =>
                    {
                        viewModel.addRoutine(pickerDay, routineId);
                        setPickerDay(null);
                    }}
                    onCreateNew={() =>
                    {
                        setPickerDay(null);
                        navigation.navigate('RoutineEditor', {});
                    }}
                />
            ) : null}
            {dateTarget != null ? (
                <DatePickerDialog
                    initial={dateTarget === 'start' ? state.startDate : (state.endDate ?? state.startDate.plusWeeks(DEFAULT_SCHEDULE_WEEKS))}
                    onDismiss={() => setDateTarget(null)}
                    onConfirm={(picked) =>
                    {
                        if (dateTarget === 'start')
                        {
                            viewModel.setStartDate(picked);
                        }
                        else
                        {
                            viewModel.setEndDate(picked);
                        }
                        setDateTarget(null);
                    }}
                />
            ) : null}
        </ScreenScaffold>
    );
}

function routineSummary(routine : Routine) : string
{
    return `${Formatters.count(routine.exerciseCount, 'exercise')} · ${Formatters.count(routine.totalSets, 'set')}`;
}

function DayCard({ dayIndex, routines, onAdd, onRemove } : { dayIndex : number; routines : readonly Routine[]; onAdd : () => void; onRemove : (position : number) => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const isRest = routines.length === 0;
    const dayName = DayIndex.names[dayIndex] ?? '';
    return (
        <AppCard containerColor={isRest ? theme.colors.surfaceContainerLow : theme.colors.surfaceContainerLowest} testID={`day-${dayName}`}>
            <View style={styles.row}>
                <Text variant="titleMedium" style={[styles.flex, { color: isRest ? theme.colors.onSurfaceVariant : theme.colors.primary }]}>{dayName}</Text>
                <Button icon={AppIcons.add} onPress={onAdd} testID={`addRoutine-${dayName}`}>{isRest ? 'Add routine' : 'Add another'}</Button>
            </View>
            {isRest ? <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>Rest day</Text> : routines.map((routine, position) => (
                <View key={`${routine.id}-${position}`} style={styles.row}>
                    <View style={styles.flex}>
                        <Text variant="bodyLarge" numberOfLines={1}>{routine.name}</Text>
                        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{routineSummary(routine)}</Text>
                    </View>
                    <IconButton icon={AppIcons.close} iconColor={theme.colors.onSurfaceVariant} onPress={() => onRemove(position)} accessibilityLabel={`Remove ${routine.name}`} />
                </View>
            ))}
        </AppCard>
    );
}

interface RoutinePickerSheetProps
{
    dayName : string;
    routines : readonly Routine[];
    onDismiss : () => void;
    onPick : (routineId : number) => void;
    onCreateNew : () => void;
}

function RoutinePickerSheet({ dayName, routines, onDismiss, onPick, onCreateNew } : RoutinePickerSheetProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <BottomSheet onDismiss={onDismiss} testID="routinePicker">
            <View style={styles.sheet}>
                <Text variant="titleLarge">{`Routine for ${dayName}`}</Text>
                {routines.length === 0 ? (
                    <Text variant="bodyMedium" style={[styles.sheetEmpty, { color: theme.colors.onSurfaceVariant }]}>You have no routines yet.</Text>
                ) : (
                    <FlatList
                        style={styles.sheetList}
                        data={routines}
                        keyExtractor={(routine) => String(routine.id)}
                        renderItem={({ item }) => (
                            <TouchableRipple onPress={() => onPick(item.id)} testID={`pickRoutine-${item.name}`}>
                                <View style={styles.sheetItem}>
                                    <Text variant="bodyLarge">{item.name}</Text>
                                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{routineSummary(item)}</Text>
                                </View>
                            </TouchableRipple>
                        )}
                    />
                )}
                <View style={[styles.row, styles.sheetActions]}>
                    <Button onPress={onCreateNew}>New routine</Button>
                    <View style={styles.flex} />
                    <Button onPress={onDismiss}>Cancel</Button>
                </View>
            </View>
        </BottomSheet>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    rowText: { marginHorizontal: 12 },
    form: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    divider: { marginVertical: 8 },
    sheet: { paddingHorizontal: 20, paddingBottom: 24 },
    sheetEmpty: { paddingVertical: 16 },
    sheetList: { maxHeight: 420, marginTop: 8 },
    sheetItem: { paddingVertical: 10 },
    sheetActions: { marginTop: 8 }
});
