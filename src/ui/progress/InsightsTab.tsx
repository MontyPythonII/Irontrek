import React, { ReactNode, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as TimeInsights from '../../domain/logic/TimeInsights';
import { MuscleSets, RoutineTime, WeekTime } from '../../domain/logic/TimeInsights';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, LoadingBox } from '../components/Common';
import { ChoiceChip } from '../components/Forms';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { BarChart, LineChart } from './charts/Charts';
import { initialInsightsState, InsightsUiState, InsightsViewModel } from './ProgressViewModels';

const SECONDS_PER_MINUTE : number = 60;

// The most workouts one routine's chart draws. Beyond this the points crowd each other, and the recent ones are what "how long does it take now" is about.
const ROUTINE_POINTS : number = 30;

// Minutes to one decimal, the unit both time charts are drawn in.
export function chartMinutes(seconds : number) : number
{
    return Math.round((seconds / SECONDS_PER_MINUTE) * 10) / 10;
}

// What the training-time card says above its bars: this week's total, and the weekly average over the weeks that had any timed training.
export function trainingSummary(weeks : readonly WeekTime[]) : string | null
{
    const current = weeks[weeks.length - 1];
    const trained = weeks.filter((week) => week.seconds > 0);
    if (current == null || trained.length === 0)
    {
        return null;
    }
    const average = trained.reduce((sum, week) => sum + week.seconds, 0) / trained.length;
    const thisWeek = current.seconds > 0 ? Formatters.longDuration(current.seconds) : 'none yet';
    return `This week ${thisWeek} · weekly average ${Formatters.longDuration(average)}`;
}

export function weekTooltip(week : WeekTime) : string
{
    const label = `Week of ${Formatters.shortDate(week.weekStart)}`;
    return week.seconds > 0 ? `${label} · ${Formatters.longDuration(week.seconds)} · ${Formatters.count(week.workouts, 'workout')}` : `${label} · no timed workouts`;
}

// "Usually about 50 min · last 48 min · 6 workouts". With a single workout the first part already says what it took.
export function routineSummary(routine : RoutineTime) : string
{
    const usual = TimeInsights.usualLabel(routine.usual);
    const workouts = Formatters.count(routine.workouts.length, 'workout');
    return routine.usual.samples < 2 ? `${usual} · ${workouts}` : `${usual} · last ${Formatters.longDuration(routine.lastSeconds)} · ${workouts}`;
}

// "12 sets · 9 last week"
export function muscleFigure(row : MuscleSets) : string
{
    return `${Formatters.count(row.thisWeek, 'set')} · ${row.lastWeek} last week`;
}

function hasContent(state : InsightsUiState) : boolean
{
    return state.routines.length > 0 || state.muscles.length > 0 || state.weeks.some((week) => week.seconds > 0);
}

/*
 * InsightsTab
 * What the workout clock and the set log add up to: training time per week, how long each routine takes and how that has moved, and the working sets each muscle group got this week. Each card explains what it needs when it has nothing to show.
 */
export function InsightsTab() : React.JSX.Element
{
    const container = useAppContainer();
    const viewModel = useViewModel(() => new InsightsViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialInsightsState());

    if (state.loading)
    {
        return <LoadingBox />;
    }
    if (!hasContent(state))
    {
        return (
            <EmptyState
                icon={AppIcons.insights}
                title="Nothing to show yet"
                subtitle="Finish a workout to see how long your training takes. Tag exercises with muscle groups to see the sets each one gets per week."
            />
        );
    }
    return (
        <ScrollView contentContainerStyle={styles.content} testID="insightsTab">
            <TrainingTimeCard weeks={state.weeks} />
            <RoutineLengthCard routines={state.routines} />
            <MuscleSetsCard muscles={state.muscles} />
        </ScrollView>
    );
}

interface InsightCardProps
{
    title : string;
    subtitle : string;
    headline? : string | null;
    testID : string;
    children : ReactNode;
}

// The frame every insight shares: what is measured and in which unit, the figure that sums it up, then the chart.
function InsightCard({ title, subtitle, headline, testID, children } : InsightCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard testID={testID}>
            <Text variant="titleMedium">{title}</Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text>
            {headline != null ? <Text variant="bodyMedium" style={styles.headline} testID={`${testID}-headline`}>{headline}</Text> : null}
            <View style={styles.cardBody}>{children}</View>
        </AppCard>
    );
}

function Hint({ text } : { text : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    return <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{text}</Text>;
}

function TrainingTimeCard({ weeks } : { weeks : readonly WeekTime[] }) : React.JSX.Element
{
    const headline = trainingSummary(weeks);
    return (
        <InsightCard title="Training time" subtitle={`Minutes per week, last ${weeks.length} weeks`} headline={headline} testID="trainingTimeCard">
            {headline != null ? (
                <BarChart
                    values={weeks.map((week) => chartMinutes(week.seconds))}
                    xLabels={weeks.map((week) => Formatters.shortDate(week.weekStart))}
                    height={170}
                    tooltip={(index) =>
                    {
                        const week = weeks[index];
                        return week == null ? '' : weekTooltip(week);
                    }}
                    testID="trainingTimeChart"
                />
            ) : <Hint text="Your weeks appear here once a workout has been timed from start to finish." />}
        </InsightCard>
    );
}

function RoutineLengthCard({ routines } : { routines : readonly RoutineTime[] }) : React.JSX.Element
{
    const theme = useAppTheme();
    const [chosenKey, setChosenKey] = useState<string | null>(null);
    // The choice falls back to the routine trained most recently, also when the chosen one loses its last timed workout.
    const chosen = routines.find((routine) => routine.key === chosenKey) ?? routines[0];
    if (chosen == null)
    {
        return (
            <InsightCard title="Workout length" subtitle="Minutes per finished workout" testID="routineLengthCard">
                <Hint text="Finish a routine with the workout clock running to see how long it takes." />
            </InsightCard>
        );
    }
    const shown = chosen.workouts.slice(-ROUTINE_POINTS);
    return (
        <InsightCard title="Workout length" subtitle="Minutes per finished workout" headline={routineSummary(chosen)} testID="routineLengthCard">
            {routines.length > 1 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={styles.chipBar}>
                    {routines.map((routine) => (
                        <ChoiceChip key={routine.key} label={routine.name} selected={routine.key === chosen.key} onPress={() => setChosenKey(routine.key)} testID={`routineLength-${routine.name}`} />
                    ))}
                </ScrollView>
            ) : <Text variant="labelLarge" style={[styles.onlyRoutine, { color: theme.colors.primary }]}>{chosen.name}</Text>}
            {shown.length > 1 ? (
                <LineChart
                    series={[{ values: shown.map((workout) => chartMinutes(workout.seconds)), color: theme.colors.primary, fill: true }]}
                    xLabels={shown.map((workout) => Formatters.shortDate(workout.date))}
                    minimumPadding={5}
                    height={170}
                    tooltip={(index) =>
                    {
                        const workout = shown[index];
                        return workout == null ? '' : `${Formatters.shortDate(workout.date)} · ${Formatters.longDuration(workout.seconds)}`;
                    }}
                    testID="routineLengthChart"
                />
            ) : <Hint text="The chart starts with the second timed workout." />}
        </InsightCard>
    );
}

function MuscleSetsCard({ muscles } : { muscles : readonly MuscleSets[] }) : React.JSX.Element
{
    const theme = useAppTheme();
    const most = Math.max(1, ...muscles.map((row) => Math.max(row.thisWeek, row.lastWeek)));
    return (
        <InsightCard title="Sets per muscle group" subtitle="Working sets this week, Sunday to Saturday" testID="muscleSetsCard">
            {muscles.length === 0 ? <Hint text="Tag your exercises with muscle groups in the exercise editor to see how many sets each group gets." /> : (
                <View style={styles.muscleRows}>
                    {muscles.map((row) => (
                        <View key={row.group.storageKey} testID={`muscleSets-${row.group.storageKey}`}>
                            <View style={styles.muscleHeader}>
                                <Text variant="bodyMedium" style={styles.flex}>{row.group.displayName}</Text>
                                <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>{muscleFigure(row)}</Text>
                            </View>
                            {/* Every group is drawn on one scale. The thin line is last week, so the two weeks compare without a second colour. */}
                            <View style={[styles.lastWeek, { width: `${(row.lastWeek / most) * 100}%`, backgroundColor: theme.colors.outline }]} />
                            <View style={[styles.thisWeek, { width: `${(row.thisWeek / most) * 100}%`, backgroundColor: theme.colors.primary }]} />
                        </View>
                    ))}
                    <View style={styles.legend}>
                        <View style={[styles.legendBar, { backgroundColor: theme.colors.primary }]} />
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>This week</Text>
                        <View style={[styles.legendLine, { backgroundColor: theme.colors.outline }]} />
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>Last week</Text>
                    </View>
                </View>
            )}
        </InsightCard>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    content: { padding: 16, paddingBottom: 32, gap: 12 },
    headline: { marginTop: 6 },
    cardBody: { marginTop: 12 },
    chipBar: { flexGrow: 0, marginBottom: 12 },
    chips: { gap: 8 },
    onlyRoutine: { marginBottom: 8 },
    muscleRows: { gap: 12 },
    muscleHeader: { flexDirection: 'row', alignItems: 'baseline', marginBottom: 4 },
    lastWeek: { height: 3, borderRadius: 2, marginBottom: 2 },
    thisWeek: { height: 10, borderTopRightRadius: 4, borderBottomRightRadius: 4 },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendBar: { width: 14, height: 8, borderRadius: 2 },
    legendLine: { width: 14, height: 3, borderRadius: 2, marginLeft: 10 }
});
