import * as Formatters from '../../domain/logic/Formatters';
import { parseDoubleOrNull, roundToInt } from '../../domain/logic/NumberFormat';
import * as PostWorkoutDefaults from '../../domain/logic/PostWorkoutDefaults';
import * as UnitConversion from '../../domain/logic/UnitConversion';
import * as WorkoutTiming from '../../domain/logic/WorkoutTiming';
import { Exercise, ExerciseSet, setLabel } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { ProgressEntry } from '../../domain/model/Tracking';
import { CompletionStatus, ExerciseMetric } from '../../domain/model/Units';
import { Observable, Unsubscribe, ValueSubject } from '../../data/Observable';
import { ExerciseResult, WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository, UserSettings } from '../../data/settings/SettingsRepository';
import { CueKind, ExerciseState, SessionCodec, SetState, SlotState, WorkoutUiState } from './WorkoutModels';
import { TimerNotification, WorkoutCuesPort, WorkoutNotifierPort, WorkoutTimerHost } from './WorkoutPorts';

const PREP_MILLIS : number = 3_000;
const TICK_MILLIS : number = 250;
// Longer than any rest between sets: a workout marked done this long after its last set was most likely over back then.
const LATE_FINISH_MILLIS : number = 15 * 60_000;
// Native wakes are scheduled a little past the deadline so the countdown has certainly reached zero when they fire.
const WAKE_GRACE_MILLIS : number = 50;

export interface WorkoutDependencies
{
    readonly repository : WorkoutRepository;
    readonly settings : SettingsRepository;
    readonly cues : WorkoutCuesPort;
    readonly notifier : WorkoutNotifierPort;
    readonly timerHost : WorkoutTimerHost;
    readonly now? : () => number;
}

/*
 * ActiveWorkoutController
 * Runs a workout session: exercise choices per slot, per-set logging, wall-clock countdowns for timed sets and rest, immediate persistence of each exercise's results, and a resumable session row so leaving the screen loses nothing. A 250 ms ticker drives the visible countdowns while a native wake at the next deadline keeps rest and timed sets finishing on time when the app is in the background. It also times the workout: when it started, how long it has been open, when each set was done, and how long each exercise was in progress. Those clocks stop when the workout is closed and carry on when it is resumed.
 */
export class ActiveWorkoutController
{
    private readonly subject : ValueSubject<WorkoutUiState>;
    private readonly now : () => number;
    private readonly subscriptions : Unsubscribe[] = [];
    private userSettings : UserSettings;
    private ticker : ReturnType<typeof setInterval> | null = null;
    private cueTimer : ReturnType<typeof setTimeout> | null = null;
    private scheduledWake : number | null = null;
    private pendingPayload : string | null = null;
    private writing : Promise<void> | null = null;
    private sessionLoaded : boolean = false;
    private sessionStored : boolean = false;
    private sessionCleared : boolean = false;
    private disposed : boolean = false;
    private readonly completions : Map<number, Promise<void>> = new Map();
    readonly ready : Promise<void>;

    constructor(private readonly deps : WorkoutDependencies, private readonly routineId : number, private readonly scheduleId : number | null)
    {
        this.now = deps.now ?? Date.now;
        this.userSettings = deps.settings.current();
        this.subject = new ValueSubject(new WorkoutUiState({ scheduleId, date: this.userSettings.effectiveDate }));
        // The notification's Skip action routes through the same code path as the on-screen button.
        this.subscriptions.push(deps.timerHost.onSkipRest(() => this.skipRest()));
        this.subscriptions.push(deps.timerHost.onWake(() =>
        {
            this.scheduledWake = null;
            this.runTick();
        }));
        this.ready = this.load();
    }

    get state() : Observable<WorkoutUiState>
    {
        return this.subject;
    }

    get current() : WorkoutUiState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.pauseClocks();
        this.disposed = true;
        this.stopTicker();
        this.clearCueTimer();
        this.deps.timerHost.cancelWake();
        this.subscriptions.forEach((unsubscribe) => unsubscribe());
        this.deps.notifier.stop();
    }

    // Seconds the workout has been open, for the clock at the top of the screen.
    elapsedSeconds() : number
    {
        return this.subject.value.clock.totalSeconds(this.now());
    }

    // Closing the workout stops its clocks, so time spent away from it is not counted. The pause is only written to a session that already exists: opening a routine and backing straight out must not leave a "Resume" behind. If the app is killed instead, nothing stops the clocks and they simply carry on from where they started.
    private pauseClocks() : void
    {
        if (!this.sessionLoaded || this.sessionCleared || this.disposed)
        {
            return;
        }
        const now = this.now();
        const current = this.subject.value;
        this.subject.set(current.copy({ clock: current.clock.stop(now), slots: current.slots.map((slot) => slot.withClockRunning(false, now)) }));
        if (this.sessionStored)
        {
            this.persist();
        }
    }

    // Resolves once every queued session write has reached the database.
    async whenIdle() : Promise<void>
    {
        while (this.writing != null)
        {
            await this.writing;
        }
    }

    private async load() : Promise<void>
    {
        const settings = this.userSettings;
        this.deps.cues.soundEnabled = settings.soundCues;
        this.deps.cues.hapticEnabled = settings.hapticCues;
        const routine = await this.deps.repository.getRoutine(this.routineId);
        if (routine == null || routine.isEmpty)
        {
            this.setState((state) => state.copy({ loading: false, missing: true }));
            return;
        }
        const date = settings.effectiveDate;
        let slots = routine.slots.map((slot) =>
        {
            const preferred = slot.safePreferredIndex;
            return new SlotState(slot.options, preferred, new Map([[preferred, this.buildEntry(slot.options[preferred])]]));
        });
        const payload = await this.deps.repository.loadSession(this.routineId, date);
        if (payload != null)
        {
            slots = SessionCodec.apply(payload, slots, (exercise) => this.buildEntry(exercise));
        }
        if (this.disposed)
        {
            return;
        }
        // A new workout starts its clock now. A resumed one keeps its start time and what the clock had reached, and the clocks that leaving it stopped are started again.
        const timing = payload == null ? null : SessionCodec.timing(payload);
        const now = this.now();
        this.sessionLoaded = true;
        this.sessionStored = payload != null;
        this.setState((state) => state.copy({
            loading: false,
            routine,
            date,
            slots: slots.map((slot) => slot.withClockRunning(true, now)),
            startedAt: timing?.startedAt ?? now,
            clock: (timing?.clock ?? WorkoutTiming.Stopwatch.ZERO).start(now),
            keepScreenOn: settings.keepScreenOn,
            showDescriptions: settings.showDescriptions
        }));
        if (settings.backgroundTimerAlerts)
        {
            this.deps.notifier.start(routine.name);
            this.syncNotification();
        }
    }

    // The exercise's own rest wins; the last duration the user dialled in anywhere is the fallback for exercises without one.
    private buildEntry(exercise : Exercise) : ExerciseState
    {
        const rest = exercise.restSeconds > 0 ? exercise.restSeconds : this.userSettings.lastRestSeconds;
        return new ExerciseState({
            exercise,
            status: 'PENDING',
            weightUnit: exercise.weightUnit,
            distanceUnit: exercise.distanceUnit,
            restSeconds: rest,
            perSideEntry: exercise.barExercise && this.userSettings.barWeightPerSide,
            sets: exercise.sets.map((set) => new SetState({
                defaultValue: set.value,
                defaultWeight: set.weight,
                note: set.note,
                remainingSeconds: Math.max(roundToInt(set.value), 1),
                warmup: set.warmup
            }))
        });
    }

    // Mirrors the current timer (or idle progress) into the ongoing notification; cheap to call after every change.
    private syncNotification() : void
    {
        this.syncWake();
        const current = this.subject.value;
        const routineName = current.routine?.name;
        if (routineName == null)
        {
            return;
        }
        this.deps.notifier.update(this.notificationFor(current, routineName));
    }

    private notificationFor(current : WorkoutUiState, routineName : string) : TimerNotification
    {
        if (current.rest != null)
        {
            return { title: 'Rest', body: routineName, endTimeMillis: current.rest.endTimeMillis, showSkip: true };
        }
        for (const slot of current.slots)
        {
            const running = slot.active.sets.find((set) => set.running);
            if (running != null)
            {
                return {
                    title: slot.active.exercise.name,
                    body: running.prepEndMillis != null ? 'Get ready' : 'Set in progress',
                    endTimeMillis: running.endTimeMillis,
                    showSkip: false
                };
            }
        }
        return {
            title: `${routineName} in progress`,
            body: `${current.resolvedCount} of ${current.slots.length} exercises done`,
            endTimeMillis: null,
            showSkip: false
        };
    }

    // Keeps one native wake armed for the earliest pending deadline (prep end, set end, or rest end).
    private syncWake() : void
    {
        if (this.disposed)
        {
            return;
        }
        const current = this.subject.value;
        let next = Number.POSITIVE_INFINITY;
        for (const slot of current.slots)
        {
            for (const set of slot.active.sets)
            {
                if (set.endTimeMillis != null)
                {
                    next = Math.min(next, set.prepEndMillis ?? set.endTimeMillis);
                }
            }
        }
        if (current.rest != null)
        {
            next = Math.min(next, current.rest.endTimeMillis);
        }
        if (!Number.isFinite(next))
        {
            if (this.scheduledWake != null)
            {
                this.scheduledWake = null;
                this.deps.timerHost.cancelWake();
            }
            return;
        }
        const wakeAt = next + WAKE_GRACE_MILLIS;
        if (this.scheduledWake !== wakeAt)
        {
            this.scheduledWake = wakeAt;
            this.deps.timerHost.scheduleWake(wakeAt);
        }
    }

    // --- State helpers ---

    private setState(transform : (state : WorkoutUiState) => WorkoutUiState) : void
    {
        this.subject.update(transform);
    }

    private activeEntry(slotIndex : number) : ExerciseState | null
    {
        return this.subject.value.slots[slotIndex]?.active ?? null;
    }

    private updateSlot(slotIndex : number, transform : (slot : SlotState) => SlotState) : void
    {
        const current = this.subject.value;
        const slot = current.slots[slotIndex];
        if (slot == null)
        {
            return;
        }
        const slots = [...current.slots];
        slots[slotIndex] = transform(slot);
        this.subject.set(current.copy({ slots }));
        this.persist();
        this.syncNotification();
    }

    private updateEntry(slotIndex : number, transform : (entry : ExerciseState) => ExerciseState) : void
    {
        this.updateSlot(slotIndex, (slot) => slot.withEntry(slot.selectedIndex, transform(slot.active)));
    }

    private updateSet(slotIndex : number, setIndex : number, transform : (set : SetState) => SetState) : void
    {
        this.updateEntry(slotIndex, (entry) => entry.copy({ sets: entry.sets.map((set, index) => index === setIndex ? transform(set) : set) }));
    }

    // Rapid edits collapse into one write and writes never reorder: only the newest payload waiting behind an in-flight write is kept.
    private persist() : void
    {
        if (!this.sessionLoaded || this.sessionCleared)
        {
            return;
        }
        const current = this.subject.value;
        this.sessionStored = true;
        this.pendingPayload = SessionCodec.encode(this.routineId, current.slots, { startedAt: current.startedAt, clock: current.clock });
        if (this.writing == null)
        {
            this.writing = this.drainWrites().finally(() =>
            {
                this.writing = null;
            });
        }
    }

    private async drainWrites() : Promise<void>
    {
        while (this.pendingPayload != null)
        {
            const payload = this.pendingPayload;
            this.pendingPayload = null;
            if (this.sessionCleared)
            {
                return;
            }
            try
            {
                await this.deps.repository.saveSession(this.routineId, this.scheduleId, this.subject.value.date, payload);
            }
            catch (error)
            {
                console.warn('Saving the workout session failed', error);
            }
        }
    }

    // --- Exercise lifecycle ---

    selectOption(slotIndex : number, optionIndex : number) : void
    {
        const slot = this.subject.value.slots[slotIndex];
        if (slot == null || !slot.canSwitch || optionIndex < 0 || optionIndex >= slot.options.length || optionIndex === slot.selectedIndex)
        {
            return;
        }
        // Only the chosen option is ticked. A countdown left running on the one being put away would sit there with a stale deadline and complete its set the moment the user switched back.
        this.cancelCountdownsIn(slotIndex);
        this.clearRestFor(slotIndex);
        this.clearTimeCheckFor(slotIndex);
        const now = this.now();
        this.updateSlot(slotIndex, (current) =>
        {
            // The option being put away stops counting as in progress, and the one coming back picks its clock up again.
            const stopped = current.withClockRunning(false, now);
            const withEntry = stopped.entries.has(optionIndex) ? stopped : stopped.withEntry(optionIndex, this.buildEntry(stopped.options[optionIndex]));
            return withEntry.copy({ selectedIndex: optionIndex }).withClockRunning(true, now);
        });
    }

    // Each of these acts only from the status its button is shown in, so a repeated or late tap cannot reopen a logged exercise or discard one that is being saved. The exercises of a superset are trained together, so starting one starts every one of them that is still waiting: alternating between them needs all their sets on screen.
    beginExercise(slotIndex : number) : void
    {
        if (this.activeEntry(slotIndex)?.status !== 'PENDING')
        {
            return;
        }
        const now = this.now();
        for (const member of this.subject.value.blockOf(slotIndex))
        {
            if (this.activeEntry(member)?.status === 'PENDING')
            {
                this.updateEntry(member, (entry) => entry.copy({ status: 'ACTIVE', startedAt: entry.startedAt ?? now, clock: entry.clock.start(now) }));
            }
        }
    }

    skipExercise(slotIndex : number) : void
    {
        const status = this.activeEntry(slotIndex)?.status;
        if ((status !== 'PENDING' && status !== 'ACTIVE') || this.completions.has(slotIndex))
        {
            return;
        }
        this.cancelCountdownsIn(slotIndex);
        this.clearRestFor(slotIndex);
        this.clearTimeCheckFor(slotIndex);
        const now = this.now();
        this.updateEntry(slotIndex, (entry) => entry.copy({ status: 'SKIPPED', performed: null, clock: entry.clock.stop(now) }));
    }

    undoSkip(slotIndex : number) : void
    {
        if (this.activeEntry(slotIndex)?.status !== 'SKIPPED')
        {
            return;
        }
        this.updateEntry(slotIndex, (entry) => entry.copy({ status: 'PENDING', performed: null }));
    }

    setValueText(slotIndex : number, setIndex : number, text : string) : void
    {
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ valueText: text }));
    }

    setWeightText(slotIndex : number, setIndex : number, text : string) : void
    {
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ weightText: text }));
    }

    // "Done" on a set. A timed set is not logged straight away: it first asks how long it really went (see askActualTime).
    completeSet(slotIndex : number, setIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || entry.sets[setIndex] == null)
        {
            return;
        }
        if (entry.exercise.metric === ExerciseMetric.TIME)
        {
            this.askActualTime(slotIndex, setIndex);
            return;
        }
        this.logSet(slotIndex, setIndex, null);
    }

    // Marks the set done and starts the rest after it. actualSeconds is the time a timed set really went, null for every other kind. endedAt is when the set ended, which for a timed set is the tap on "Done" and not the answer to the question that followed.
    private logSet(slotIndex : number, setIndex : number, actualSeconds : number | null, endedAt : number = this.now()) : void
    {
        this.stopCountdownState(slotIndex, setIndex);
        this.markSetDone(slotIndex, setIndex, actualSeconds, endedAt);
        this.deps.cues.setDone();
        // A new set just finished, so any rest still counting from the previous one is stale.
        this.setState((state) => state.copy({ rest: null }));
        this.syncNotification();
        this.maybeStartRest(slotIndex, setIndex);
    }

    // A timed set's clock goes back to its full target once the set is logged, so undoing it later starts afresh.
    private markSetDone(slotIndex : number, setIndex : number, actualSeconds : number | null, endedAt : number) : void
    {
        this.updateEntry(slotIndex, (entry) =>
        {
            const others = entry.sets.filter((other, index) => index !== setIndex && other.completed).map((other) => other.completedAt);
            const timed = entry.exercise.metric === ExerciseMetric.TIME;
            return entry.copy({
                sets: entry.sets.map((set, index) => index !== setIndex ? set : set.copy({
                    completed: true,
                    skipped: false,
                    endTimeMillis: null,
                    prepEndMillis: null,
                    remainingSeconds: timed ? entry.targetSeconds(set) : set.remainingSeconds,
                    completedAt: WorkoutTiming.stampFor(set.completedAt, others, entry.finishedAt, endedAt),
                    actualSeconds
                }))
            });
        });
    }

    // "Edit" on a logged set. A timed set asks again how long it went; any other set goes back to its fields, keeping the time it was done at so a corrected number does not move it.
    editSet(slotIndex : number, setIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry?.exercise.metric === ExerciseMetric.TIME && entry.sets[setIndex]?.completed === true)
        {
            this.askActualTime(slotIndex, setIndex);
            return;
        }
        this.uncompleteSet(slotIndex, setIndex);
    }

    uncompleteSet(slotIndex : number, setIndex : number) : void
    {
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ completed: false }));
    }

    skipSet(slotIndex : number, setIndex : number) : void
    {
        this.stopCountdownState(slotIndex, setIndex);
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ skipped: true, completed: false, completedAt: null, actualSeconds: null }));
    }

    unskipSet(slotIndex : number, setIndex : number) : void
    {
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ skipped: false }));
    }

    // Typed per-side loads go through the total because each unit has its own bar weight, so plates never convert linearly.
    toggleWeightUnit(slotIndex : number) : void
    {
        this.updateEntry(slotIndex, (entry) =>
        {
            const from = entry.weightUnit;
            const to = from.other();
            const perSide = entry.entersPerSide;
            return entry.copy({
                weightUnit: to,
                sets: entry.sets.map((set) =>
                {
                    const typed = parseDoubleOrNull(set.weightText.trim());
                    if (typed == null)
                    {
                        return set;
                    }
                    const total = UnitConversion.convertWeight(perSide ? from.totalFromPerSide(typed) : typed, from, to);
                    return set.copy({ weightText: Formatters.number(perSide ? to.perSide(total) : total) });
                })
            });
        });
    }

    // Flips a barbell exercise between typing the total and typing the plates per side, rewriting anything already typed so the load on the bar stays the same. The choice becomes the default for future workouts.
    togglePerSideEntry(slotIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || !entry.exercise.barExercise)
        {
            return;
        }
        const enabled = !entry.perSideEntry;
        this.updateEntry(slotIndex, (current) =>
        {
            const unit = current.weightUnit;
            return current.copy({
                perSideEntry: enabled,
                sets: current.sets.map((set) =>
                {
                    const typed = parseDoubleOrNull(set.weightText.trim());
                    if (typed == null)
                    {
                        return set;
                    }
                    return set.copy({ weightText: Formatters.number(enabled ? unit.perSide(typed) : unit.totalFromPerSide(typed)) });
                })
            });
        });
        this.userSettings = this.userSettings.copy({ barWeightPerSide: enabled });
        this.background(this.deps.settings.setBarWeightPerSide(enabled));
    }

    toggleDistanceUnit(slotIndex : number) : void
    {
        this.updateEntry(slotIndex, (entry) =>
        {
            if (entry.exercise.metric !== ExerciseMetric.DISTANCE)
            {
                return entry;
            }
            const to = entry.distanceUnit.next();
            return entry.copy({
                distanceUnit: to,
                sets: entry.sets.map((set) =>
                {
                    const typed = parseDoubleOrNull(set.valueText.trim());
                    return typed == null ? set : set.copy({ valueText: Formatters.number(UnitConversion.convertDistance(typed, entry.distanceUnit, to)) });
                })
            });
        });
    }

    // Persists the chosen rest on the exercise and remembers it as the fallback for exercises without their own.
    setRestSeconds(slotIndex : number, seconds : number) : void
    {
        const safe = Math.max(seconds, 0);
        const entry = this.activeEntry(slotIndex);
        if (entry == null)
        {
            return;
        }
        this.updateEntry(slotIndex, (current) => current.copy({ restSeconds: safe }));
        this.userSettings = this.userSettings.copy({ lastRestSeconds: safe });
        this.background((async () =>
        {
            await this.deps.repository.updateExerciseRest(entry.exercise.id, safe);
            await this.deps.settings.setLastRestSeconds(safe);
        })());
    }

    // Changes a timed set's target duration; the next start begins fresh from it.
    setTargetSeconds(slotIndex : number, setIndex : number, seconds : number) : void
    {
        if (seconds <= 0)
        {
            return;
        }
        this.stopCountdownState(slotIndex, setIndex);
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ valueText: String(seconds), remainingSeconds: seconds }));
    }

    // --- Timed sets ---

    startCountdown(slotIndex : number, setIndex : number) : void
    {
        this.cancelAllCountdowns();
        const entry = this.activeEntry(slotIndex);
        const set = entry?.sets[setIndex];
        if (entry == null || set == null)
        {
            return;
        }
        // Starting a set ends the rest before it. Left running, the rest would finish mid-set with its own alert and take over the notification.
        this.clearRest();
        const target = entry.targetSeconds(set);
        // Resuming means the pause left time on the clock; anything else is a fresh start with a prep buffer.
        const resuming = set.remainingSeconds >= 1 && set.remainingSeconds < target;
        const remaining = resuming ? set.remainingSeconds : target;
        const now = this.now();
        const prepEnd = resuming ? null : now + PREP_MILLIS;
        const end = (prepEnd ?? now) + remaining * 1000;
        this.updateSet(slotIndex, setIndex, (current) => current.copy({ remainingSeconds: remaining, endTimeMillis: end, prepEndMillis: prepEnd }));
        this.deps.cues.tap();
        this.ensureTicker();
    }

    pauseCountdown(slotIndex : number, setIndex : number) : void
    {
        this.stopCountdownState(slotIndex, setIndex);
        this.deps.cues.tap();
    }

    private stopCountdownState(slotIndex : number, setIndex : number) : void
    {
        const set = this.activeEntry(slotIndex)?.sets[setIndex];
        if (set == null || !set.running)
        {
            return;
        }
        this.updateSet(slotIndex, setIndex, (current) =>
        {
            const end = current.endTimeMillis;
            if (end == null)
            {
                return current;
            }
            const remaining = current.prepEndMillis != null ? current.remainingSeconds : Math.max(Math.ceil((end - this.now()) / 1000), 0);
            return current.copy({ remainingSeconds: remaining, endTimeMillis: null, prepEndMillis: null });
        });
    }

    private cancelCountdownsIn(slotIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        entry?.sets.forEach((set, index) =>
        {
            if (set.running)
            {
                this.stopCountdownState(slotIndex, index);
            }
        });
    }

    private cancelAllCountdowns() : void
    {
        this.subject.value.slots.forEach((_, index) => this.cancelCountdownsIn(index));
    }

    // --- How long a timed set really went ---

    // Opens "How long did you go?" for a timed set, whose target is rarely exactly what was held. A countdown still running is stopped first, because asking means the set is over; the time it had run becomes the suggestion.
    askActualTime(slotIndex : number, setIndex : number) : void
    {
        this.stopCountdownState(slotIndex, setIndex);
        const entry = this.activeEntry(slotIndex);
        const set = entry?.sets[setIndex];
        if (entry == null || set == null)
        {
            return;
        }
        this.setState((state) => state.copy({ timeCheck: { slotIndex, setIndex, suggestedSeconds: entry.suggestedSeconds(set), askedAt: this.now() } }));
    }

    // The answer: the set is logged with this time. A set the countdown already finished only has its time corrected, since its rest is already running.
    confirmTimedSet(seconds : number) : void
    {
        const check = this.subject.value.timeCheck;
        if (check == null || seconds <= 0)
        {
            return;
        }
        this.setState((state) => state.copy({ timeCheck: null }));
        const set = this.activeEntry(check.slotIndex)?.sets[check.setIndex];
        if (set == null)
        {
            return;
        }
        if (set.completed)
        {
            this.updateSet(check.slotIndex, check.setIndex, (current) => current.copy({ actualSeconds: seconds }));
            return;
        }
        this.logSet(check.slotIndex, check.setIndex, seconds, check.askedAt);
    }

    // "Not done": the set was not performed after all. One the countdown had logged is put back, together with the rest that followed it.
    rejectTimedSet() : void
    {
        const check = this.subject.value.timeCheck;
        if (check == null)
        {
            return;
        }
        this.setState((state) => state.copy({ timeCheck: null }));
        if (this.activeEntry(check.slotIndex)?.sets[check.setIndex]?.completed !== true)
        {
            return;
        }
        this.clearRestFor(check.slotIndex);
        this.updateSet(check.slotIndex, check.setIndex, (set) => set.copy({ completed: false, completedAt: null, actualSeconds: null }));
    }

    // Closing the question without answering leaves the set as it is: a finished countdown stays logged at its target, and a set that was only asked about stays open.
    dismissTimeCheck() : void
    {
        if (this.subject.value.timeCheck != null)
        {
            this.setState((state) => state.copy({ timeCheck: null }));
        }
    }

    private clearTimeCheckFor(slotIndex : number) : void
    {
        if (this.subject.value.timeCheck?.slotIndex === slotIndex)
        {
            this.dismissTimeCheck();
        }
    }

    // --- Rest ---

    private maybeStartRest(slotIndex : number, setIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || !this.userSettings.autoStartRestTimer)
        {
            return;
        }
        const training = this.trainingTogether(slotIndex);
        if (training.length > 1)
        {
            this.maybeStartRoundRest(slotIndex, setIndex, training);
            return;
        }
        // No rest after the final set; the user is heading to the next exercise.
        if (entry.restSeconds <= 0 || entry.allSetsResolved)
        {
            return;
        }
        this.startRest(slotIndex);
    }

    // The exercises of this slot's superset that are in progress right now, as slot positions, the slot itself included. One that is finished, skipped or not begun takes no part in the rounds.
    private trainingTogether(slotIndex : number) : number[]
    {
        return this.subject.value.blockOf(slotIndex).filter((member) => member === slotIndex || this.activeEntry(member)?.status === 'ACTIVE');
    }

    // In a superset the exercises are done back to back and the rest comes once per round: after the set that leaves every exercise with this round's set behind it. An exercise with fewer sets than the others simply sits the later rounds out. The rest lasts as long as the longest one asked for by the exercises in the round, and there is none after the last round, when the user moves on.
    private maybeStartRoundRest(slotIndex : number, setIndex : number, training : readonly number[]) : void
    {
        const entries = training.map((member) => this.activeEntry(member)).filter((entry) : entry is ExerciseState => entry != null);
        const inRound = entries.filter((entry) => entry.sets[setIndex] != null);
        const roundDone = inRound.every((entry) => entry.sets[setIndex].resolved);
        const seconds = Math.max(0, ...inRound.map((entry) => entry.restSeconds));
        if (!roundDone || seconds <= 0 || entries.every((entry) => entry.allSetsResolved))
        {
            return;
        }
        this.startRest(slotIndex, seconds);
    }

    startRest(slotIndex : number, seconds : number | null = null) : void
    {
        const length = seconds ?? this.activeEntry(slotIndex)?.restSeconds ?? 0;
        if (length <= 0)
        {
            return;
        }
        const now = this.now();
        this.setState((state) => state.copy({
            rest: { slotIndex, targetSeconds: length, endTimeMillis: now + length * 1000, remainingSeconds: length }
        }));
        this.syncNotification();
        this.ensureTicker();
    }

    skipRest() : void
    {
        this.setState((state) => state.copy({ rest: null }));
        this.deps.cues.tap();
        this.syncNotification();
    }

    private clearRest() : void
    {
        if (this.subject.value.rest != null)
        {
            this.setState((state) => state.copy({ rest: null }));
            this.syncNotification();
        }
    }

    // A rest belongs to the exercise whose set started it. Once that exercise is finished, skipped or swapped for an alternative, a countdown to its next set means nothing.
    private clearRestFor(slotIndex : number) : void
    {
        if (this.subject.value.rest?.slotIndex === slotIndex)
        {
            this.clearRest();
        }
    }

    // --- Ticker ---

    private ensureTicker() : void
    {
        if (this.ticker != null || this.disposed)
        {
            return;
        }
        this.ticker = setInterval(() => this.runTick(), TICK_MILLIS);
    }

    private stopTicker() : void
    {
        if (this.ticker != null)
        {
            clearInterval(this.ticker);
            this.ticker = null;
        }
    }

    private runTick() : void
    {
        if (this.disposed)
        {
            return;
        }
        if (!this.tick())
        {
            this.stopTicker();
        }
        this.syncWake();
    }

    // Advances every running countdown from the wall clock. Returns false when nothing is left to tick.
    tick() : boolean
    {
        const now = this.now();
        let anyRunning = false;
        const current = this.subject.value;
        current.slots.forEach((slot, slotIndex) =>
        {
            slot.active.sets.forEach((set, setIndex) =>
            {
                const end = set.endTimeMillis;
                if (end == null)
                {
                    return;
                }
                anyRunning = true;
                if (set.prepEndMillis != null)
                {
                    if (now >= set.prepEndMillis)
                    {
                        this.updateSet(slotIndex, setIndex, (latest) => latest.copy({ prepEndMillis: null }));
                        this.deps.cues.go();
                        this.showCue(CueKind.GO);
                    }
                    return;
                }
                const remaining = Math.ceil((end - now) / 1000);
                if (remaining <= 0)
                {
                    this.finishTimedSet(slotIndex, setIndex);
                }
                else if (remaining !== set.remainingSeconds)
                {
                    this.updateSet(slotIndex, setIndex, (latest) => latest.copy({ remainingSeconds: remaining }));
                }
            });
        });
        // Read after the sets, not from the snapshot above: a timed set that just finished may have started a rest, and acting on the rest it replaced would clear the new one.
        const rest = this.subject.value.rest;
        if (rest != null)
        {
            anyRunning = true;
            const remaining = Math.ceil((rest.endTimeMillis - now) / 1000);
            if (remaining <= 0)
            {
                this.setState((state) => state.copy({ rest: null }));
                this.deps.cues.timerDone();
                this.showCue(CueKind.REST_DONE);
                this.deps.notifier.alertIfBackgrounded('Rest complete', 'Time for your next set');
                this.syncNotification();
            }
            else if (remaining !== rest.remainingSeconds)
            {
                this.setState((state) => state.rest == null ? state : state.copy({ rest: { ...state.rest, remainingSeconds: remaining } }));
            }
        }
        return anyRunning || this.subject.value.rest != null;
    }

    private finishTimedSet(slotIndex : number, setIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        const set = entry?.sets[setIndex];
        if (entry == null || set == null)
        {
            return;
        }
        // The set is logged at once with its full target, so the rest after it starts on time even with the phone face down. The question that opens lets the user say what they really did. It ended at its deadline, even when the tick that noticed came late because the app was asleep.
        const target = entry.targetSeconds(set);
        const now = this.now();
        const endedAt = Math.min(set.endTimeMillis ?? now, now);
        this.markSetDone(slotIndex, setIndex, target, endedAt);
        this.deps.cues.timerDone();
        this.deps.notifier.alertIfBackgrounded('Set complete', `${entry.exercise.name} · ${setLabel(entry.sets, setIndex).toLowerCase()} done`);
        this.setState((state) => state.copy({ timeCheck: { slotIndex, setIndex, suggestedSeconds: target, askedAt: endedAt } }));
        this.maybeStartRest(slotIndex, setIndex);
    }

    private showCue(kind : CueKind) : void
    {
        this.clearCueTimer();
        this.setState((state) => state.copy({ cue: kind }));
        this.cueTimer = setTimeout(() =>
        {
            this.cueTimer = null;
            this.setState((state) => state.cue === kind ? state.copy({ cue: null }) : state);
        }, kind === CueKind.GO ? 900 : 1800);
    }

    private clearCueTimer() : void
    {
        if (this.cueTimer != null)
        {
            clearTimeout(this.cueTimer);
            this.cueTimer = null;
        }
    }

    dismissCue() : void
    {
        this.clearCueTimer();
        this.setState((state) => state.copy({ cue: null }));
    }

    // --- Finishing ---

    finalizeExercise(slotIndex : number) : Promise<void>
    {
        return this.completion(slotIndex).catch((error : unknown) =>
        {
            console.warn('Completing the exercise failed', error);
            this.report('This exercise could not be saved. Try again.');
        });
    }

    // One completion per slot at a time: a second request joins the one already running. That lets "Finish workout" wait for a "Complete exercise" that is still being saved instead of counting its exercise as unfinished. endedAt closes the exercise at an earlier moment than now, for a workout that is being marked done late.
    private completion(slotIndex : number, endedAt : number | null = null) : Promise<void>
    {
        const running = this.completions.get(slotIndex);
        if (running != null)
        {
            return running;
        }
        const work = this.finalizeExerciseNow(slotIndex, endedAt).finally(() => this.completions.delete(slotIndex));
        this.completions.set(slotIndex, work);
        return work;
    }

    private async finalizeExerciseNow(slotIndex : number, endedAt : number | null) : Promise<void>
    {
        this.cancelCountdownsIn(slotIndex);
        this.clearTimeCheckFor(slotIndex);
        const slot = this.subject.value.slots[slotIndex];
        if (slot == null)
        {
            return;
        }
        const entry = slot.active;
        if (entry.status === 'COMPLETED' || entry.status === 'SKIPPED')
        {
            return;
        }
        const results = entry.sets.map((set) =>
        {
            const performed = set.completed && !set.skipped;
            return new ExerciseSet(entry.resolveValue(set), entry.resolveWeight(set), '', !performed, performed ? set.completedAt : null, set.warmup);
        });
        const performed = results.filter((set) => !set.skipped);
        // The exercise's clock stops at the tap, not when the save finishes, and only once the save has worked: a failed save leaves the exercise in progress.
        const now = endedAt ?? this.now();
        const finishedAt = WorkoutTiming.completionTime(entry.finishedAt, results.map((set) => set.completedAt), now);
        const durationSeconds = this.clockReading(entry.clock, entry.startedAt, endedAt, now);
        const progressEntryId = performed.length > 0 ? await this.deps.repository.recordExerciseResult(this.resultFor(slot, entry, slotIndex, results, finishedAt, durationSeconds)) : null;
        this.clearRestFor(slotIndex);
        this.updateEntry(slotIndex, (current) => current.copy({
            status: performed.length === 0 ? 'SKIPPED' : 'COMPLETED',
            performed: results,
            progressEntryId,
            // An exercise closed at an earlier moment shows the length that was stored for it, not what its clock went on to reach.
            clock: endedAt == null || durationSeconds == null ? current.clock.stop(now) : new WorkoutTiming.Stopwatch(durationSeconds * 1000, null),
            finishedAt: performed.length === 0 ? current.finishedAt : finishedAt
        }));
    }

    // How long a clock ran, in seconds: what it reads now, or what it had reached by endedAt when the workout is being closed at that earlier moment. Null for something resumed from a session saved before workouts were timed, which has no start, so its length is unknown rather than short.
    private clockReading(clock : WorkoutTiming.Stopwatch, startedAt : number | null, endedAt : number | null, now : number) : number | null
    {
        if (startedAt == null)
        {
            return null;
        }
        return endedAt == null ? clock.totalSeconds(now) : WorkoutTiming.readingAt(clock, startedAt, endedAt);
    }

    // What completing the exercise stores: the logged session with its times, the performed sets carried forward as the exercise's next defaults, and the chosen option of a slot with alternatives. The repository writes all three in one transaction, so a failure leaves nothing behind for a retry to log twice.
    private resultFor(slot : SlotState, entry : ExerciseState, slotIndex : number, results : readonly ExerciseSet[], finishedAt : number, durationSeconds : number | null) : ExerciseResult
    {
        const exercise = entry.exercise;
        const inputs = entry.sets.map((set, index) =>
        {
            const result = results[index];
            return {
                skipped: result.skipped,
                defaultValue: set.defaultValue,
                defaultDistanceUnit: exercise.distanceUnit,
                defaultWeight: set.defaultWeight,
                defaultWeightUnit: exercise.weightUnit,
                note: set.note,
                performedValue: result.skipped ? null : result.value,
                performedWeight: result.skipped ? null : result.weight,
                warmup: set.warmup
            };
        });
        return {
            entry: new ProgressEntry({
                exerciseId: exercise.id,
                routineId: this.routineId,
                scheduleId: this.scheduleId,
                date: this.subject.value.date,
                completedAt: finishedAt,
                metric: exercise.metric,
                weightUnit: entry.weightUnit,
                distanceUnit: entry.distanceUnit,
                sets: results,
                startedAt: entry.startedAt,
                durationSeconds
            }),
            defaults: PostWorkoutDefaults.build(exercise.metric, inputs, entry.distanceUnit, entry.weightUnit),
            rememberSlot: this.userSettings.rememberAlternativeChoice && slot.hasAlternatives ? slotIndex : null
        };
    }

    // Undoes "Complete exercise": the progress row is removed and the defaults that finalising overwrote are put back, while the typed sets stay so only the mistake needs fixing. If storage refuses, the exercise goes back to completed, because its session is still logged.
    reopenExercise(slotIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || entry.status !== 'COMPLETED')
        {
            return;
        }
        const now = this.now();
        this.updateEntry(slotIndex, (current) => current.copy({ status: 'ACTIVE', performed: null, progressEntryId: null, clock: current.clock.start(now) }));
        this.deps.repository.revertExerciseResult(entry.progressEntryId, entry.exercise).catch((error : unknown) =>
        {
            console.warn('Reopening the exercise failed', error);
            this.updateEntry(slotIndex, (current) => current.status === 'ACTIVE' && current.progressEntryId == null
                ? current.copy({ status: 'COMPLETED', performed: entry.performed, progressEntryId: entry.progressEntryId, clock: entry.clock })
                : current);
            this.report('This exercise could not be reopened. Try again.');
        });
    }

    // The "Finish workout" button. A workout whose last set was done a good while ago was probably over then and is only being marked done now, so the user is asked which of the two it ended at; any other workout finishes straight away.
    requestFinish() : void
    {
        const current = this.subject.value;
        if (current.finishing || current.finished || current.routine == null)
        {
            return;
        }
        const lastSetAt = this.lastSetAt();
        if (lastSetAt != null && this.now() - lastSetAt >= LATE_FINISH_MILLIS)
        {
            this.setState((state) => state.copy({ finishCheck: { lastSetAt } }));
            return;
        }
        this.background(this.finishWorkout());
    }

    // The answer to "When did you finish?": at the last set, or now.
    answerFinishCheck(atLastSet : boolean) : void
    {
        const check = this.subject.value.finishCheck;
        if (check == null)
        {
            return;
        }
        this.setState((state) => state.copy({ finishCheck: null }));
        this.background(this.finishWorkout(atLastSet ? check.lastSetAt : null));
    }

    // Closing the question without answering leaves the workout open.
    dismissFinishCheck() : void
    {
        if (this.subject.value.finishCheck != null)
        {
            this.setState((state) => state.copy({ finishCheck: null }));
        }
    }

    // When the latest set of this workout was marked done, or null when none carries a time. Sets of a skipped exercise do not count: they are not logged.
    private lastSetAt() : number | null
    {
        const times = this.subject.value.slots
            .map((slot) => slot.active)
            .filter((entry) => entry.status === 'ACTIVE' || entry.status === 'COMPLETED')
            .flatMap((entry) => entry.sets.filter((set) => set.completed).map((set) => set.completedAt))
            .filter((time) : time is number => time != null);
        return times.length === 0 ? null : Math.max(...times);
    }

    // Finishes the whole routine: open exercises with logged sets are recorded, untouched ones count as skipped. It runs once at a time, and a failure leaves the workout open with a message so nothing is lost and it can be tried again. endedAt is when the workout really ended if that was before now: the clocks are read as of then, so the time since is not counted.
    async finishWorkout(endedAt : number | null = null) : Promise<void>
    {
        const before = this.subject.value;
        if (before.finishing || before.finished || before.routine == null)
        {
            return;
        }
        this.setState((state) => state.copy({ finishing: true, finishCheck: null, error: null }));
        try
        {
            await this.finishNow(before.routine.name, endedAt);
        }
        catch (error)
        {
            console.warn('Finishing the workout failed', error);
            this.setState((state) => state.copy({ finishing: false, error: 'The workout could not be saved. Try again.' }));
        }
    }

    private async finishNow(routineName : string, endedAt : number | null) : Promise<void>
    {
        // Completions still being saved from "Complete exercise" settle first so their exercises are counted.
        await Promise.all([...this.completions.values()]);
        const now = this.now();
        // An end before the start or after this moment makes no sense, whatever was asked for.
        const end = endedAt == null ? null : Math.min(Math.max(endedAt, this.subject.value.startedAt ?? endedAt), now);
        for (let index = 0; index < this.subject.value.slots.length; index++)
        {
            const status = this.subject.value.slots[index].active.status;
            if (status === 'ACTIVE')
            {
                await this.completion(index, end);
            }
            else if (status === 'PENDING')
            {
                this.updateEntry(index, (entry) => entry.copy({ status: 'SKIPPED' }));
            }
        }
        const finalState = this.subject.value;
        const completed = finalState.completedCount;
        let status = CompletionStatus.SKIPPED;
        if (completed === finalState.slots.length)
        {
            status = CompletionStatus.COMPLETED;
        }
        else if (completed > 0)
        {
            status = CompletionStatus.PARTIAL;
        }
        // The workout stops here: the day's outcome records when it began and what the clock at the top had reached by its end.
        const times = { startedAt: finalState.startedAt, durationSeconds: this.clockReading(finalState.clock, finalState.startedAt, end, now) };
        await this.deps.repository.recordCompletion(finalState.date, this.scheduleId, this.routineId, routineName, status, times, end);
        await this.discardSession(finalState.date);
        this.stopTicker();
        this.deps.timerHost.cancelWake();
        this.scheduledWake = null;
        this.deps.notifier.stop();
        // A workout closed at an earlier moment shows the length that was stored for it, not what its clock went on to reach.
        const stopped = end == null || times.durationSeconds == null ? finalState.clock.stop(now) : new WorkoutTiming.Stopwatch(times.durationSeconds * 1000, null);
        this.setState((state) => state.copy({ rest: null, timeCheck: null, finishing: false, finished: true, clock: stopped }));
    }

    // Session writes stop before the row is deleted so a late one cannot bring it back; if the delete fails they resume, because the workout stays open.
    private async discardSession(date : LocalDate) : Promise<void>
    {
        this.sessionCleared = true;
        try
        {
            await this.whenIdle();
            await this.deps.repository.clearSession(this.routineId, date);
        }
        catch (error)
        {
            this.sessionCleared = false;
            throw error;
        }
    }

    private report(message : string) : void
    {
        this.setState((state) => state.copy({ error: message }));
    }

    dismissError() : void
    {
        this.setState((state) => state.copy({ error: null }));
    }

    private background(work : Promise<void>) : void
    {
        work.catch((error : unknown) => console.warn('Workout background update failed', error));
    }
}
