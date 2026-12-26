import { RouteProp, useRoute } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Button, Divider, Icon, IconButton, Text, TextInput } from 'react-native-paper';
import { MINUTES_DIGITS, SECONDS_DIGITS } from '../../domain/logic/Durations';
import * as Formatters from '../../domain/logic/Formatters';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, ChipRow, EmptyState, LoadingBox, SectionLabel } from '../components/Common';
import { DurationPickerDialog, TextPromptDialog } from '../components/Dialogs';
import { ChoiceChip, NumberField, SegmentedRow, SegmentOption, ToggleRow } from '../components/Forms';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { ExerciseEditorState, ExerciseEditorViewModel, initialEditorState, MAX_WARMUPS, SetDraft } from './ExerciseEditorViewModel';

const METRIC_OPTIONS : SegmentOption<ExerciseMetric>[] = ExerciseMetric.entries.map((metric) => ({ value: metric, label: metric.displayName, key: metric.storageKey }));
const WEIGHT_OPTIONS : SegmentOption<WeightUnit>[] = WeightUnit.entries.map((unit) => ({ value: unit, label: unit.label, key: unit.storageKey }));
const DISTANCE_OPTIONS : SegmentOption<DistanceUnit>[] = DistanceUnit.entries.map((unit) => ({ value: unit, label: unit.label, key: unit.storageKey }));

// Width the set note button occupies in its row; the second row reserves the same so the fields line up.
const NOTE_BUTTON_WIDTH = 48;

// The set whose note is being edited: the one row shared by every set, a working set, or a warm-up.
type NoteTarget = { readonly kind : 'uniform' } | { readonly kind : 'set' | 'warmup'; readonly index : number };

function noteOf(state : ExerciseEditorState, target : NoteTarget) : string
{
    if (target.kind === 'uniform')
    {
        return state.uniform.note;
    }
    return (target.kind === 'warmup' ? state.warmups : state.perSet)[target.index]?.note ?? '';
}

function noteTitle(target : NoteTarget) : string
{
    if (target.kind === 'uniform')
    {
        return 'Set note';
    }
    return target.kind === 'warmup' ? `Note for warm-up ${target.index + 1}` : `Note for set ${target.index + 1}`;
}

/*
 * ExerciseEditorScreen
 * Full-screen form to create or edit an exercise: identity, metric, units, muscle groups, set defaults (uniform or per set), the barbell per-side helper or bodyweight loading, warm-up sets, per-set notes, an optional suggested rep range, and rest duration.
 */
export function ExerciseEditorScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'ExerciseEditor'>>();
    const viewModel = useViewModel(() => new ExerciseEditorViewModel(container.repository, container.settings, route.params?.exerciseId ?? 0));
    const state = useObservable(viewModel.state, initialEditorState());
    const theme = useAppTheme();
    const [showRestDialog, setShowRestDialog] = useState<boolean>(false);
    const [noteTarget, setNoteTarget] = useState<NoteTarget | null>(null);

    const saveNote = (target : NoteTarget, note : string) : void =>
    {
        const withNote = (draft : SetDraft) : SetDraft => ({ ...draft, note });
        if (target.kind === 'uniform')
        {
            viewModel.updateUniform(withNote);
        }
        else if (target.kind === 'warmup')
        {
            viewModel.updateWarmup(target.index, withNote);
        }
        else
        {
            viewModel.updateSet(target.index, withNote);
        }
    };

    useEffect(() =>
    {
        if (state.saved)
        {
            navigation.goBack();
        }
    }, [state.saved, navigation]);

    const saveAction = (
        <Button onPress={() => viewModel.save()} disabled={state.loading || state.saving || state.saved || state.missing || state.loadFailed} testID="saveAction">Save</Button>
    );
    const shownSets = state.perSet.slice(0, state.shownSets);

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.loadFailed)
        {
            return <EmptyState icon={AppIcons.timer} title="Could not open this exercise" subtitle="Go back and try again." />;
        }
        if (state.missing)
        {
            return <EmptyState icon={AppIcons.timer} title="Exercise not found" subtitle="It may have been deleted." />;
        }
        return (
            <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
                <TextInput mode="outlined" label="Exercise name" value={state.name} onChangeText={(text) => viewModel.setName(text)} error={state.nameError} testID="exerciseName" />
                <TextInput mode="outlined" label="Description (optional)" value={state.description} onChangeText={(text) => viewModel.setDescription(text)} multiline numberOfLines={2} style={styles.multiline} testID="exerciseDescription" />

                <SectionLabel text="Measured in" />
                <SegmentedRow options={METRIC_OPTIONS} selected={state.metric} onSelect={(metric) => viewModel.setMetric(metric)} testIDPrefix="metric" />
                <View style={styles.unitRow}>
                    <View style={styles.flex}>
                        <Text variant="labelMedium" style={[styles.unitLabel, { color: theme.colors.onSurfaceVariant }]}>Weight unit</Text>
                        <SegmentedRow options={WEIGHT_OPTIONS} selected={state.weightUnit} onSelect={(unit) => viewModel.setWeightUnit(unit)} testIDPrefix="weightUnit" />
                    </View>
                    {state.metric === ExerciseMetric.DISTANCE ? (
                        <View style={styles.flex}>
                            <Text variant="labelMedium" style={[styles.unitLabel, { color: theme.colors.onSurfaceVariant }]}>Distance unit</Text>
                            <SegmentedRow options={DISTANCE_OPTIONS} selected={state.distanceUnit} onSelect={(unit) => viewModel.setDistanceUnit(unit)} testIDPrefix="distanceUnit" />
                        </View>
                    ) : null}
                </View>

                <SectionLabel text="Muscle groups" />
                <ChipRow style={styles.muscles}>
                    {MuscleGroup.entries.map((group) => (
                        <ChoiceChip
                            key={group.storageKey}
                            label={group.displayName}
                            selected={state.muscleGroups.includes(group)}
                            onPress={() => viewModel.toggleMuscleGroup(group)}
                            testID={`muscle-${group.storageKey}`}
                        />
                    ))}
                </ChipRow>

                <SectionLabel text="Sets" />
                <AppCard>
                    <NumberField value={state.setCount} label="Number of sets" allowDecimal={false} onValueChange={(text) => viewModel.setSetCount(text)} testID="setCount" style={styles.noFlex} />
                    <View style={styles.spacer4} />
                    <ToggleRow title="Same values for all sets" checked={state.uniformSets} onCheckedChange={(value) => viewModel.setUniform(value)} testID="uniformToggle" />
                    <ToggleRow
                        title="Barbell exercise"
                        checked={state.barExercise}
                        onCheckedChange={(value) => viewModel.setBarExercise(value)}
                        subtitle={`Shows a per-side plate helper (${Formatters.number(state.weightUnit.barWeight)} ${state.weightUnit.label} bar)`}
                        testID="barToggle"
                    />
                    <ToggleRow
                        title="Bodyweight exercise"
                        checked={state.bodyweight}
                        onCheckedChange={(value) => viewModel.setBodyweight(value)}
                        subtitle="The weight is what you add to your body, such as a belt or vest. Leave it empty for bodyweight only."
                        testID="bodyweightToggle"
                    />
                    <Divider style={styles.divider} />
                    {state.uniformSets ? (
                        <SetInputRow
                            label={null}
                            draft={state.uniform}
                            metric={state.metric}
                            weightUnit={state.weightUnit}
                            distanceUnit={state.distanceUnit}
                            barExercise={state.barExercise}
                            bodyweight={state.bodyweight}
                            onChange={(transform) => viewModel.updateUniform(transform)}
                            onEditNote={() => setNoteTarget({ kind: 'uniform' })}
                            testPrefix="uniform"
                        />
                    ) : shownSets.map((draft, index) => (
                        <View key={index} style={index < shownSets.length - 1 ? styles.setSpacing : null}>
                            <SetInputRow
                                label={`Set ${index + 1}`}
                                draft={draft}
                                metric={state.metric}
                                weightUnit={state.weightUnit}
                                distanceUnit={state.distanceUnit}
                                barExercise={state.barExercise}
                                bodyweight={state.bodyweight}
                                onChange={(transform) => viewModel.updateSet(index, transform)}
                                onEditNote={() => setNoteTarget({ kind: 'set', index })}
                                testPrefix={`set${index + 1}`}
                            />
                        </View>
                    ))}
                </AppCard>

                <SectionLabel text="Warm-up sets" />
                <AppCard testID="warmupCard">
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        Optional. Done before the sets above and logged with them, but left out of your records, volume and one-rep-max estimates.
                    </Text>
                    {state.warmups.map((draft, index) => (
                        <View key={index} style={styles.warmupRow}>
                            <SetInputRow
                                label={`Warm-up ${index + 1}`}
                                draft={draft}
                                metric={state.metric}
                                weightUnit={state.weightUnit}
                                distanceUnit={state.distanceUnit}
                                barExercise={state.barExercise}
                                bodyweight={state.bodyweight}
                                onChange={(transform) => viewModel.updateWarmup(index, transform)}
                                onEditNote={() => setNoteTarget({ kind: 'warmup', index })}
                                onRemove={() => viewModel.removeWarmup(index)}
                                testPrefix={`warmup${index + 1}`}
                            />
                        </View>
                    ))}
                    <View style={styles.warmupActions}>
                        <Button mode="text" icon={AppIcons.add} compact onPress={() => viewModel.addWarmup()} disabled={state.warmups.length >= MAX_WARMUPS} testID="addWarmup">Add warm-up</Button>
                        {state.metric === ExerciseMetric.REPS && !state.bodyweight ? (
                            <Button mode="text" icon={AppIcons.bolt} compact onPress={() => viewModel.suggestWarmups()} testID="suggestWarmups">Suggest from working set</Button>
                        ) : null}
                    </View>
                </AppCard>

                {state.metric === ExerciseMetric.REPS ? (
                    <RepRangeCard
                        min={state.repRangeMin}
                        max={state.repRangeMax}
                        error={state.repRangeError}
                        onMinChange={(text) => viewModel.setRepRangeMin(text)}
                        onMaxChange={(text) => viewModel.setRepRangeMax(text)}
                    />
                ) : null}

                <SectionLabel text="Rest" />
                <AppCard onPress={() => setShowRestDialog(true)} testID="restCard">
                    <View style={styles.row}>
                        <Icon source={AppIcons.timer} size={24} color={theme.colors.primary} />
                        <View style={[styles.flex, styles.restText]}>
                            <Text variant="bodyLarge">Rest between sets</Text>
                            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                                {state.restSeconds > 0 ? Formatters.restLabel(state.restSeconds) : 'Off — set it here or during a workout'}
                            </Text>
                        </View>
                        <Icon source={AppIcons.chevronRight} size={24} color={theme.colors.onSurfaceVariant} />
                    </View>
                </AppCard>

                <Button mode="contained" onPress={() => viewModel.save()} disabled={state.saving || state.saved} testID="saveButton">
                    {state.isEdit ? 'Save changes' : 'Create exercise'}
                </Button>
            </ScrollView>
        );
    };

    return (
        <ScreenScaffold title={state.isEdit ? 'Edit exercise' : 'New exercise'} onBack={() => navigation.goBack()} actions={saveAction} errorMessage={state.errorMessage} insetBottom testID="exerciseEditor">
            {body()}
            {showRestDialog ? (
                <DurationPickerDialog
                    title="Rest between sets"
                    description="The rest timer starts automatically after each set when a duration is set."
                    initialSeconds={state.restSeconds}
                    allowClear
                    onConfirm={(seconds) =>
                    {
                        viewModel.setRest(seconds);
                        setShowRestDialog(false);
                    }}
                    onDismiss={() => setShowRestDialog(false)}
                />
            ) : null}
            {noteTarget != null ? (
                <TextPromptDialog
                    title={noteTitle(noteTarget)}
                    label="e.g. slow tempo, drop set, pause at the bottom"
                    initialValue={noteOf(state, noteTarget)}
                    allowClear
                    onConfirm={(note) =>
                    {
                        saveNote(noteTarget, note);
                        setNoteTarget(null);
                    }}
                    onDismiss={() => setNoteTarget(null)}
                />
            ) : null}
        </ScreenScaffold>
    );
}

interface RepRangeCardProps
{
    min : string;
    max : string;
    error : boolean;
    onMinChange : (text : string) => void;
    onMaxChange : (text : string) => void;
}

// Optional min/max pair. The hint spells out that it is guidance only, so nobody expects the workout to stop them logging a rep count outside it.
function RepRangeCard({ min, max, error, onMinChange, onMaxChange } : RepRangeCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <>
            <SectionLabel text="Suggested rep range" />
            <AppCard testID="repRangeCard">
                <View style={styles.fieldRow}>
                    <NumberField value={min} label="Min reps" allowDecimal={false} error={error} onValueChange={onMinChange} testID="repRangeMin" />
                    <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>–</Text>
                    <NumberField value={max} label="Max reps" allowDecimal={false} error={error} onValueChange={onMaxChange} testID="repRangeMax" />
                </View>
                <Text variant="bodySmall" style={[styles.rangeHint, { color: theme.colors.onSurfaceVariant }]}>
                    Optional. Shown above the reps during a workout as a guide; any count can still be logged.
                </Text>
            </AppCard>
        </>
    );
}

interface SetInputRowProps
{
    label : string | null;
    draft : SetDraft;
    metric : ExerciseMetric;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    barExercise : boolean;
    bodyweight : boolean;
    onChange : (transform : (draft : SetDraft) => SetDraft) => void;
    onEditNote : () => void;
    onRemove? : () => void;
    testPrefix : string;
}

// One set's inputs. Time uses a minutes/seconds pair; reps and distance use a single value field; weight always shows and barbell lifts add per side. A bodyweight exercise labels the weight as what is added, since the lifter's own weight is never entered.
function SetInputRow({ label, draft, metric, weightUnit, distanceUnit, barExercise, bodyweight, onChange, onEditNote, onRemove, testPrefix } : SetInputRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const hasNote = draft.note.trim().length > 0;
    // Never more than two fields per row so the numbers stay readable. Time needs its minutes/seconds pair up top, which pushes weight down a row; per side always sits beside or under weight.
    const weightOnFirstRow = metric !== ExerciseMetric.TIME;
    const weightField = (
        <NumberField
            value={draft.weight}
            label={bodyweight ? 'Added' : 'Weight'}
            allowDecimal
            suffix={weightUnit.label}
            onValueChange={(text) => onChange((current) => ({ ...current, weight: text }))}
            testID={`${testPrefix}-weight`}
        />
    );
    return (
        <View>
            {label != null ? (
                <View style={styles.setHeader}>
                    <Text variant="labelLarge" style={[styles.flex, { color: theme.colors.primary }]}>{label}</Text>
                    {onRemove != null ? (
                        <IconButton icon={AppIcons.close} size={18} iconColor={theme.colors.onSurfaceVariant} onPress={onRemove} accessibilityLabel={`Remove ${label.toLowerCase()}`} style={styles.removeButton} testID={`${testPrefix}-remove`} />
                    ) : null}
                </View>
            ) : null}
            <View style={styles.fieldRow}>
                {metric === ExerciseMetric.TIME ? (
                    <>
                        <NumberField value={draft.minutes} label="Min" allowDecimal={false} onValueChange={(text) => onChange((current) => ({ ...current, minutes: text.slice(0, MINUTES_DIGITS) }))} testID={`${testPrefix}-minutes`} />
                        <NumberField value={draft.seconds} label="Sec" allowDecimal={false} onValueChange={(text) => onChange((current) => ({ ...current, seconds: text.slice(0, SECONDS_DIGITS) }))} testID={`${testPrefix}-seconds`} />
                    </>
                ) : (
                    <>
                        <NumberField
                            value={draft.value}
                            label={metric === ExerciseMetric.REPS ? 'Reps' : 'Distance'}
                            allowDecimal={metric === ExerciseMetric.DISTANCE}
                            suffix={Formatters.metricUnitLabel(metric, distanceUnit)}
                            onValueChange={(text) => onChange((current) => ({ ...current, value: text }))}
                            testID={`${testPrefix}-value`}
                        />
                        {weightField}
                    </>
                )}
                <IconButton
                    icon={hasNote ? AppIcons.note : AppIcons.noteOutline}
                    iconColor={hasNote ? theme.colors.primary : theme.colors.onSurfaceVariant}
                    onPress={onEditNote}
                    accessibilityLabel="Set note"
                    style={styles.noteButton}
                    testID={`${testPrefix}-note`}
                />
            </View>
            {!weightOnFirstRow || barExercise ? (
                <View style={[styles.fieldRow, styles.secondRow]}>
                    {weightOnFirstRow ? <View style={styles.flex} /> : weightField}
                    {barExercise
                        ? <NumberField value={draft.perSide} label="Per side" allowDecimal onValueChange={(text) => onChange((current) => ({ ...current, perSide: text }))} testID={`${testPrefix}-perSide`} />
                        : <View style={styles.flex} />}
                    <View style={{ width: NOTE_BUTTON_WIDTH }} />
                </View>
            ) : null}
            {hasNote ? <Text variant="bodySmall" style={[styles.note, { color: theme.colors.onSurfaceVariant }]}>{draft.note}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    noFlex: { flex: 0 },
    row: { flexDirection: 'row', alignItems: 'center' },
    form: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    multiline: { minHeight: 72 },
    unitRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    unitLabel: { marginBottom: 4 },
    spacer4: { height: 4 },
    divider: { marginVertical: 8 },
    muscles: { gap: 8 },
    setSpacing: { marginBottom: 8 },
    setHeader: { flexDirection: 'row', alignItems: 'center', minHeight: 28, marginBottom: 4 },
    removeButton: { margin: 0, width: 28, height: 28 },
    warmupRow: { marginTop: 12 },
    warmupActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, marginTop: 8 },
    fieldRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    secondRow: { marginTop: 8 },
    noteButton: { width: NOTE_BUTTON_WIDTH, margin: 0 },
    note: { paddingTop: 4, paddingLeft: 4 },
    rangeHint: { paddingTop: 8, paddingHorizontal: 4 },
    restText: { marginHorizontal: 12 }
});
