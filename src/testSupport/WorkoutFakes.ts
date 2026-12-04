import { Unsubscribe } from '../data/Observable';
import { TimerNotification, WorkoutCuesPort, WorkoutNotifierPort, WorkoutTimerHost } from '../ui/workout/WorkoutPorts';

/*
 * FakeCues
 * Records which feedback cues fired.
 */
export class FakeCues implements WorkoutCuesPort
{
    soundEnabled : boolean = true;
    hapticEnabled : boolean = true;
    readonly calls : string[] = [];

    tap() : void
    {
        this.calls.push('tap');
    }

    setDone() : void
    {
        this.calls.push('setDone');
    }

    go() : void
    {
        this.calls.push('go');
    }

    timerDone() : void
    {
        this.calls.push('timerDone');
    }
}

/*
 * FakeNotifier
 * Records notification traffic and lets tests decide whether the app is visible.
 */
export class FakeNotifier implements WorkoutNotifierPort
{
    started : string | null = null;
    stopped : boolean = false;
    visible : boolean = true;
    readonly updates : TimerNotification[] = [];
    readonly alerts : { title : string; body : string }[] = [];

    start(routineName : string) : void
    {
        this.started = routineName;
        this.stopped = false;
    }

    update(notification : TimerNotification) : void
    {
        this.updates.push(notification);
    }

    alertIfBackgrounded(title : string, body : string) : void
    {
        if (!this.visible)
        {
            this.alerts.push({ title, body });
        }
    }

    stop() : void
    {
        this.stopped = true;
    }

    get last() : TimerNotification | undefined
    {
        return this.updates[this.updates.length - 1];
    }
}

/*
 * FakeTimerHost
 * Captures scheduled native wakes and lets tests fire them or the notification's Skip action.
 */
export class FakeTimerHost implements WorkoutTimerHost
{
    wakeAt : number | null = null;
    private readonly wakeListeners : Set<() => void> = new Set();
    private readonly skipListeners : Set<() => void> = new Set();

    scheduleWake(atMillis : number) : void
    {
        this.wakeAt = atMillis;
    }

    cancelWake() : void
    {
        this.wakeAt = null;
    }

    onWake(listener : () => void) : Unsubscribe
    {
        this.wakeListeners.add(listener);
        return () => this.wakeListeners.delete(listener);
    }

    onSkipRest(listener : () => void) : Unsubscribe
    {
        this.skipListeners.add(listener);
        return () => this.skipListeners.delete(listener);
    }

    fireWake() : void
    {
        this.wakeAt = null;
        this.wakeListeners.forEach((listener) => listener());
    }

    fireSkipRest() : void
    {
        this.skipListeners.forEach((listener) => listener());
    }
}
