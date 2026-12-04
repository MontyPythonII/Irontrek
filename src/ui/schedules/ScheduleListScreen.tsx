import React, { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Appbar, Button, FAB, Text } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import { DayIndex, Schedule } from '../../domain/model/Schedule';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, IndexBadge, LoadingBox, SectionLabel } from '../components/Common';
import { AppDialog } from '../components/Dialogs';
import { AppSwitch } from '../components/Forms';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { initialScheduleListState, ScheduleListViewModel } from './ScheduleListViewModel';

/*
 * ScheduleListScreen
 * Weekly schedules with a compact seven-day overview on each card. One schedule is active and drives the dashboard; the menu offers edit, duplicate, share, and delete.
 */
export function ScheduleListScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const theme = useAppTheme();
    const viewModel = useViewModel(() => new ScheduleListViewModel(container.repository));
    const state = useObservable(viewModel.uiState, initialScheduleListState());
    const [pendingDelete, setPendingDelete] = useState<Schedule | null>(null);
    const onCreate = () : void => navigation.navigate('ScheduleEditor', {});
    const onImport = () : void => navigation.navigate('Import', {});

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.schedules.length === 0)
        {
            return (
                <View>
                    <EmptyState
                        icon={AppIcons.calendarOutline}
                        title="No schedules yet"
                        subtitle="Plan your week by assigning routines to days, or import a schedule someone shared with you."
                        actionLabel="Create a schedule"
                        onAction={onCreate}
                    />
                    <Button onPress={onImport} style={styles.centered}>Import a share code</Button>
                </View>
            );
        }
        return (
            <FlatList
                data={state.schedules}
                keyExtractor={(schedule) => String(schedule.id)}
                contentContainerStyle={styles.list}
                ListHeaderComponent={<SectionLabel text={Formatters.count(state.schedules.length, 'schedule')} />}
                ItemSeparatorComponent={Separator}
                renderItem={({ item, index }) => (
                    <ScheduleCard
                        index={index + 1}
                        schedule={item}
                        onToggleActive={(active) => void viewModel.setActive(item, active)}
                        onEdit={() => navigation.navigate('ScheduleEditor', { scheduleId: item.id })}
                        onDuplicate={() => void viewModel.duplicate(item)}
                        onShare={() => navigation.navigate('Share', { kind: 'schedule', id: item.id })}
                        onDelete={() => setPendingDelete(item)}
                    />
                )}
            />
        );
    };

    return (
        <ScreenScaffold
            title="Schedules"
            actions={<Appbar.Action icon={AppIcons.download} onPress={onImport} accessibilityLabel="Import a share code" testID="importAction" />}
            fab={<FAB icon={AppIcons.add} label="New schedule" onPress={onCreate} testID="newScheduleFab" />}
            testID="scheduleList"
        >
            {body()}
            {pendingDelete != null ? (
                <AppDialog
                    title={`Delete ${pendingDelete.name}?`}
                    onDismiss={() => setPendingDelete(null)}
                    testID="deleteScheduleDialog"
                    actions={(
                        <>
                            <Button onPress={() => setPendingDelete(null)}>Cancel</Button>
                            <Button
                                onPress={() =>
                                {
                                    void viewModel.delete(pendingDelete, false);
                                    setPendingDelete(null);
                                }}
                                testID="deleteScheduleOnly"
                            >
                                Schedule only
                            </Button>
                            <Button
                                textColor={theme.colors.error}
                                onPress={() =>
                                {
                                    void viewModel.delete(pendingDelete, true);
                                    setPendingDelete(null);
                                }}
                                testID="deleteWithContents"
                            >
                                Delete with contents
                            </Button>
                        </>
                    )}
                >
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                        You can keep its routines and exercises for other schedules, or remove the ones nothing else uses.
                    </Text>
                </AppDialog>
            ) : null}
        </ScreenScaffold>
    );
}

function Separator() : React.JSX.Element
{
    return <View style={styles.separator} />;
}

export function dateRange(schedule : Schedule) : string
{
    const start = Formatters.fullDate(schedule.startDate);
    const end = schedule.endDate != null ? Formatters.fullDate(schedule.endDate) : 'ongoing';
    return `${start} – ${end}`;
}

interface ScheduleCardProps
{
    index : number;
    schedule : Schedule;
    onToggleActive : (active : boolean) => void;
    onEdit : () => void;
    onDuplicate : () => void;
    onShare : () => void;
    onDelete : () => void;
}

function ScheduleCard({ index, schedule, onToggleActive, onEdit, onDuplicate, onShare, onDelete } : ScheduleCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard
            onPress={onEdit}
            containerColor={schedule.isActive ? withAlpha(theme.colors.primaryContainer, 0.35) : theme.colors.surfaceContainerLowest}
            borderColor={schedule.isActive ? withAlpha(theme.colors.primary, 0.5) : theme.colors.outlineVariant}
            testID={`scheduleCard-${schedule.name}`}
        >
            <View style={styles.row}>
                <IndexBadge index={index} filled={schedule.isActive} />
                <View style={[styles.flex, styles.titleBlock]}>
                    <Text variant="titleMedium" numberOfLines={1}>{schedule.name}</Text>
                    <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                        {`${schedule.activeDayCount}/7 training days · ${dateRange(schedule)}`}
                    </Text>
                </View>
                <OverflowMenu
                    testID={`scheduleMenu-${schedule.name}`}
                    actions={[
                        { label: 'Edit', icon: AppIcons.edit, onPress: onEdit },
                        { label: 'Duplicate', icon: AppIcons.copy, onPress: onDuplicate, testID: 'menuDuplicate' },
                        { label: 'Share', icon: AppIcons.share, onPress: onShare, testID: 'menuShare' },
                        { label: 'Delete', icon: AppIcons.delete, onPress: onDelete, destructive: true, testID: 'menuDelete' }
                    ]}
                />
            </View>
            <View style={styles.week}>
                {schedule.days.map((routines, dayIndex) =>
                {
                    const filled = routines.length > 0;
                    return (
                        <View key={dayIndex} style={[styles.day, { backgroundColor: filled ? theme.colors.primary : theme.colors.surfaceContainerHigh, borderRadius: theme.shapes.extraSmall }]}>
                            <Text variant="labelMedium" style={{ color: filled ? theme.colors.onPrimary : theme.colors.onSurfaceVariant }}>{DayIndex.initials[dayIndex]}</Text>
                        </View>
                    );
                })}
            </View>
            <View style={[styles.row, styles.activeRow]}>
                <Text variant="bodyMedium" style={[styles.flex, { color: schedule.isActive ? theme.colors.primary : theme.colors.onSurfaceVariant }]}>
                    {schedule.isActive ? 'Active schedule' : 'Set as active'}
                </Text>
                <AppSwitch value={schedule.isActive} onValueChange={onToggleActive} testID={`activeSwitch-${schedule.name}`} accessibilityLabel={`Active ${schedule.name}`} />
            </View>
        </AppCard>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    centered: { alignSelf: 'center' },
    list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 96 },
    separator: { height: 10 },
    titleBlock: { marginLeft: 12 },
    week: { flexDirection: 'row', gap: 6, marginTop: 12 },
    day: { flex: 1, height: 34, alignItems: 'center', justifyContent: 'center' },
    activeRow: { marginTop: 12 }
});
