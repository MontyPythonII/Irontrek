import { RouteProp, useRoute } from '@react-navigation/native';
import React, { ReactNode, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as ProgressStats from '../../domain/logic/ProgressStats';
import { Exercise } from '../../domain/model/Exercise';
import { ProgressEntry } from '../../domain/model/Tracking';
import { ExerciseMetric } from '../../domain/model/Units';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, LoadingBox, StatColumn } from '../components/Common';
import { SegmentedRow } from '../components/Forms';
import { HeroSurface, useOnHero } from '../components/HeroSurface';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { BarChart, LineChart } from './charts/Charts';
import { ExerciseProgressViewModel, initialExerciseProgressState, RestPoint } from './ProgressViewModels';

export function totalTitle(metric : ExerciseMetric) : string
{
    switch (metric)
    {
        case ExerciseMetric.TIME:
            return 'Total time';
        case ExerciseMetric.DISTANCE:
            return 'Total distance';
        default:
            return 'Total reps';
    }
}

/*
 * SummaryFigures
 * The hero card's headline and record line: estimated one-rep max for weighted rep work, otherwise the best set of the latest session.
 */
export interface SummaryFigures
{
    headlineLabel : string;
    headlineValue : string;
    recordLabel : string;
    showEpley : boolean;
}

export function summaryFigures(exercise : Exercise, entries : readonly ProgressEntry[], hasWeight : boolean) : SummaryFigures
{
    const latest = entries[entries.length - 1];
    if (latest == null)
    {
        return { headlineLabel: '', headlineValue: '', recordLabel: '', showEpley: false };
    }
    // A one-rep max needs the whole load. A bodyweight exercise only records what was added to the body, so an estimate from that would be far too low.
    if (exercise.metric === ExerciseMetric.REPS && hasWeight && !exercise.bodyweight)
    {
        const record = Math.max(...entries.map((entry) => ProgressStats.bestOneRepMax(entry)));
        return {
            headlineLabel: 'Estimated 1RM',
            headlineValue: Formatters.weight(ProgressStats.bestOneRepMax(latest), exercise.weightUnit),
            recordLabel: `PR ${Formatters.weight(record, exercise.weightUnit)}`,
            showEpley: true
        };
    }
    const record = Math.max(...entries.map((entry) => ProgressStats.maxValue(entry)));
    return {
        headlineLabel: `Best ${exercise.metric.displayName.toLowerCase()} (latest)`,
        headlineValue: Formatters.metricValue(exercise.metric, ProgressStats.maxValue(latest), exercise.distanceUnit),
        recordLabel: `PR ${Formatters.metricValue(exercise.metric, record, exercise.distanceUnit)}`,
        showEpley: false
    };
}

// What the weight is called for an exercise: the weight lifted, or what was added to the body.
export function weightTitle(exercise : Exercise) : string
{
    return exercise.bodyweight ? 'Added weight' : 'Weight';
}

/*
 * ExerciseProgressScreen
 * Charts for one exercise: a summary card with the current and record values, then weight or primary-metric trend, total work per session, sets per session, volume for weighted rep work, and the average rest between sets for the sessions that were timed.
 */
export function ExerciseProgressScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'ExerciseProgress'>>();
    const viewModel = useViewModel(() => new ExerciseProgressViewModel(container.repository, route.params.exerciseId));
    const state = useObservable(viewModel.uiState, initialExerciseProgressState());

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.exercise == null)
        {
            return <EmptyState icon={AppIcons.showChart} title="Exercise not found" subtitle="It may have been deleted." />;
        }
        const leftOut = state.otherMetricCount > 0 ? otherMetricNote(state.exercise, state.otherMetricCount) : null;
        if (state.entries.length === 0)
        {
            return (
                <EmptyState
                    icon={AppIcons.showChart}
                    title="No progress data yet"
                    subtitle={leftOut ?? 'Complete workouts with this exercise to start tracking your progress.'}
                />
            );
        }
        return <ProgressCharts exercise={state.exercise} entries={state.entries} rests={state.rests} leftOutNote={leftOut} />;
    };

    return (
        <ScreenScaffold title={state.exercise?.name ?? 'Progress'} onBack={() => navigation.goBack()} testID="exerciseProgressScreen">
            {body()}
        </ScreenScaffold>
    );
}

// Explains why older sessions are missing from the charts after the exercise's metric was changed.
export function otherMetricNote(exercise : Exercise, count : number) : string
{
    const metric = exercise.metric.displayName.toLowerCase();
    return `${Formatters.count(count, 'earlier session')} logged before this exercise was measured in ${metric} ${count === 1 ? 'is' : 'are'} not charted.`;
}

interface ProgressChartsProps
{
    exercise : Exercise;
    entries : ProgressEntry[];
    rests : RestPoint[];
    leftOutNote : string | null;
}

function ProgressCharts({ exercise, entries, rests, leftOutNote } : ProgressChartsProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [showWeight, setShowWeight] = useState<boolean>(true);
    const hasWeight = ProgressStats.hasWeightData(entries);
    const labels = entries.map((entry) => Formatters.shortDate(entry.date));
    const weightMode = hasWeight && showWeight;
    const unit = exercise.weightUnit;

    const modeToggle = hasWeight ? (
        <SegmentedRow
            options={[{ value: true, label: weightTitle(exercise), key: 'weight' }, { value: false, label: exercise.metric.displayName, key: 'metric' }]}
            selected={showWeight}
            onSelect={setShowWeight}
            testIDPrefix="chartMode"
        />
    ) : null;

    return (
        <ScrollView contentContainerStyle={styles.content} testID="progressCharts">
            <SummaryCard exercise={exercise} entries={entries} hasWeight={hasWeight} />

            <ChartCard
                title={weightMode ? weightTitle(exercise) : exercise.metric.displayName}
                subtitle={weightMode ? `Max and average per session (${unit.label})` : 'Best set per session'}
                trailing={modeToggle}
            >
                {weightMode ? (
                    <LineChart
                        series={[
                            { values: entries.map((entry) => ProgressStats.maxWeight(entry)), color: theme.colors.primary, fill: true },
                            { values: entries.map((entry) => ProgressStats.averageWeight(entry)), color: theme.colors.onSurfaceVariant, dashed: true, showDots: false }
                        ]}
                        xLabels={labels}
                        minimumPadding={5}
                        height={220}
                        tooltip={(index) =>
                        {
                            const entry = entries[index];
                            return entry == null ? '' : `Max ${Formatters.weight(ProgressStats.maxWeight(entry), unit)} · avg ${Formatters.weight(ProgressStats.averageWeight(entry), unit)}`;
                        }}
                        testID="primaryChart"
                    />
                ) : (
                    <LineChart
                        series={[{ values: entries.map((entry) => ProgressStats.maxValue(entry)), color: theme.colors.primary, fill: true }]}
                        xLabels={labels}
                        height={220}
                        tooltip={(index) =>
                        {
                            const entry = entries[index];
                            return entry == null ? '' : `Best ${Formatters.metricValue(exercise.metric, ProgressStats.maxValue(entry), exercise.distanceUnit)}`;
                        }}
                        testID="primaryChart"
                    />
                )}
            </ChartCard>

            <ChartCard title={totalTitle(exercise.metric)} subtitle="Sum across performed sets">
                <LineChart
                    series={[{ values: entries.map((entry) => ProgressStats.totalValue(entry)), color: theme.colors.tertiary, fill: true }]}
                    xLabels={labels}
                    minimumPadding={2}
                    height={170}
                    tooltip={(index) =>
                    {
                        const entry = entries[index];
                        return entry == null ? '' : Formatters.metricValue(exercise.metric, ProgressStats.totalValue(entry), exercise.distanceUnit);
                    }}
                    testID="totalChart"
                />
            </ChartCard>

            <ChartCard title="Sets" subtitle="Performed sets per session">
                <BarChart
                    values={entries.map((entry) => ProgressStats.performedSetCount(entry))}
                    xLabels={labels}
                    height={150}
                    tooltip={(index) =>
                    {
                        const entry = entries[index];
                        return entry == null ? '' : `${ProgressStats.performedSetCount(entry)} sets`;
                    }}
                    testID="setsChart"
                />
            </ChartCard>

            {hasWeight && exercise.metric === ExerciseMetric.REPS ? (
                <ChartCard title="Volume" subtitle={`Reps × ${weightTitle(exercise).toLowerCase()} per session (${unit.label})`}>
                    <LineChart
                        series={[{ values: entries.map((entry) => ProgressStats.totalVolume(entry)), color: theme.colors.secondary, fill: true }]}
                        xLabels={labels}
                        minimumPadding={100}
                        height={170}
                        tooltip={(index) =>
                        {
                            const entry = entries[index];
                            return entry == null ? '' : `${Formatters.compactNumber(ProgressStats.totalVolume(entry))} ${unit.label}`;
                        }}
                        testID="volumeChart"
                    />
                </ChartCard>
            ) : null}

            {rests.length > 0 ? (
                <ChartCard title="Rest" subtitle="Average rest between sets per timed session">
                    <LineChart
                        series={[{ values: rests.map((rest) => rest.seconds), color: theme.colors.primary, fill: true }]}
                        xLabels={rests.map((rest) => Formatters.shortDate(rest.date))}
                        minimumPadding={15}
                        yLabel={(value) => Formatters.clock(value)}
                        height={170}
                        tooltip={(index) =>
                        {
                            const rest = rests[index];
                            return rest == null ? '' : `${Formatters.shortDate(rest.date)} · avg rest ${Formatters.elapsed(rest.seconds)}`;
                        }}
                        testID="restChart"
                    />
                </ChartCard>
            ) : null}
            {leftOutNote != null
                ? <Text variant="bodySmall" style={[styles.note, { color: theme.colors.onSurfaceVariant }]} testID="otherMetricNote">{leftOutNote}</Text>
                : null}
        </ScrollView>
    );
}

function SummaryCard({ exercise, entries, hasWeight } : { exercise : Exercise; entries : ProgressEntry[]; hasWeight : boolean }) : React.JSX.Element | null
{
    const onHero = useOnHero();
    const latest = entries[entries.length - 1];
    if (latest == null)
    {
        return null;
    }
    const figures = summaryFigures(exercise, entries, hasWeight);
    const caption = withAlpha(onHero, 0.7);
    return (
        <HeroSurface testID="progressSummary">
            <Text variant="labelSmall" style={{ color: withAlpha(onHero, 0.75) }}>{figures.headlineLabel.toUpperCase()}</Text>
            <View style={styles.headlineRow}>
                <Text variant="headlineMedium" style={{ color: onHero }} testID="summaryHeadline">{figures.headlineValue}</Text>
                <Text variant="titleSmall" style={[styles.record, { color: withAlpha(onHero, 0.8) }]} testID="summaryRecord">{figures.recordLabel}</Text>
            </View>
            {figures.showEpley
                ? <Text variant="labelSmall" style={{ color: withAlpha(onHero, 0.6) }}>Epley: weight × (1 + reps ÷ 30)</Text>
                : null}
            <View style={styles.statRow}>
                {hasWeight ? (
                    <>
                        <StatColumn value={Formatters.load(ProgressStats.maxWeight(latest), exercise.weightUnit, exercise.bodyweight)} caption="Latest max" valueColor={onHero} captionColor={caption} />
                        <StatColumn value={Formatters.load(Math.max(...entries.map((entry) => ProgressStats.maxWeight(entry))), exercise.weightUnit, exercise.bodyweight)} caption="PR weight" valueColor={onHero} captionColor={caption} />
                    </>
                ) : (
                    <StatColumn value={Formatters.metricValue(exercise.metric, ProgressStats.totalValue(latest), exercise.distanceUnit)} caption="Latest total" valueColor={onHero} captionColor={caption} />
                )}
                <StatColumn value={String(entries.length)} caption="Sessions" valueColor={onHero} captionColor={caption} />
            </View>
        </HeroSurface>
    );
}

function ChartCard({ title, subtitle, trailing, children } : { title : string; subtitle : string; trailing? : ReactNode; children : ReactNode }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard>
            <View style={styles.chartHeader}>
                <View style={styles.flex}>
                    <Text variant="titleMedium">{title}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text>
                </View>
            </View>
            {trailing != null ? <View style={styles.trailing}>{trailing}</View> : null}
            <View style={styles.chartBody}>{children}</View>
        </AppCard>
    );
}

const styles = StyleSheet.create({
    content: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    headlineRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, marginTop: 4 },
    record: { paddingBottom: 4 },
    statRow: { flexDirection: 'row', gap: 24, marginTop: 16 },
    chartHeader: { flexDirection: 'row', alignItems: 'flex-start' },
    flex: { flex: 1 },
    trailing: { marginTop: 12 },
    chartBody: { marginTop: 12 },
    note: { textAlign: 'center', paddingHorizontal: 8 }
});
