import { RouteProp, useRoute } from '@react-navigation/native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Animated, PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Chip, Icon, IconButton, Menu, ProgressBar, Text, TouchableRipple } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as Supersets from '../../domain/logic/Supersets';
import * as WorkoutTiming from '../../domain/logic/WorkoutTiming';
import { setLabel } from '../../domain/model/Exercise';
import { ExerciseMetric } from '../../domain/model/Units';
import { NativeTimerHost, WorkoutCues, WorkoutNotifier } from '../../native/PlatformWorkout';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { AppCard, ChipRow, EmptyState, IndexBadge, LoadingBox } from '../components/Common';
import { AppDialog, ConfirmDialog, DurationPickerDialog } from '../components/Dialogs';
import { NumberField } from '../components/Forms';
import { HeroSurface, useOnHero } from '../components/HeroSurface';
import { AppBarTitle, ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { ActiveWorkoutController } from './ActiveWorkoutController';
import { CueKind, ExerciseState, RestState, SetState, SlotState, TimeCheck, WorkoutUiState } from './WorkoutModels';

const KEEP_AWAKE_TAG = 'irontrek-workout';
const PREP_REFRESH_MILLIS = 200;
// Twice a second, so the elapsed clock never visibly skips one when a refresh lands late.
const ELAPSED_REFRESH_MILLIS = 500;

const NO_TIMES : readonly number[] = [];

// What a completed set shows in its row: the value, plus the weight when one was lifted. A bodyweight exercise always says what it was done against, so a set with nothing added reads "8 × Bodyweight".
export function performedLabel(entry : ExerciseState, set : SetState) : string
{
    const value = Formatters.metricValue(entry.exercise.metric, entry.resolveValue(set), entry.distanceUnit);
    const weight = entry.resolveWeight(set);
    return weight > 0 || entry.exercise.bodyweight ? `${value} × ${Formatters.load(weight, entry.weightUnit, entry.exercise.bodyweight)}` : value;
}

// The note shown above a set's reps field. It is guidance only: nothing checks the logged reps against it.
export function repRangeHint(entry : ExerciseState) : string | null
{
    const range = entry.exercise.suggestedRepRange;
    return range == null ? null : `Suggested ${Formatters.repRange(range)}`;
}

// Barbell lifts can be typed as the total or as plates per side; whichever is typed, the helper shows the other so the bar maths is always visible. A bodyweight exercise says that its field is only for what is added on top.
export function weightHelper(entry : ExerciseState, set : SetState) : string | null
{
    if (entry.exercise.bodyweight)
    {
        return 'Added to bodyweight';
    }
    if (!entry.exercise.barExercise)
    {
        return null;
    }
    const unit = entry.weightUnit;
    if (entry.entersPerSide)
    {
        return `Total ${Formatters.weight(entry.resolveWeight(set), unit)}`;
    }
    const typed = set.weightText.trim().length > 0 ? Number(set.weightText) : Number.NaN;
    const weight = Number.isFinite(typed) ? typed : entry.hintWeight(set);
    return weight >= unit.barWeight ? `Per side ${Formatters.number(unit.perSide(weight))}` : 'Below bar weight';
}

/*
 * TimedDisplay
 * What the timed-set clock shows: the prep count, the live countdown, a paused remainder, or the target waiting to start.
 */
export interface TimedDisplay
{
    value : string;
    caption : string;
    preparing : boolean;
    buttonLabel : string;
}

export function timedDisplay(set : SetState, target : number, now : number) : TimedDisplay
{
    const prepRemaining = set.prepEndMillis != null ? Math.max(Math.ceil((set.prepEndMillis - now) / 1000), 1) : null;
    const paused = set.remainingSeconds >= 1 && set.remainingSeconds < target;
    const value = prepRemaining != null
        ? String(prepRemaining)
        : Formatters.clock(set.running || paused ? set.remainingSeconds : target);
    let caption = 'Tap to change';
    if (prepRemaining != null)
    {
        caption = 'Get ready';
    }
    else if (set.running)
    {
        caption = 'Running';
    }
    else if (paused)
    {
        caption = `Paused · target ${Formatters.duration(target)}`;
    }
    const buttonLabel = set.running ? 'Pause' : (paused ? 'Resume' : 'Start');
    return { value, caption, preparing: prepRemaining != null, buttonLabel };
}

// What a finished exercise's card says about the clock: how long the exercise was in progress and the average time between its sets. Null when nothing was timed, as in a session saved before workouts were. neighbourTimes are the set times of the exercises it was supersetted with, which is where its rests are counted from.
export function exerciseTimingLabel(entry : ExerciseState, neighbourTimes : readonly number[] = NO_TIMES) : string | null
{
    const duration = entry.startedAt == null ? null : Math.floor(entry.clock.elapsedMillis / 1000);
    return Formatters.captionLine(Formatters.timingParts(duration, WorkoutTiming.averageRest(entry.exercise.metric, entry.performed ?? [], neighbourTimes)));
}

// What the question about a timed set says under its title, so it is clear which set is being asked about.
export function timeCheckDescription(state : WorkoutUiState, check : TimeCheck) : string
{
    const entry = activeEntry(state, check.slotIndex);
    const which = entry == null ? `Set ${check.setIndex + 1}` : `${entry.exercise.name}, ${setLabel(entry.sets, check.setIndex).toLowerCase()}`;
    return `${which}. Enter the time you actually did and that is what gets logged.`;
}

// "Superset · 1 of 2" for a slot trained together with its neighbours, null for one that stands alone.
export function blockCaptionFor(state : WorkoutUiState, slotIndex : number) : string | null
{
    const block = state.blockOf(slotIndex);
    return block.length > 1 ? `${Supersets.blockLabel(block.length)} · ${block.indexOf(slotIndex) + 1} of ${block.length}` : null;
}

// When the sets of the other exercises in a slot's superset were marked done, so its own rests can be counted from them. Empty for a slot that stands alone, always as the same array so an unchanged card is not redrawn.
export function blockSetTimes(state : WorkoutUiState, slotIndex : number) : readonly number[]
{
    const others = state.blockOf(slotIndex).filter((member) => member !== slotIndex);
    if (others.length === 0)
    {
        return NO_TIMES;
    }
    return others
        .map((member) => activeEntry(state, member))
        .flatMap((entry) => entry == null ? [] : (entry.performed ?? entry.sets.filter((set) => set.completed)).map((set) => set.completedAt))
        .filter((time) : time is number => time != null);
}

// What "When did you finish?" says: when the last set was logged and how long ago that was.
export function finishCheckMessage(lastSetAt : number, now : number) : string
{
    return `Your last set was logged at ${Formatters.timeOfDay(lastSetAt)}, ${Formatters.longDuration(Math.max(now - lastSetAt, 0) / 1000)} ago. Did the workout end then, or is it ending now?`;
}

// Ticks a clock while active so the "get ready" count redraws even though the session state does not change during the prep buffer.
function useNow(active : boolean) : number
{
    const [now, setNow] = useState<number>(() => Date.now());
    useEffect(() =>
    {
        if (!active)
        {
            return undefined;
        }
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), PREP_REFRESH_MILLIS);
        return () => clearInterval(timer);
    }, [active]);
    return now;
}

// Background timer alerts need the notification permission on Android 13+; asked once when a workout opens.
function useNotificationPermissionPrompt() : void
{
    useEffect(() =>
    {
        if (Platform.OS !== 'android' || Number(Platform.Version) < 33)
        {
            return;
        }
        const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
        void PermissionsAndroid.check(permission).then((granted) => granted ? undefined : PermissionsAndroid.request(permission)).catch(() => undefined);
    }, []);
}

function useKeepScreenOn(enabled : boolean) : void
{
    useEffect(() =>
    {
        if (!enabled)
        {
            return undefined;
        }
        void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
        return () =>
        {
            void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
        };
    }, [enabled]);
}

/*
 * ActiveWorkoutScreen
 * The live workout. The top bar shows how long it has been going. Each slot is a card that moves from pending to active to done. A slot with alternatives shows the exercise chosen for it and a menu to switch to another until a set is logged. Active cards list every set with inputs pre-filled from the exercise defaults, a per-set done and skip action, timed-set countdowns, and a rest timer chip. A timed set asks how long it really went before it is logged.
 */
export function ActiveWorkoutScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'Workout'>>();
    const controller = useViewModel(() => new ActiveWorkoutController(
        { repository: container.repository, settings: container.settings, cues: new WorkoutCues(), notifier: new WorkoutNotifier(), timerHost: new NativeTimerHost() },
        route.params.routineId,
        route.params.scheduleId ?? null
    ));
    const state = useObservable(controller.state, controller.current);
    const [confirmFinish, setConfirmFinish] = useState<boolean>(false);
    const [restDialogSlot, setRestDialogSlot] = useState<number | null>(null);
    const [durationDialog, setDurationDialog] = useState<[number, number] | null>(null);

    useNotificationPermissionPrompt();
    useKeepScreenOn(state.keepScreenOn);

    useEffect(() =>
    {
        if (state.finished)
        {
            navigation.goBack();
        }
    }, [state.finished, navigation]);

    const onEditRest = useCallback((slotIndex : number) => setRestDialogSlot(slotIndex), []);
    const onEditDuration = useCallback((slotIndex : number, setIndex : number) => setDurationDialog([slotIndex, setIndex]), []);

    const finish = () : void =>
    {
        if (state.allResolved)
        {
            controller.requestFinish();
        }
        else
        {
            setConfirmFinish(true);
        }
    };

    const titleContent = (
        <AppBarTitle
            title={state.routine?.name ?? 'Workout'}
            subtitle={state.slots.length > 0 ? `${state.resolvedCount} of ${state.slots.length} exercises done` : null}
        />
    );

    const bottomBar = state.loading || state.missing ? undefined : (
        <View style={styles.bottomBar}>
            {state.rest != null ? <RestChip rest={state.rest} onSkip={() => controller.skipRest()} /> : null}
            <Button mode="contained" onPress={finish} disabled={state.finishing} loading={state.finishing} style={styles.flex} testID="finishWorkout">
                {state.allResolved ? 'Finish workout' : 'Finish early'}
            </Button>
        </View>
    );

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.missing)
        {
            return <EmptyState icon={AppIcons.timer} title="Nothing to train" subtitle="This routine has no exercises or was deleted." />;
        }
        return (
            <View style={styles.flex}>
                <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" testID="workoutList">
                    {state.slots.map((slot, index) => (
                        <SlotCard
                            key={index}
                            slotIndex={index}
                            slot={slot}
                            restRunningHere={state.rest?.slotIndex === index}
                            showDescriptions={state.showDescriptions}
                            blockCaption={blockCaptionFor(state, index)}
                            neighbourTimes={blockSetTimes(state, index)}
                            controller={controller}
                            onEditRest={onEditRest}
                            onEditDuration={onEditDuration}
                        />
                    ))}
                </ScrollView>
                <CueOverlay cue={state.cue} onDismiss={() => controller.dismissCue()} />
            </View>
        );
    };

    const elapsedClock = state.loading || state.missing ? undefined : <ElapsedClock controller={controller} running={state.clock.running} />;

    return (
        <ScreenScaffold titleContent={titleContent} onBack={() => navigation.goBack()} actions={elapsedClock} bottomBar={bottomBar} insetBottom testID="workoutScreen">
            {state.slots.length > 0 ? <ProgressBar progress={state.resolvedCount / state.slots.length} testID="workoutProgress" /> : null}
            {state.error != null ? <ErrorBanner message={state.error} onDismiss={() => controller.dismissError()} /> : null}
            {body()}

            {confirmFinish ? (
                <ConfirmDialog
                    title="Finish early?"
                    message="Sets you've already done are saved. Exercises you haven't started will be marked as skipped."
                    confirmLabel="Finish"
                    onConfirm={() =>
                    {
                        setConfirmFinish(false);
                        controller.requestFinish();
                    }}
                    onDismiss={() => setConfirmFinish(false)}
                />
            ) : null}

            {state.finishCheck != null ? (
                <AppDialog
                    title="When did you finish?"
                    onDismiss={() => controller.dismissFinishCheck()}
                    testID="finishCheckDialog"
                    actions={(
                        <>
                            <Button onPress={() => controller.answerFinishCheck(false)} testID="finishNow">Now</Button>
                            <Button onPress={() => controller.answerFinishCheck(true)} testID="finishAtLastSet">{`At ${Formatters.timeOfDay(state.finishCheck.lastSetAt)}`}</Button>
                        </>
                    )}
                >
                    <FinishCheckText lastSetAt={state.finishCheck.lastSetAt} />
                </AppDialog>
            ) : null}

            {restDialogSlot != null ? (
                <DurationPickerDialog
                    title="Rest between sets"
                    description="Starts automatically after each set. Clear to turn it off for this exercise."
                    initialSeconds={activeEntry(state, restDialogSlot)?.restSeconds ?? 0}
                    allowClear
                    onConfirm={(seconds) =>
                    {
                        controller.setRestSeconds(restDialogSlot, seconds);
                        setRestDialogSlot(null);
                    }}
                    onDismiss={() => setRestDialogSlot(null)}
                />
            ) : null}

            {durationDialog != null ? (
                <DurationPickerDialog
                    title="Set duration"
                    description="How long to hold or work for this set."
                    initialSeconds={targetFor(state, durationDialog[0], durationDialog[1])}
                    allowClear={false}
                    onConfirm={(seconds) =>
                    {
                        controller.setTargetSeconds(durationDialog[0], durationDialog[1], seconds);
                        setDurationDialog(null);
                    }}
                    onDismiss={() => setDurationDialog(null)}
                />
            ) : null}

            {state.timeCheck != null ? (
                <DurationPickerDialog
                    key={`${state.timeCheck.slotIndex}-${state.timeCheck.setIndex}`}
                    title="How long did you go?"
                    description={timeCheckDescription(state, state.timeCheck)}
                    initialSeconds={state.timeCheck.suggestedSeconds}
                    allowClear={false}
                    cancelLabel="Not done"
                    onCancel={() => controller.rejectTimedSet()}
                    onConfirm={(seconds) => controller.confirmTimedSet(seconds)}
                    onDismiss={() => controller.dismissTimeCheck()}
                />
            ) : null}
        </ScreenScaffold>
    );
}

// The workout's elapsed time in the top bar. It asks the controller's clock instead of counting its own ticks, so it is still right after the phone has been asleep, and it stands still while the clock is stopped.
function ElapsedClock({ controller, running } : { controller : ActiveWorkoutController; running : boolean }) : React.JSX.Element
{
    const theme = useAppTheme();
    const [seconds, setSeconds] = useState<number>(() => controller.elapsedSeconds());
    useEffect(() =>
    {
        setSeconds(controller.elapsedSeconds());
        if (!running)
        {
            return undefined;
        }
        const timer = setInterval(() => setSeconds(controller.elapsedSeconds()), ELAPSED_REFRESH_MILLIS);
        return () => clearInterval(timer);
    }, [controller, running]);
    const label = Formatters.elapsed(seconds);
    return (
        <View style={[styles.elapsed, { backgroundColor: theme.colors.secondaryContainer, borderRadius: theme.shapes.small }]} testID="workoutElapsed">
            <Icon source={AppIcons.schedule} size={18} color={theme.colors.onSecondaryContainer} />
            <Text
                variant="titleMedium"
                style={[styles.elapsedText, { color: theme.colors.onSecondaryContainer }]}
                accessibilityLabel={`Workout time ${label}`}
                testID="workoutElapsedValue"
            >
                {label}
            </Text>
        </View>
    );
}

function FinishCheckText({ lastSetAt } : { lastSetAt : number }) : React.JSX.Element
{
    const theme = useAppTheme();
    // Read once when the question opens: the wording does not need to tick while it is on screen.
    const [now] = useState<number>(() => Date.now());
    return <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} testID="finishCheckMessage">{finishCheckMessage(lastSetAt, now)}</Text>;
}

function activeEntry(state : WorkoutUiState, slotIndex : number) : ExerciseState | null
{
    const slot = state.slots[slotIndex];
    return slot != null ? slot.active : null;
}

function targetFor(state : WorkoutUiState, slotIndex : number, setIndex : number) : number
{
    const entry = activeEntry(state, slotIndex);
    const set = entry?.sets[setIndex];
    return entry != null && set != null ? entry.targetSeconds(set) : 30;
}

interface SlotCardProps
{
    slotIndex : number;
    slot : SlotState;
    restRunningHere : boolean;
    showDescriptions : boolean;
    blockCaption : string | null;
    neighbourTimes : readonly number[];
    controller : ActiveWorkoutController;
    onEditRest : (slotIndex : number) => void;
    onEditDuration : (slotIndex : number, setIndex : number) => void;
}

// The neighbours' set times arrive as a fresh list on every draw, so they are compared by content; everything else is immutable and compared as it is.
function sameSlotCardProps(previous : SlotCardProps, next : SlotCardProps) : boolean
{
    const sameTimes = previous.neighbourTimes.length === next.neighbourTimes.length && previous.neighbourTimes.every((time, index) => time === next.neighbourTimes[index]);
    return sameTimes
        && previous.slotIndex === next.slotIndex
        && previous.slot === next.slot
        && previous.restRunningHere === next.restRunningHere
        && previous.showDescriptions === next.showDescriptions
        && previous.blockCaption === next.blockCaption
        && previous.controller === next.controller
        && previous.onEditRest === next.onEditRest
        && previous.onEditDuration === next.onEditDuration;
}

// Memoised so a ticking countdown in one card does not redraw the others; slot states are immutable and only replaced when they change.
const SlotCard = memo(function SlotCard(props : SlotCardProps) : React.JSX.Element
{
    const { slotIndex, slot, controller, blockCaption, neighbourTimes } = props;
    const entry = slot.active;
    switch (entry.status)
    {
        case 'PENDING':
            return <PendingCard {...props} />;
        case 'ACTIVE':
            return <ActiveCard {...props} />;
        case 'COMPLETED':
            return <DoneCard slotIndex={slotIndex} entry={entry} blockCaption={blockCaption} neighbourTimes={neighbourTimes} onEdit={() => controller.reopenExercise(slotIndex)} />;
        case 'SKIPPED':
            return <SkippedCard slotIndex={slotIndex} entry={entry} blockCaption={blockCaption} onUndo={() => controller.undoSkip(slotIndex)} />;
    }
}, sameSlotCardProps);

// The line that marks a card as part of a superset or circuit, shown above the exercise's name.
function BlockCaption({ caption, testID } : { caption : string | null; testID : string }) : React.JSX.Element | null
{
    const theme = useAppTheme();
    if (caption == null)
    {
        return null;
    }
    return <Text variant="labelSmall" style={{ color: theme.colors.tertiary }} testID={testID}>{caption.toUpperCase()}</Text>;
}

// What the switch control says next to its button: the other exercises the slot could be, so the choice is visible without opening the menu.
export function alternativesLabel(slot : SlotState) : string
{
    const others = slot.options.filter((_, index) => index !== slot.selectedIndex).map((option) => option.name);
    return others.length === 1 ? `or ${others[0]}` : `or one of ${others.length} others`;
}

// A slot with alternatives shows the exercise chosen for it as the card's title (the one trained last time, unless another is picked) and offers the rest in this menu. It goes away once a set has been logged, because the sets belong to the exercise they were done on.
function SwitchMenu({ slotIndex, slot, controller } : { slotIndex : number; slot : SlotState; controller : ActiveWorkoutController }) : React.JSX.Element | null
{
    const theme = useAppTheme();
    const [open, setOpen] = useState<boolean>(false);
    if (!slot.hasAlternatives || !slot.canSwitch)
    {
        return null;
    }
    const tag = `slot${slotIndex + 1}`;
    return (
        <View style={styles.switchRow}>
            <Menu
                visible={open}
                onDismiss={() => setOpen(false)}
                anchorPosition="bottom"
                contentStyle={{ backgroundColor: theme.colors.surfaceContainer }}
                anchor={(
                    <Chip
                        mode="outlined"
                        icon={AppIcons.swap}
                        onPress={() => setOpen(true)}
                        accessibilityLabel={`Switch exercise, ${slot.active.exercise.name} selected`}
                        testID={`${tag}-switch`}
                    >
                        Switch exercise
                    </Chip>
                )}
            >
                {slot.options.map((option, index) => (
                    <Menu.Item
                        key={`${option.id}-${index}`}
                        title={option.name}
                        trailingIcon={index === slot.selectedIndex ? AppIcons.check : undefined}
                        onPress={() =>
                        {
                            setOpen(false);
                            controller.selectOption(slotIndex, index);
                        }}
                        testID={`${tag}-option-${option.name}`}
                    />
                ))}
            </Menu>
            <Text variant="bodySmall" numberOfLines={1} style={[styles.switchHint, { color: theme.colors.onSurfaceVariant }]} testID={`${tag}-alternatives`}>
                {alternativesLabel(slot)}
            </Text>
        </View>
    );
}

function Description({ text, show } : { text : string; show : boolean }) : React.JSX.Element | null
{
    const theme = useAppTheme();
    if (!show || text.trim().length === 0)
    {
        return null;
    }
    return <Text variant="bodySmall" numberOfLines={2} style={{ color: theme.colors.onSurfaceVariant }}>{text}</Text>;
}

function PendingCard({ slotIndex, slot, showDescriptions, blockCaption, controller } : SlotCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const exercise = slot.active.exercise;
    const tag = `slot${slotIndex + 1}`;
    return (
        <AppCard testID={`${tag}-card`}>
            <View style={styles.inlineRow}>
                <IndexBadge index={slotIndex + 1} />
                <View style={[styles.flex, styles.titleBlock]}>
                    <BlockCaption caption={blockCaption} testID={`${tag}-block`} />
                    <Text variant="titleMedium" numberOfLines={2}>{exercise.name}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{Formatters.setsSummary(exercise)}</Text>
                    <Description text={exercise.description} show={showDescriptions} />
                </View>
            </View>
            <SwitchMenu slotIndex={slotIndex} slot={slot} controller={controller} />
            <View style={styles.actionRow}>
                <Button mode="contained" icon={AppIcons.play} onPress={() => controller.beginExercise(slotIndex)} style={styles.flex} testID={`${tag}-start`}>Start</Button>
                <Button mode="outlined" onPress={() => controller.skipExercise(slotIndex)} testID={`${tag}-skip`}>Skip</Button>
            </View>
        </AppCard>
    );
}

function ActiveCard({ slotIndex, slot, showDescriptions, blockCaption, controller, onEditRest, onEditDuration } : SlotCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const entry = slot.active;
    const exercise = entry.exercise;
    const tag = `slot${slotIndex + 1}`;
    return (
        <AppCard borderColor={theme.colors.primary} containerColor={theme.colors.surfaceContainerLowest} testID={`${tag}-card`}>
            <View style={styles.inlineRow}>
                <IndexBadge index={slotIndex + 1} filled />
                <View style={[styles.flex, styles.titleBlock]}>
                    <BlockCaption caption={blockCaption} testID={`${tag}-block`} />
                    <Text variant="titleMedium" numberOfLines={2}>{exercise.name}</Text>
                    <Description text={exercise.description} show={showDescriptions} />
                </View>
                <Chip mode="outlined" icon={AppIcons.timer} onPress={() => onEditRest(slotIndex)} testID={`${tag}-rest`}>
                    {entry.restSeconds > 0 ? `Rest ${Formatters.restLabel(entry.restSeconds)}` : 'Set rest'}
                </Chip>
            </View>
            {blockCaption != null ? (
                <Text variant="bodySmall" style={[styles.hint, { color: theme.colors.onSurfaceVariant }]} testID={`${tag}-blockHint`}>
                    Do one set of each exercise back to back. The rest starts once the round is done.
                </Text>
            ) : null}
            <SwitchMenu slotIndex={slotIndex} slot={slot} controller={controller} />
            <ChipRow style={styles.unitChips}>
                <Chip mode="outlined" icon={AppIcons.swap} onPress={() => controller.toggleWeightUnit(slotIndex)} testID={`${tag}-unit`}>
                    {`Switch to ${entry.weightUnit.other().label}`}
                </Chip>
                {exercise.metric === ExerciseMetric.DISTANCE ? (
                    <Chip mode="outlined" icon={AppIcons.swap} onPress={() => controller.toggleDistanceUnit(slotIndex)} testID={`${tag}-distance`}>
                        {`Switch to ${entry.distanceUnit.next().label}`}
                    </Chip>
                ) : null}
                {exercise.barExercise ? (
                    <Chip mode="outlined" selected={entry.perSideEntry} showSelectedCheck onPress={() => controller.togglePerSideEntry(slotIndex)} testID={`${tag}-perSide`}>
                        Weight per side
                    </Chip>
                ) : null}
            </ChipRow>
            <View style={styles.sets}>
                {entry.sets.map((set, setIndex) => (
                    <SetRow
                        key={setIndex}
                        slotIndex={slotIndex}
                        setIndex={setIndex}
                        entry={entry}
                        set={set}
                        controller={controller}
                        onEditDuration={() => onEditDuration(slotIndex, setIndex)}
                    />
                ))}
            </View>
            <View style={styles.completeRow}>
                <Button
                    mode="contained"
                    icon={AppIcons.check}
                    onPress={() => void controller.finalizeExercise(slotIndex)}
                    disabled={!entry.allSetsResolved}
                    style={styles.flex}
                    testID={`${tag}-complete`}
                >
                    {entry.completedSetCount === 0 && entry.allSetsResolved ? 'Mark skipped' : 'Complete exercise'}
                </Button>
                <Button mode="outlined" onPress={() => controller.skipExercise(slotIndex)} testID={`${tag}-skip`}>Skip</Button>
            </View>
            {!entry.allSetsResolved ? (
                <Text variant="bodySmall" style={[styles.hint, { color: theme.colors.onSurfaceVariant }]}>
                    Mark every set done or skipped to complete the exercise.
                </Text>
            ) : null}
        </AppCard>
    );
}

interface SetRowProps
{
    slotIndex : number;
    setIndex : number;
    entry : ExerciseState;
    set : SetState;
    controller : ActiveWorkoutController;
    onEditDuration : () => void;
}

function SetRow({ slotIndex, setIndex, entry, set, controller, onEditDuration } : SetRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const exercise = entry.exercise;
    const tag = `s${slotIndex + 1}set${setIndex + 1}`;
    const background = set.completed ? withAlpha(theme.colors.primaryContainer, 0.45) : theme.colors.surfaceContainerLow;
    const repHint = repRangeHint(entry);

    const status = () : React.JSX.Element =>
    {
        if (set.completed)
        {
            return (
                <>
                    <Icon source={AppIcons.checkCircle} size={18} color={theme.colors.primary} />
                    <Text variant="bodyMedium" style={styles.performed} testID={`${tag}-performed`}>{performedLabel(entry, set)}</Text>
                    <Button mode="text" compact onPress={() => controller.editSet(slotIndex, setIndex)} testID={`${tag}-edit`}>Edit</Button>
                </>
            );
        }
        if (set.skipped)
        {
            return (
                <>
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>Skipped</Text>
                    <Button mode="text" compact onPress={() => controller.unskipSet(slotIndex, setIndex)} testID={`${tag}-undo`}>Undo</Button>
                </>
            );
        }
        return (
            <>
                <IconButton icon={AppIcons.skipNext} iconColor={theme.colors.onSurfaceVariant} size={24} onPress={() => controller.skipSet(slotIndex, setIndex)} accessibilityLabel="Skip set" testID={`${tag}-skip`} style={styles.skipButton} />
                <Button mode="contained-tonal" icon={AppIcons.check} onPress={() => controller.completeSet(slotIndex, setIndex)} testID={`${tag}-done`}>Done</Button>
            </>
        );
    };

    return (
        <View style={[styles.setRow, { backgroundColor: background, borderRadius: theme.shapes.small }]} testID={`${tag}-row`}>
            <View style={styles.inlineRow}>
                <Text variant="titleSmall" style={{ color: set.warmup ? theme.colors.onSurfaceVariant : theme.colors.primary }} testID={`${tag}-label`}>{setLabel(entry.sets, setIndex)}</Text>
                {set.note.trim().length > 0
                    ? <Text variant="bodySmall" numberOfLines={1} style={[styles.note, { color: theme.colors.tertiary }]}>{set.note}</Text>
                    : null}
                <View style={styles.flex} />
                {status()}
            </View>
            {!set.completed && !set.skipped ? (
                <View style={styles.inputs}>
                    {exercise.metric === ExerciseMetric.TIME ? (
                        <TimedSetControls slotIndex={slotIndex} setIndex={setIndex} entry={entry} set={set} controller={controller} onEditDuration={onEditDuration} />
                    ) : (
                        <>
                            {repHint != null
                                ? <Text variant="labelSmall" style={[styles.repHint, { color: theme.colors.onSurfaceVariant }]} testID={`${tag}-repRange`}>{repHint}</Text>
                                : null}
                            <View style={styles.fieldRow}>
                                <NumberField
                                    value={set.valueText}
                                    placeholder={Formatters.number(entry.hintValue(set))}
                                    allowDecimal={exercise.metric === ExerciseMetric.DISTANCE}
                                    onValueChange={(text) => controller.setValueText(slotIndex, setIndex, text)}
                                    suffix={Formatters.metricUnitLabel(exercise.metric, entry.distanceUnit)}
                                    style={styles.flex}
                                    dense
                                    testID={`${tag}-value`}
                                />
                                <WeightField slotIndex={slotIndex} setIndex={setIndex} entry={entry} set={set} controller={controller} />
                            </View>
                        </>
                    )}
                </View>
            ) : null}
        </View>
    );
}

function WeightField({ slotIndex, setIndex, entry, set, controller, fullWidth = false } : Omit<SetRowProps, 'onEditDuration'> & { fullWidth? : boolean }) : React.JSX.Element
{
    const unit = entry.weightUnit;
    const perSide = entry.entersPerSide;
    return (
        <NumberField
            value={set.weightText}
            placeholder={Formatters.number(perSide ? entry.hintPerSide(set) : entry.hintWeight(set))}
            helper={weightHelper(entry, set)}
            allowDecimal
            onValueChange={(text) => controller.setWeightText(slotIndex, setIndex, text)}
            suffix={perSide ? `${unit.label}/side` : unit.label}
            style={fullWidth ? styles.fullWidth : styles.flex}
            dense
            testID={`s${slotIndex + 1}set${setIndex + 1}-weight`}
        />
    );
}

function TimedSetControls({ slotIndex, setIndex, entry, set, controller, onEditDuration } : SetRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const now = useNow(set.prepEndMillis != null);
    const target = entry.targetSeconds(set);
    const display = timedDisplay(set, target, now);
    const tag = `s${slotIndex + 1}set${setIndex + 1}`;
    return (
        <View>
            <View style={styles.timedRow}>
                <TouchableRipple
                    onPress={onEditDuration}
                    disabled={set.running}
                    style={[styles.clock, { backgroundColor: theme.colors.surfaceContainerLowest, borderRadius: theme.shapes.small }]}
                    borderless
                    testID={`${tag}-clock`}
                >
                    <View style={styles.clockInner}>
                        <Text variant="headlineMedium" style={{ color: display.preparing ? theme.colors.tertiary : theme.colors.onSurface }} testID={`${tag}-clockValue`}>{display.value}</Text>
                        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>{display.caption}</Text>
                    </View>
                </TouchableRipple>
                <Button
                    mode="contained-tonal"
                    icon={set.running ? AppIcons.pause : AppIcons.play}
                    onPress={() => set.running ? controller.pauseCountdown(slotIndex, setIndex) : controller.startCountdown(slotIndex, setIndex)}
                    testID={`${tag}-timer`}
                >
                    {display.buttonLabel}
                </Button>
            </View>
            {entry.exercise.hasWeight || set.weightText.trim().length > 0 ? (
                <View style={styles.timedWeight}>
                    <WeightField slotIndex={slotIndex} setIndex={setIndex} entry={entry} set={set} controller={controller} fullWidth />
                </View>
            ) : null}
        </View>
    );
}

interface DoneCardProps
{
    slotIndex : number;
    entry : ExerciseState;
    blockCaption : string | null;
    neighbourTimes : readonly number[];
    onEdit : () => void;
}

function DoneCard({ slotIndex, entry, blockCaption, neighbourTimes, onEdit } : DoneCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const tag = `slot${slotIndex + 1}`;
    const timing = exerciseTimingLabel(entry, neighbourTimes);
    return (
        <AppCard containerColor={withAlpha(theme.colors.primaryContainer, 0.3)} borderColor={withAlpha(theme.colors.primary, 0.4)} testID={`${tag}-done`}>
            <View style={styles.inlineRow}>
                <View style={[styles.statusSquare, { backgroundColor: theme.colors.primary, borderRadius: theme.shapes.small }]}>
                    <Icon source={AppIcons.check} size={20} color={theme.colors.onPrimary} />
                </View>
                <View style={[styles.flex, styles.titleBlock]}>
                    <BlockCaption caption={blockCaption} testID={`${tag}-block`} />
                    <Text variant="titleMedium" numberOfLines={2}>{`${slotIndex + 1}. ${entry.exercise.name}`}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} testID={`${tag}-summary`}>
                        {Formatters.performedSummary(entry.exercise.metric, entry.performed ?? [], entry.weightUnit, entry.distanceUnit, entry.exercise.bodyweight)}
                    </Text>
                    {timing != null
                        ? <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} testID={`${tag}-timing`}>{timing}</Text>
                        : null}
                </View>
                <Button mode="text" onPress={onEdit} testID={`${tag}-edit`}>Edit</Button>
            </View>
        </AppCard>
    );
}

function SkippedCard({ slotIndex, entry, blockCaption, onUndo } : { slotIndex : number; entry : ExerciseState; blockCaption : string | null; onUndo : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const tag = `slot${slotIndex + 1}`;
    return (
        <AppCard containerColor={theme.colors.surfaceContainerLow} testID={`${tag}-skipped`}>
            <View style={styles.inlineRow}>
                <View style={[styles.statusSquare, { backgroundColor: theme.colors.surfaceContainerHighest, borderRadius: theme.shapes.small }]}>
                    <Icon source={AppIcons.skipNext} size={20} color={theme.colors.onSurfaceVariant} />
                </View>
                <View style={[styles.flex, styles.titleBlock]}>
                    <BlockCaption caption={blockCaption} testID={`${tag}-block`} />
                    <Text variant="titleMedium" numberOfLines={2} style={{ color: theme.colors.onSurfaceVariant }}>{`${slotIndex + 1}. ${entry.exercise.name}`}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>Skipped</Text>
                </View>
                <Button mode="text" onPress={onUndo} testID={`${tag}-undo`}>Undo</Button>
            </View>
        </AppCard>
    );
}

// A save that failed stays on screen until dismissed. A snackbar would cover the Finish button the user needs for the retry and disappear on its own.
function ErrorBanner({ message, onDismiss } : { message : string; onDismiss : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.errorBanner, { backgroundColor: theme.colors.errorContainer }]} testID="workoutError">
            <Text variant="bodyMedium" style={[styles.flex, { color: theme.colors.onErrorContainer }]}>{message}</Text>
            <Button mode="text" compact textColor={theme.colors.onErrorContainer} onPress={onDismiss} testID="workoutErrorDismiss">Dismiss</Button>
        </View>
    );
}

function RestChip({ rest, onSkip } : { rest : RestState; onSkip : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.restChip, { backgroundColor: theme.colors.primary, borderRadius: theme.shapes.medium }]} testID="restChip">
            <Icon source={AppIcons.timer} size={18} color={theme.colors.onPrimary} />
            <Text variant="titleMedium" style={[styles.restText, { color: theme.colors.onPrimary }]} testID="restRemaining">{Formatters.clock(rest.remainingSeconds)}</Text>
            <Pressable onPress={onSkip} accessibilityRole="button" accessibilityLabel="Skip rest" hitSlop={12} testID="skipRest">
                <Icon source={AppIcons.close} size={20} color={theme.colors.onPrimary} />
            </Pressable>
        </View>
    );
}

// Brief full-screen cue for timer events; it fades and scales in, and a tap dismisses it early.
function CueOverlay({ cue, onDismiss } : { cue : CueKind | null; onDismiss : () => void }) : React.JSX.Element | null
{
    const onHero = useOnHero();
    const progress = useRef(new Animated.Value(0)).current;
    const [shown, setShown] = useState<CueKind | null>(cue);

    useEffect(() =>
    {
        if (cue != null)
        {
            setShown(cue);
            progress.setValue(0);
            Animated.timing(progress, { toValue: 1, duration: 180, useNativeDriver: true }).start();
            return;
        }
        Animated.timing(progress, { toValue: 0, duration: 150, useNativeDriver: true }).start(({ finished }) =>
        {
            if (finished)
            {
                setShown(null);
            }
        });
    }, [cue, progress]);

    if (shown == null)
    {
        return null;
    }
    const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] });
    return (
        <Animated.View style={[styles.cueLayer, { opacity: progress }]} pointerEvents={cue != null ? 'auto' : 'none'}>
            <Pressable style={styles.cueScrim} onPress={onDismiss} accessibilityRole="button" accessibilityLabel="Dismiss" testID="cueOverlay">
                <Animated.View style={{ transform: [{ scale }] }}>
                    <HeroSurface style={styles.cueCard}>
                        <View style={styles.cueContent}>
                            <Icon source={AppIcons.bolt} size={56} color={onHero} />
                            <Text variant="headlineMedium" style={[styles.cueHeadline, { color: onHero }]} testID="cueHeadline">{shown.headline.toUpperCase()}</Text>
                            <Text variant="bodyLarge" style={{ color: withAlpha(onHero, 0.85) }}>{shown.subtitle}</Text>
                        </View>
                    </HeroSurface>
                </Animated.View>
            </Pressable>
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    fullWidth: { alignSelf: 'stretch' },
    list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, gap: 10 },
    bottomBar: { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
    errorBanner: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, paddingVertical: 4 },
    inlineRow: { flexDirection: 'row', alignItems: 'center' },
    titleBlock: { marginLeft: 12, marginRight: 8 },
    elapsed: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 6, marginRight: 12 },
    elapsedText: { marginLeft: 6, fontVariant: ['tabular-nums'] },
    switchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
    switchHint: { marginLeft: 10, flexShrink: 1 },
    actionRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
    unitChips: { marginTop: 8 },
    sets: { marginTop: 8, gap: 8 },
    completeRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
    hint: { paddingTop: 6 },
    setRow: { paddingHorizontal: 12, paddingVertical: 10 },
    note: { marginLeft: 8, flexShrink: 1 },
    performed: { marginLeft: 6, fontWeight: '600' },
    skipButton: { margin: 0 },
    inputs: { marginTop: 6 },
    repHint: { paddingLeft: 4, marginBottom: 2 },
    fieldRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
    timedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    clock: { flex: 1 },
    clockInner: { alignItems: 'center', paddingVertical: 8 },
    timedWeight: { marginTop: 8 },
    statusSquare: { padding: 8 },
    restChip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8 },
    restText: { marginLeft: 6, marginRight: 8 },
    cueLayer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    cueScrim: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.45)' },
    cueCard: { margin: 32, borderRadius: 28, paddingHorizontal: 16, paddingVertical: 12 },
    cueContent: { alignItems: 'center' },
    cueHeadline: { marginTop: 12, textAlign: 'center' }
});
