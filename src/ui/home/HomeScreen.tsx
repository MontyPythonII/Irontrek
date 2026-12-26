import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Appbar, Button, Icon, Text } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as Supersets from '../../domain/logic/Supersets';
import * as TimeInsights from '../../domain/logic/TimeInsights';
import { UsualDuration } from '../../domain/logic/TimeInsights';
import * as WeekSummaries from '../../domain/logic/WeekSummary';
import { WeekSummary } from '../../domain/logic/WeekSummary';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { DayIndex } from '../../domain/model/Schedule';
import { CompletionStatus } from '../../domain/model/Units';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, LoadingBox, SectionLabel, StatColumn, StatusBadge, toDayState } from '../components/Common';
import { HeroSurface, useOnHero } from '../components/HeroSurface';
import { AppBarTitle, ScreenScaffold } from '../components/ScreenScaffold';
import { Navigate, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { HomeUiState, HomeViewModel, initialHomeState, TodayRoutine, UpcomingDay } from './HomeViewModel';

/*
 * HomeScreen
 * Dashboard: greeting, this week's workouts, training time and streak, one hero card per routine scheduled today (each independently startable, resumable, or reviewable), the upcoming days strip, and a quick-start list so any routine can be trained ad hoc.
 */
export function HomeScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const viewModel = useViewModel(() => new HomeViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialHomeState());
    const scheduleId = state.schedule?.id ?? null;
    const startWorkout = (routineId : number) : void => Navigate.workout(navigation, routineId, scheduleId);
    const openDay = (date : LocalDate) : void => Navigate.dayDetail(navigation, date.toString());

    return (
        <ScreenScaffold
            titleContent={<AppBarTitle title="Iron Trek" subtitle={state.schedule?.name ?? 'No active schedule'} />}
            actions={(
                <>
                    <Appbar.Action icon={AppIcons.calendarOutline} onPress={() => openDay(state.today)} accessibilityLabel="Today's log" testID="todayLogButton" />
                    <Appbar.Action icon={AppIcons.settingsOutline} onPress={() => navigation.navigate('Settings')} accessibilityLabel="Settings" testID="settingsButton" />
                </>
            )}
            testID="homeScreen"
        >
            {state.loading ? <LoadingBox /> : (
                <ScrollView contentContainerStyle={styles.list}>
                    <Greeting state={state} />
                    {WeekSummaries.hasContent(state.week) ? <WeekCard week={state.week} onPress={() => Navigate.tab(navigation, 'Progress')} /> : null}
                    <TodaySection state={state} onStart={startWorkout} onOpenDay={openDay} onOpenSchedules={() => Navigate.tab(navigation, 'Schedules')} />
                    {state.extraCompletions.length > 0 ? (
                        <>
                            <SectionLabel text="Also logged today" />
                            {state.extraCompletions.map((completion) => (
                                <AppCard key={`extra-${completion.id}`} onPress={() => openDay(state.today)} padding={0} contentStyle={styles.compactCard}>
                                    <View style={styles.row}>
                                        <View style={styles.flex}>
                                            <Text variant="titleMedium" numberOfLines={1}>{completion.routineName}</Text>
                                            <MutedText text="Not on today's plan" />
                                        </View>
                                        <StatusBadge state={toDayState(completion.status)} />
                                    </View>
                                </AppCard>
                            ))}
                        </>
                    ) : null}
                    {state.upcoming.length > 0 ? (
                        <>
                            <SectionLabel text="Upcoming" />
                            {state.upcoming.map((day) => <UpcomingDayCard key={day.date.toString()} day={day} today={state.today} onPress={() => openDay(day.date)} />)}
                        </>
                    ) : null}
                    {state.allRoutines.length > 0 ? (
                        <>
                            <SectionLabel text="Start any routine" />
                            {state.allRoutines.map((routine) => (
                                <QuickStartRow key={`quick-${routine.id}`} routine={routine} usual={state.usualByRoutine.get(routine.id) ?? null} onStart={() => startWorkout(routine.id)} />
                            ))}
                        </>
                    ) : (
                        <EmptyState
                            icon={AppIcons.eventAvailable}
                            title="No routines yet"
                            subtitle="Create a routine from your exercises to start training."
                            actionLabel="Create a routine"
                            onAction={() => Navigate.tab(navigation, 'Routines')}
                        />
                    )}
                </ScrollView>
            )}
        </ScreenScaffold>
    );
}

interface TodaySectionProps
{
    state : HomeUiState;
    onStart : (routineId : number) => void;
    onOpenDay : (date : LocalDate) => void;
    onOpenSchedules : () => void;
}

function TodaySection({ state, onStart, onOpenDay, onOpenSchedules } : TodaySectionProps) : React.JSX.Element
{
    if (state.schedule == null)
    {
        return (
            <EmptyState
                icon={AppIcons.eventAvailable}
                title="No active schedule"
                subtitle="Pick a schedule to see today's plan here, or start any routine below."
                actionLabel="Choose a schedule"
                onAction={onOpenSchedules}
            />
        );
    }
    if (state.todayRoutines.length === 0)
    {
        return <RestDayCard today={state.today} />;
    }
    return (
        <>
            {/* The position is part of the key because older plans can hold one routine twice on a day. */}
            {state.todayRoutines.map((entry, index) => (
                <TodayRoutineCard
                    key={`${entry.routine.id}-${index}`}
                    entry={entry}
                    today={state.today}
                    showDateLabel={index === 0}
                    showDescriptions={state.showDescriptions}
                    onStart={() => onStart(entry.routine.id)}
                    onView={() => onOpenDay(state.today)}
                />
            ))}
        </>
    );
}

function greetingFor(hour : number) : string
{
    if (hour < 12)
    {
        return 'Good morning';
    }
    return hour < 17 ? 'Good afternoon' : 'Good evening';
}

function Greeting({ state } : { state : HomeUiState }) : React.JSX.Element
{
    const theme = useAppTheme();
    let subtitle = "Here's your training for today.";
    if (state.dateOverridden)
    {
        subtitle = `Viewing ${Formatters.fullDate(state.today)} (date override on)`;
    }
    else if (state.schedule == null)
    {
        subtitle = 'Select an active schedule to see your plan.';
    }
    return (
        <View style={styles.greeting}>
            <Text variant="headlineMedium">{greetingFor(new Date().getHours())}</Text>
            <Text variant="bodyMedium" style={{ color: state.dateOverridden ? theme.colors.error : theme.colors.onSurfaceVariant }}>{subtitle}</Text>
        </View>
    );
}

// The caption under the week's workout count. Workouts done outside the plan are not part of "3 of 4", so they are named beside it.
export function workoutsCaption(week : WeekSummary) : string
{
    return week.planned > 0 && week.extra > 0 ? `Workouts · +${week.extra} extra` : 'Workouts';
}

// "5 days", counting workout days; the caption says it is a streak.
export function streakLabel(days : number) : string
{
    return Formatters.count(days, 'day');
}

// This week at a glance: workouts done against the plan, time trained, and the run of workout days. Tapping it opens the Progress tab, where the detail is.
function WeekCard({ week, onPress } : { week : WeekSummary; onPress : () => void }) : React.JSX.Element
{
    return (
        <AppCard onPress={onPress} padding={0} contentStyle={styles.weekCard} testID="weekCard" accessibilityLabel="This week">
            <SectionLabel text="This week" style={styles.weekLabel} />
            <View style={styles.weekStats}>
                <View testID="weekWorkouts"><StatColumn value={WeekSummaries.workoutsLabel(week)} caption={workoutsCaption(week)} /></View>
                <View testID="weekTime"><StatColumn value={week.trainingSeconds > 0 ? Formatters.longDuration(week.trainingSeconds) : '–'} caption="Training time" /></View>
                {week.streak != null ? <View testID="weekStreak"><StatColumn value={streakLabel(week.streak)} caption="Streak" /></View> : null}
            </View>
        </AppCard>
    );
}

function todayLabel(today : LocalDate) : string
{
    return `Today · ${DayIndex.names[DayIndex.of(today)]}`.toUpperCase();
}

interface TodayRoutineCardProps
{
    entry : TodayRoutine;
    today : LocalDate;
    showDateLabel : boolean;
    showDescriptions : boolean;
    onStart : () => void;
    onView : () => void;
}

function heroButtonLabel(entry : TodayRoutine) : string
{
    if (entry.status != null && !entry.inProgress)
    {
        return 'View';
    }
    return entry.inProgress ? 'Resume' : 'Start';
}

function TodayRoutineCard({ entry, today, showDateLabel, showDescriptions, onStart, onView } : TodayRoutineCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const routine = entry.routine;
    const reviewOnly = entry.status != null && !entry.inProgress;
    const onHero = useOnHero();
    const caption = withAlpha(onHero, 0.7);
    return (
        <HeroSurface testID={`todayRoutine-${routine.id}`}>
            {showDateLabel ? <Text variant="labelSmall" style={[styles.heroDate, { color: withAlpha(onHero, 0.75) }]}>{todayLabel(today)}</Text> : null}
            <View style={styles.heroHeader}>
                <View style={styles.flex}>
                    <Text variant="headlineSmall" style={{ color: onHero }}>{routine.name}</Text>
                    {showDescriptions && routine.description.trim().length > 0
                        ? <Text variant="bodyMedium" style={{ color: withAlpha(onHero, 0.8) }}>{routine.description}</Text>
                        : null}
                    {entry.status != null ? <StatusLine status={entry.status} /> : null}
                    {!reviewOnly && entry.usual != null ? (
                        <View style={[styles.row, styles.statusLine]}>
                            <Icon source={AppIcons.schedule} size={16} color={withAlpha(onHero, 0.8)} />
                            <Text variant="labelLarge" style={[styles.statusText, { color: withAlpha(onHero, 0.8) }]} testID={`usualTime-${routine.id}`}>{TimeInsights.usualLabel(entry.usual)}</Text>
                        </View>
                    ) : null}
                </View>
                <Button
                    mode="contained"
                    icon={AppIcons.play}
                    buttonColor={onHero}
                    textColor={theme.colors.primary}
                    onPress={reviewOnly ? onView : onStart}
                    disabled={!reviewOnly && routine.isEmpty}
                    style={styles.heroButton}
                    testID={`heroButton-${routine.id}`}
                >
                    {heroButtonLabel(entry)}
                </Button>
            </View>
            <View style={styles.heroStats}>
                <StatColumn value={String(routine.exerciseCount)} caption="Exercises" valueColor={onHero} captionColor={caption} />
                <StatColumn value={String(routine.totalSets)} caption="Total sets" valueColor={onHero} captionColor={caption} />
                {routine.totalVolume > 0 ? <StatColumn value={Formatters.compactNumber(routine.totalVolume)} caption="Volume" valueColor={onHero} captionColor={caption} /> : null}
                {reviewOnly && entry.durationSeconds != null
                    ? <StatColumn value={Formatters.elapsed(entry.durationSeconds)} caption="Time" valueColor={onHero} captionColor={caption} />
                    : null}
            </View>
            <View style={styles.heroTiles}>
                {routine.slots.map((slot, index) => <HeroExerciseTile key={index} index={index + 1} slot={slot} blockLabel={heroBlockLabel(routine, index)} />)}
            </View>
        </HeroSurface>
    );
}

function statusIcon(status : CompletionStatus) : string
{
    if (status === CompletionStatus.COMPLETED)
    {
        return AppIcons.checkCircle;
    }
    return status === CompletionStatus.PARTIAL ? AppIcons.pieChart : AppIcons.skipNext;
}

function StatusLine({ status } : { status : CompletionStatus }) : React.JSX.Element
{
    const onHero = useOnHero();
    return (
        <View style={[styles.row, styles.statusLine]}>
            <Icon source={statusIcon(status)} size={16} color={onHero} />
            <Text variant="labelLarge" style={[styles.statusText, { color: onHero }]}>{status.displayName}</Text>
        </View>
    );
}

// "Superset" or "Circuit" for a slot that is done back to back with its neighbours, so the plan for the day shows which exercises go together.
export function heroBlockLabel(routine : Routine, slotIndex : number) : string | null
{
    const size = routine.blockOf(slotIndex).length;
    return size < 2 ? null : Supersets.blockLabel(size);
}

function HeroExerciseTile({ index, slot, blockLabel } : { index : number; slot : RoutineSlot; blockLabel : string | null }) : React.JSX.Element
{
    const theme = useAppTheme();
    const onHero = theme.onHero;
    const exercise = slot.primary;
    const sets = blockLabel == null ? Formatters.setsSummary(exercise) : `${blockLabel} · ${Formatters.setsSummary(exercise)}`;
    const summary = slot.hasAlternatives ? `${sets} · or ${slot.alternatives.map((option) => option.name).join(', ')}` : sets;
    return (
        <View style={[styles.row, styles.heroTile, { backgroundColor: withAlpha(onHero, 0.12), borderRadius: theme.shapes.small }]}>
            <View style={[styles.heroTileIndex, { backgroundColor: withAlpha(onHero, 0.18), borderRadius: theme.shapes.extraSmall }]}>
                <Text variant="labelMedium" style={{ color: onHero }}>{String(index)}</Text>
            </View>
            <View style={styles.flex}>
                <View style={styles.row}>
                    <Text variant="bodyMedium" numberOfLines={1} style={[styles.shrink, { color: onHero }]}>{exercise.name}</Text>
                    {slot.hasAlternatives ? (
                        <View style={styles.swapIcon} accessibilityLabel="Has alternatives">
                            <Icon source={AppIcons.swap} size={16} color={withAlpha(onHero, 0.8)} />
                        </View>
                    ) : null}
                </View>
                <Text variant="bodySmall" numberOfLines={1} style={{ color: withAlpha(onHero, 0.7) }}>{summary}</Text>
            </View>
        </View>
    );
}

function RestDayCard({ today } : { today : LocalDate }) : React.JSX.Element
{
    const onHero = useOnHero();
    return (
        <HeroSurface testID="restDayCard">
            <Text variant="labelSmall" style={[styles.heroDate, { color: withAlpha(onHero, 0.75) }]}>{todayLabel(today)}</Text>
            <Text variant="headlineSmall" style={{ color: onHero }}>Rest day</Text>
            <Text variant="bodyMedium" style={[styles.restText, { color: withAlpha(onHero, 0.8) }]}>No exercises planned. Recover well.</Text>
        </HeroSurface>
    );
}

function upcomingPreview(routine : Routine) : string
{
    const names = routine.slots.slice(0, 3).map((slot) => slot.hasAlternatives ? `${slot.primary.name} ⇄` : slot.primary.name).join(' · ');
    const extra = routine.slots.length - 3;
    return extra > 0 ? `${names} · +${extra} more` : names;
}

function UpcomingDayCard({ day, today, onPress } : { day : UpcomingDay; today : LocalDate; onPress : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const isTomorrow = day.date.equals(today.plusDays(1));
    const label = isTomorrow ? 'Tomorrow' : DayIndex.names[DayIndex.of(day.date)];
    const first = day.routines[0];
    return (
        <AppCard onPress={onPress} containerColor={isTomorrow ? withAlpha(theme.colors.primaryContainer, 0.35) : theme.colors.surfaceContainerLowest} testID={`upcoming-${day.date.toString()}`}>
            <Text variant="labelSmall" style={{ color: isTomorrow ? theme.colors.primary : theme.colors.onSurfaceVariant }}>
                {`${(label ?? '').toUpperCase()} · ${Formatters.shortDate(day.date)}`}
            </Text>
            <Text variant="titleMedium" numberOfLines={1} style={[styles.upcomingTitle, { color: first == null ? theme.colors.onSurfaceVariant : theme.colors.onSurface }]}>
                {first == null ? 'Rest day' : day.routines.map((routine) => routine.name).join(', ')}
            </Text>
            {first != null ? <Text variant="bodySmall" numberOfLines={2} style={{ color: theme.colors.onSurfaceVariant }}>{upcomingPreview(first)}</Text> : null}
        </AppCard>
    );
}

// A routine with nothing in it cannot be trained, and starting it would only open the "Nothing to train" dead end, so its row is not a button.
export function quickStartSummary(routine : Routine, usual : UsualDuration | null) : string
{
    if (routine.isEmpty)
    {
        return 'No exercises yet';
    }
    const size = `${Formatters.count(routine.exerciseCount, 'exercise')} · ${Formatters.count(routine.totalSets, 'set')}`;
    return usual == null ? size : `${size} · ${TimeInsights.aboutDuration(usual.seconds)}`;
}

function QuickStartRow({ routine, usual, onStart } : { routine : Routine; usual : UsualDuration | null; onStart : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const startable = !routine.isEmpty;
    const summary = quickStartSummary(routine, usual);
    return (
        <AppCard onPress={startable ? onStart : undefined} padding={0} contentStyle={styles.compactCard} testID={`quickStart-${routine.id}`} accessibilityLabel={`Start ${routine.name}`}>
            <View style={styles.row}>
                <View style={styles.flex}>
                    <Text variant="titleMedium" numberOfLines={1}>{routine.name}</Text>
                    <MutedText text={summary} />
                </View>
                <View style={[styles.playCircle, { backgroundColor: startable ? theme.colors.primaryContainer : theme.colors.surfaceContainerHigh }]}>
                    <Icon source={AppIcons.play} size={24} color={startable ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceDisabled} />
                </View>
            </View>
        </AppCard>
    );
}

function MutedText({ text } : { text : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    return <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{text}</Text>;
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    shrink: { flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 12 },
    compactCard: { paddingHorizontal: 16, paddingVertical: 12 },
    greeting: { paddingVertical: 4 },
    weekCard: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14 },
    weekLabel: { paddingBottom: 2 },
    // Three figures fit side by side on most phones; on a narrow one, or with long values, the row wraps rather than clipping.
    weekStats: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 28, rowGap: 12 },
    heroDate: { marginBottom: 6 },
    heroHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    heroButton: { marginTop: 2 },
    // Four figures (a finished workout adds its time) are wider than the card on a narrow phone, so the row is allowed to wrap.
    heroStats: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 28, rowGap: 12, marginTop: 16 },
    heroTiles: { marginTop: 16, gap: 6 },
    heroTile: { paddingHorizontal: 10, paddingVertical: 8, gap: 10 },
    heroTileIndex: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    swapIcon: { marginLeft: 6 },
    statusLine: { marginTop: 8 },
    statusText: { marginLeft: 6 },
    restText: { marginTop: 8 },
    upcomingTitle: { marginTop: 4 },
    playCircle: { borderRadius: 999, padding: 8 }
});
