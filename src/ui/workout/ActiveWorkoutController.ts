import * as Formatters from '../../domain/logic/Formatters';
import { parseDoubleOrNull, roundToInt } from '../../domain/logic/NumberFormat';
import * as PostWorkoutDefaults from '../../domain/logic/PostWorkoutDefaults';
import * as UnitConversion from '../../domain/logic/UnitConversion';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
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
 * Runs a workout session: exercise choices per slot, per-set logging, wall-clock countdowns for timed sets and rest, immediate persistence of each exercise's results, and a resumable session row so leaving the screen loses nothing. A 250 ms ticker drives the visible countdowns while a native wake at the next deadline keeps rest and timed sets finishing on time when the app is in the background.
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
        this.disposed = true;
        this.stopTicker();
        this.clearCueTimer();
        this.deps.timerHost.cancelWake();
        this.subscriptions.forEach((unsubscribe) => unsubscribe());
        this.deps.notifier.stop();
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
        this.sessionLoaded = true;
        this.setState((state) => state.copy({
            loading: false,
            routine,
            date,
            slots,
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
                remainingSeconds: Math.max(roundToInt(set.value), 1)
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
        this.pendingPayload = SessionCodec.encode(this.routineId, this.subject.value.slots);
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
        this.updateSlot(slotIndex, (current) =>
        {
            const withEntry = current.entries.has(optionIndex) ? current : current.withEntry(optionIndex, this.buildEntry(current.options[optionIndex]));
            return withEntry.copy({ selectedIndex: optionIndex });
        });
    }

    // Each of these acts only from the status its button is shown in, so a repeated or late tap cannot reopen a logged exercise or discard one that is being saved.
    beginExercise(slotIndex : number) : void
    {
        if (this.activeEntry(slotIndex)?.status !== 'PENDING')
        {
            return;
        }
        this.updateEntry(slotIndex, (entry) => entry.copy({ status: 'ACTIVE' }));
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
        this.updateEntry(slotIndex, (entry) => entry.copy({ status: 'SKIPPED', performed: null }));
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

    completeSet(slotIndex : number, setIndex : number) : void
    {
        const set = this.activeEntry(slotIndex)?.sets[setIndex];
        if (set == null)
        {
            return;
        }
        if (set.running)
        {
            this.stopCountdownState(slotIndex, setIndex);
        }
        this.updateSet(slotIndex, setIndex, (current) => current.copy({ completed: true, skipped: false, endTimeMillis: null, prepEndMillis: null }));
        this.deps.cues.setDone();
        // A new set just finished, so any rest still counting from the previous one is stale.
        this.setState((state) => state.copy({ rest: null }));
        this.syncNotification();
        this.maybeStartRest(slotIndex);
    }

    uncompleteSet(slotIndex : number, setIndex : number) : void
    {
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ completed: false }));
    }

    skipSet(slotIndex : number, setIndex : number) : void
    {
        this.stopCountdownState(slotIndex, setIndex);
        this.updateSet(slotIndex, setIndex, (set) => set.copy({ skipped: true, completed: false }));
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

    // --- Rest ---

    private maybeStartRest(slotIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || !this.userSettings.autoStartRestTimer || entry.restSeconds <= 0)
        {
            return;
        }
        // No rest after the final set; the user is heading to the next exercise.
        if (entry.allSetsResolved)
        {
            return;
        }
        this.startRest(slotIndex);
    }

    startRest(slotIndex : number) : void
    {
        const entry = this.activeEntry(slotIndex);
        if (entry == null || entry.restSeconds <= 0)
        {
            return;
        }
        const now = this.now();
        this.setState((state) => state.copy({
            rest: { slotIndex, targetSeconds: entry.restSeconds, endTimeMillis: now + entry.restSeconds * 1000, remainingSeconds: entry.restSeconds }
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
        const target = entry.targetSeconds(set);
        this.updateSet(slotIndex, setIndex, (current) => current.copy({ completed: true, skipped: false, endTimeMillis: null, prepEndMillis: null, remainingSeconds: target }));
        this.deps.cues.timerDone();
        this.showCue(CueKind.TIMED_SET_DONE);
        this.deps.notifier.alertIfBackgrounded('Set complete', `${entry.exercise.name} · set ${setIndex + 1} done`);
        this.maybeStartRest(slotIndex);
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

    // One completion per slot at a time: a second request joins the one already running. That lets "Finish workout" wait for a "Complete exercise" that is still being saved instead of counting its exercise as unfinished.
    private completion(slotIndex : number) : Promise<void>
    {
        const running = this.completions.get(slotIndex);
        if (running != null)
        {
            return running;
        }
        const work = this.finalizeExerciseNow(slotIndex).finally(() => this.completions.delete(slotIndex));
        this.completions.set(slotIndex, work);
        return work;
    }

    private async finalizeExerciseNow(slotIndex : number) : Promise<void>
    {
        this.cancelCountdownsIn(slotIndex);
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
            return new ExerciseSet(entry.resolveValue(set), entry.resolveWeight(set), '', !performed);
        });
        const performed = results.filter((set) => !set.skipped);
        const progressEntryId = performed.length > 0 ? await this.deps.repository.recordExerciseResult(this.resultFor(slot, entry, slotIndex, results)) : null;
        this.clearRestFor(slotIndex);
        this.updateEntry(slotIndex, (current) => current.copy({
            status: performed.length === 0 ? 'SKIPPED' : 'COMPLETED',
            performed: results,
            progressEntryId
        }));
    }

    // What completing the exercise stores: the logged session, the performed sets carried forward as the exercise's next defaults, and the chosen option of a slot with alternatives. The repository writes all three in one transaction, so a failure leaves nothing behind for a retry to log twice.
    private resultFor(slot : SlotState, entry : ExerciseState, slotIndex : number, results : readonly ExerciseSet[]) : ExerciseResult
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
                performedWeight: result.skipped ? null : result.weight
            };
        });
        return {
            entry: new ProgressEntry({
                exerciseId: exercise.id,
                routineId: this.routineId,
                scheduleId: this.scheduleId,
                date: this.subject.value.date,
                completedAt: this.now(),
                metric: exercise.metric,
                weightUnit: entry.weightUnit,
                distanceUnit: entry.distanceUnit,
                sets: results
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
        this.updateEntry(slotIndex, (current) => current.copy({ status: 'ACTIVE', performed: null, progressEntryId: null }));
        this.deps.repository.revertExerciseResult(entry.progressEntryId, entry.exercise).catch((error : unknown) =>
        {
            console.warn('Reopening the exercise failed', error);
            this.updateEntry(slotIndex, (current) => current.status === 'ACTIVE' && current.progressEntryId == null
                ? current.copy({ status: 'COMPLETED', performed: entry.performed, progressEntryId: entry.progressEntryId })
                : current);
            this.report('This exercise could not be reopened. Try again.');
        });
    }

    // Finishes the whole routine: open exercises with logged sets are recorded, untouched ones count as skipped. It runs once at a time, and a failure leaves the workout open with a message so nothing is lost and it can be tried again.
    async finishWorkout() : Promise<void>
    {
        const before = this.subject.value;
        if (before.finishing || before.finished || before.routine == null)
        {
            return;
        }
        this.setState((state) => state.copy({ finishing: true, error: null }));
        try
        {
            await this.finishNow(before.routine.name);
        }
        catch (error)
        {
            console.warn('Finishing the workout failed', error);
            this.setState((state) => state.copy({ finishing: false, error: 'The workout could not be saved. Try again.' }));
        }
    }

    private async finishNow(routineName : string) : Promise<void>
    {
        // Completions still being saved from "Complete exercise" settle first so their exercises are counted.
        await Promise.all([...this.completions.values()]);
        for (let index = 0; index < this.subject.value.slots.length; index++)
        {
            const status = this.subject.value.slots[index].active.status;
            if (status === 'ACTIVE')
            {
                await this.completion(index);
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
        await this.deps.repository.recordCompletion(finalState.date, this.scheduleId, this.routineId, routineName, status);
        await this.discardSession(finalState.date);
        this.stopTicker();
        this.deps.timerHost.cancelWake();
        this.scheduledWake = null;
        this.deps.notifier.stop();
        this.setState((state) => state.copy({ rest: null, finishing: false, finished: true }));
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
