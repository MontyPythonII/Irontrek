import React, { useEffect, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Icon, IconButton, Text, TouchableRipple } from 'react-native-paper';
import * as DayStatus from '../../domain/logic/DayStatus';
import { DayState } from '../../domain/logic/DayStatus';
import * as Formatters from '../../domain/logic/Formatters';
import { LocalDate } from '../../domain/model/LocalDate';
import { DayIndex } from '../../domain/model/Schedule';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, LoadingBox, StatusBadge, statusTint } from '../components/Common';
import { SegmentedRow, SegmentOption } from '../components/Forms';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { TabRow } from '../components/TabRow';
import { Navigate, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { Sparkline } from './charts/Charts';
import { InsightsTab } from './InsightsTab';
import { initialProgressGridState, initialWorkoutLogState, ProgressCard, ProgressGridViewModel, WorkoutLogUiState, WorkoutLogViewModel } from './ProgressViewModels';

const TABS = ['Calendar', 'Exercises', 'Insights'] as const;
const VIEW_OPTIONS : SegmentOption<boolean>[] = [{ value: false, label: 'Month', key: 'month' }, { value: true, label: 'Week', key: 'week' }];
const GRID_MIN_CELL = 160;
const GRID_GAP = 10;
const GRID_PADDING = 16;

/*
 * ProgressScreen
 * Three tabs: the workout calendar (month or week), the per-exercise progress grid, and the insights drawn from workout times and muscle groups.
 */
export function ProgressScreen() : React.JSX.Element
{
    const [tab, setTab] = useState<number>(0);
    return (
        <ScreenScaffold title="Progress" testID="progressScreen">
            <TabRow tabs={TABS} selectedIndex={tab} onSelect={setTab} testIDPrefix="progressTab" />
            {tab === 0 ? <WorkoutLogTab /> : null}
            {tab === 1 ? <ProgressGridTab /> : null}
            {tab === 2 ? <InsightsTab /> : null}
        </ScreenScaffold>
    );
}

function dayStateFor(state : WorkoutLogUiState, date : LocalDate) : DayState
{
    const schedule = state.schedule;
    return DayStatus.resolve(date, schedule?.routinesFor(date) ?? [], state.completionsByDate.get(date.toString()) ?? [], state.today, schedule?.covers(date) ?? false);
}

function WorkoutLogTab() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const theme = useAppTheme();
    const viewModel = useViewModel(() => new WorkoutLogViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialWorkoutLogState());
    const [weekly, setWeekly] = useState<boolean>(false);
    const [focus, setFocus] = useState<LocalDate>(state.today);
    const todayKey = state.today.toString();

    // Jump back to today whenever the effective date changes (for example after toggling the date override).
    useEffect(() =>
    {
        setFocus(LocalDate.parse(todayKey));
    }, [todayKey]);

    if (state.loading)
    {
        return <LoadingBox />;
    }
    const openDay = (date : LocalDate) : void => Navigate.dayDetail(navigation, date.toString());
    const weekStart = focus.minusDays(DayIndex.of(focus));

    return (
        <ScrollView contentContainerStyle={styles.calendar}>
            <SegmentedRow options={VIEW_OPTIONS} selected={weekly} onSelect={setWeekly} testIDPrefix="calendarView" />
            <View style={styles.spacer16} />
            {weekly ? (
                <>
                    <NavigationHeader
                        title={`${Formatters.shortDate(weekStart)} – ${Formatters.shortDate(weekStart.plusDays(6))}`}
                        onPrevious={() => setFocus(focus.minusWeeks(1))}
                        onNext={() => setFocus(focus.plusWeeks(1))}
                        onToday={() => setFocus(state.today)}
                    />
                    <View style={styles.spacer12} />
                    {Array.from({ length: 7 }, (_, offset) => weekStart.plusDays(offset)).map((date) => (
                        <WeekDayRow
                            key={date.toString()}
                            date={date}
                            isToday={date.equals(state.today)}
                            routines={state.schedule?.routinesFor(date).map((routine) => routine.name) ?? []}
                            dayState={dayStateFor(state, date)}
                            onPress={() => openDay(date)}
                        />
                    ))}
                </>
            ) : (
                <>
                    <NavigationHeader
                        title={Formatters.monthYear(focus)}
                        onPrevious={() => setFocus(focus.minusMonths(1).withDayOfMonth(1))}
                        onNext={() => setFocus(focus.plusMonths(1).withDayOfMonth(1))}
                        onToday={() => setFocus(state.today)}
                    />
                    <View style={styles.spacer12} />
                    <MonthGrid focus={focus} today={state.today} stateFor={(date) => dayStateFor(state, date)} onOpenDay={openDay} />
                    <View style={styles.spacer12} />
                    <Legend />
                </>
            )}
            {state.schedule == null ? (
                <Text variant="bodySmall" style={[styles.noSchedule, { color: theme.colors.onSurfaceVariant }]}>No active schedule. Days only show workouts you logged.</Text>
            ) : null}
        </ScrollView>
    );
}

function NavigationHeader({ title, onPrevious, onNext, onToday } : { title : string; onPrevious : () => void; onNext : () => void; onToday : () => void }) : React.JSX.Element
{
    return (
        <View style={styles.row}>
            <TouchableRipple style={styles.flex} onPress={onToday} testID="calendarTitle">
                <Text variant="titleLarge">{title}</Text>
            </TouchableRipple>
            <IconButton icon={AppIcons.chevronLeft} onPress={onPrevious} accessibilityLabel="Previous" testID="calendarPrevious" />
            <IconButton icon={AppIcons.chevronRight} onPress={onNext} accessibilityLabel="Next" testID="calendarNext" />
        </View>
    );
}

interface MonthGridProps
{
    focus : LocalDate;
    today : LocalDate;
    stateFor : (date : LocalDate) => DayState;
    onOpenDay : (date : LocalDate) => void;
}

function MonthGrid({ focus, today, stateFor, onOpenDay } : MonthGridProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const firstOfMonth = focus.withDayOfMonth(1);
    const leading = DayIndex.of(firstOfMonth);
    const daysInMonth = focus.lengthOfMonth();
    const rows = Math.ceil((leading + daysInMonth) / 7);
    return (
        <View style={styles.monthGrid}>
            <View style={styles.row}>
                {DayIndex.shortNames.map((name) => <Text key={name} variant="labelSmall" style={[styles.flex, styles.centerText, { color: theme.colors.onSurfaceVariant }]}>{name}</Text>)}
            </View>
            {Array.from({ length: rows }, (_, row) => (
                <View key={row} style={styles.monthRow}>
                    {Array.from({ length: 7 }, (_, column) =>
                    {
                        const dayNumber = row * 7 + column - leading + 1;
                        if (dayNumber < 1 || dayNumber > daysInMonth)
                        {
                            return <View key={column} style={styles.emptyCell} />;
                        }
                        const date = firstOfMonth.withDayOfMonth(dayNumber);
                        return <DayCell key={column} date={date} isToday={date.equals(today)} dayState={stateFor(date)} onPress={() => onOpenDay(date)} />;
                    })}
                </View>
            ))}
        </View>
    );
}

function DayCell({ date, isToday, dayState, onPress } : { date : LocalDate; isToday : boolean; dayState : DayState; onPress : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const showDot = dayState === DayState.COMPLETED || dayState === DayState.PARTIAL || dayState === DayState.SKIPPED;
    const [dotColor] = statusTint(dayState, theme);
    const scheduled = dayState !== DayState.REST;
    let textColor = theme.colors.onSurfaceVariant;
    if (isToday)
    {
        textColor = theme.colors.onPrimaryContainer;
    }
    else if (scheduled)
    {
        textColor = theme.colors.onSurface;
    }
    return (
        <TouchableRipple
            onPress={onPress}
            borderless
            style={[styles.dayCell, {
                backgroundColor: isToday ? theme.colors.primaryContainer : theme.colors.surfaceContainerLowest,
                borderColor: isToday ? theme.colors.primary : theme.colors.outlineVariant,
                borderWidth: isToday ? 2 : 1,
                borderRadius: theme.shapes.small
            }]}
            accessibilityLabel={`${Formatters.longDate(date)}, ${dayState.label}`}
            testID={`day-${date.toString()}`}
        >
            <View style={styles.dayCellContent}>
                <Text variant="bodyMedium" style={{ color: textColor }}>{String(date.dayOfMonth)}</Text>
                {showDot ? <View style={[styles.dot, { backgroundColor: dotColor }]} /> : null}
            </View>
        </TouchableRipple>
    );
}

interface WeekDayRowProps
{
    date : LocalDate;
    isToday : boolean;
    routines : string[];
    dayState : DayState;
    onPress : () => void;
}

function WeekDayRow({ date, isToday, routines, dayState, onPress } : WeekDayRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard
            onPress={onPress}
            containerColor={isToday ? withAlpha(theme.colors.primaryContainer, 0.35) : theme.colors.surfaceContainerLowest}
            padding={0}
            contentStyle={styles.weekRowContent}
            style={styles.weekRow}
            testID={`week-${date.toString()}`}
        >
            <View style={styles.row}>
                <View style={styles.weekDate}>
                    <Text variant="labelMedium" style={{ color: isToday ? theme.colors.primary : theme.colors.onSurfaceVariant }}>{DayIndex.shortNames[DayIndex.of(date)]}</Text>
                    <Text variant="titleLarge" style={{ color: isToday ? theme.colors.primary : theme.colors.onSurface }}>{String(date.dayOfMonth)}</Text>
                </View>
                <Text variant="bodyLarge" numberOfLines={2} style={[styles.flex, { color: routines.length === 0 ? theme.colors.onSurfaceVariant : theme.colors.onSurface }]}>
                    {routines.length === 0 ? 'Rest day' : routines.join(', ')}
                </Text>
                {dayState !== DayState.REST && dayState !== DayState.UPCOMING ? <StatusBadge state={dayState} /> : null}
            </View>
        </AppCard>
    );
}

function Legend() : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={styles.legend}>
            {[DayState.COMPLETED, DayState.PARTIAL, DayState.SKIPPED].map((state) =>
            {
                const [color] = statusTint(state, theme);
                return (
                    <View key={state.key} style={styles.row}>
                        <View style={[styles.legendDot, { backgroundColor: color }]} />
                        <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>{state.label}</Text>
                    </View>
                );
            })}
        </View>
    );
}

function ProgressGridTab() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const viewModel = useViewModel(() => new ProgressGridViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialProgressGridState());
    const { width } = useWindowDimensions();
    const columns = Math.max(1, Math.floor((width - GRID_PADDING * 2 + GRID_GAP) / (GRID_MIN_CELL + GRID_GAP)));

    if (state.loading)
    {
        return <LoadingBox />;
    }
    if (state.cards.length === 0)
    {
        return <EmptyState icon={AppIcons.insights} title="No exercises yet" subtitle="Create exercises and log workouts to see progress charts here." />;
    }
    return (
        <FlatList
            key={`grid-${columns}`}
            data={state.cards}
            numColumns={columns}
            keyExtractor={(card) => String(card.exercise.id)}
            contentContainerStyle={styles.grid}
            renderItem={({ item, index }) => (
                <View style={[styles.gridCell, columns > 1 && index % columns !== columns - 1 ? styles.gridCellGap : null, { maxWidth: (width - GRID_PADDING * 2 - GRID_GAP * (columns - 1)) / columns }]}>
                    <ProgressGridCard card={item} today={state.today} onPress={() => navigation.navigate('ExerciseProgress', { exerciseId: item.exercise.id })} />
                </View>
            )}
        />
    );
}

function ProgressGridCard({ card, today, onPress } : { card : ProgressCard; today : LocalDate; onPress : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const hasData = card.sessionCount > 0;
    const subtitle = hasData
        ? `${card.sessionCount} ${card.sessionCount === 1 ? 'session' : 'sessions'} · ${card.lastDate != null ? Formatters.relativeDay(card.lastDate, today) : ''}`
        : 'No data yet';
    return (
        <AppCard onPress={onPress} containerColor={hasData ? theme.colors.surfaceContainerLowest : theme.colors.surfaceContainerLow} padding={14} testID={`progressCard-${card.exercise.name}`}>
            <View style={[styles.trendBadge, { backgroundColor: hasData ? theme.colors.primary : theme.colors.surfaceContainerHighest, borderRadius: theme.shapes.small }]}>
                <Icon source={AppIcons.trendingUp} size={18} color={hasData ? theme.colors.onPrimary : theme.colors.onSurfaceVariant} />
            </View>
            <Text variant="titleSmall" numberOfLines={2} style={styles.cardTitle}>{card.exercise.name}</Text>
            <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text>
            {hasData ? (
                <>
                    <View style={styles.sparkline}>
                        {card.sparkline.length >= 2 ? <Sparkline values={card.sparkline} height={36} /> : null}
                    </View>
                    <View style={styles.row}>
                        {card.peakWeight != null ? (
                            <Text variant="labelLarge" numberOfLines={1} style={[styles.shrink, { color: theme.colors.primary }]}>{`PR ${Formatters.load(card.peakWeight, card.exercise.weightUnit, card.exercise.bodyweight)}`}</Text>
                        ) : null}
                        {card.percentChange != null ? (
                            <View style={styles.changeBadge}>
                                <StatusBadge state={card.percentChange >= 0 ? DayState.COMPLETED : DayState.SKIPPED} label={Formatters.signedPercent(card.percentChange)} />
                            </View>
                        ) : null}
                    </View>
                </>
            ) : null}
        </AppCard>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    shrink: { flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    centerText: { textAlign: 'center' },
    calendar: { padding: 16 },
    spacer12: { height: 12 },
    spacer16: { height: 16 },
    noSchedule: { marginTop: 16 },
    monthGrid: { gap: 6 },
    monthRow: { flexDirection: 'row', gap: 6 },
    emptyCell: { flex: 1, height: 48 },
    dayCell: { flex: 1, height: 48 },
    dayCellContent: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    dot: { width: 6, height: 6, borderRadius: 3, marginTop: 3 },
    weekRow: { marginBottom: 8 },
    weekRowContent: { paddingHorizontal: 16, paddingVertical: 12 },
    weekDate: { width: 52 },
    legend: { flexDirection: 'row', gap: 16 },
    legendDot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
    // The row spacing sits on the list itself. A row wrapper only exists with two or more columns, so spacing placed there leaves the cards touching on a one-column phone.
    grid: { padding: GRID_PADDING, gap: GRID_GAP },
    gridCell: { flex: 1 },
    gridCellGap: { marginRight: GRID_GAP },
    trendBadge: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
    cardTitle: { marginTop: 10, marginBottom: 2 },
    sparkline: { height: 36, marginTop: 8, marginBottom: 6 },
    changeBadge: { marginLeft: 6 }
});
