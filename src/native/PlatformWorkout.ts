import { AppState, Vibration } from 'react-native';
import { Unsubscribe } from '../data/Observable';
import { TimerNotification, WorkoutCuesPort, WorkoutNotifierPort, WorkoutTimerHost } from '../ui/workout/WorkoutPorts';
import { IronTrekNative, ToneKind } from './IronTrekNative';

/*
 * WorkoutCues
 * Sound and vibration feedback for timer events. Uses system tones so no audio assets are needed, and strong vibration patterns that can be felt mid-set. Every call is best-effort: a device without a vibrator or audio simply stays quiet.
 */
export class WorkoutCues implements WorkoutCuesPort
{
    soundEnabled : boolean = true;
    hapticEnabled : boolean = true;

    // Short confirmation for a button press such as starting or pausing a countdown.
    tap() : void
    {
        this.vibrate([0, 60]);
    }

    setDone() : void
    {
        this.vibrate([0, 120]);
        this.tone('ack', 150);
    }

    // "3, 2, 1, go" hand-off at the end of the prep buffer.
    go() : void
    {
        this.vibrate([0, 150, 80, 150]);
        this.tone('beep2', 300);
    }

    // Rest or timed set finished: a patterned burst that is hard to miss.
    timerDone() : void
    {
        this.vibrate([0, 250, 120, 250, 120, 600]);
        this.tone('alarm', 600);
    }

    private vibrate(pattern : number[]) : void
    {
        if (!this.hapticEnabled)
        {
            return;
        }
        try
        {
            Vibration.vibrate(pattern);
        }
        catch
        {
            // Vibration is a nicety; never let it interrupt a workout.
        }
    }

    private tone(kind : ToneKind, durationMillis : number) : void
    {
        if (!this.soundEnabled)
        {
            return;
        }
        try
        {
            IronTrekNative?.playTone(kind, durationMillis);
        }
        catch
        {
            // Audio can be unavailable on some devices; silence is acceptable.
        }
    }
}

/*
 * WorkoutNotifier
 * Thin client for the native workout notification. It deduplicates updates so typing in a field never touches the service, and only raises alerts when the app is not visible.
 */
export class WorkoutNotifier implements WorkoutNotifierPort
{
    private started : boolean = false;
    private lastSent : TimerNotification | null = null;

    start(routineName : string) : void
    {
        this.started = true;
        this.lastSent = null;
        this.update({ title: `${routineName} in progress`, body: 'Workout open', endTimeMillis: null, showSkip: false });
    }

    update(notification : TimerNotification) : void
    {
        if (!this.started || sameNotification(notification, this.lastSent))
        {
            return;
        }
        this.lastSent = notification;
        try
        {
            IronTrekNative?.updateWorkoutNotification(notification.title, notification.body, notification.endTimeMillis ?? 0, notification.showSkip);
        }
        catch (error)
        {
            console.warn('Workout notification update failed', error);
        }
    }

    // Alerts only matter when the user cannot see the screen; the in-app cue covers the foreground case.
    alertIfBackgrounded(title : string, body : string) : void
    {
        if (!this.started || AppState.currentState === 'active')
        {
            return;
        }
        try
        {
            IronTrekNative?.alertWorkout(title, body);
        }
        catch (error)
        {
            console.warn('Workout alert failed', error);
        }
    }

    stop() : void
    {
        if (!this.started)
        {
            return;
        }
        this.started = false;
        this.lastSent = null;
        try
        {
            IronTrekNative?.stopWorkoutNotification();
        }
        catch (error)
        {
            console.warn('Stopping the workout notification failed', error);
        }
    }
}

function sameNotification(a : TimerNotification, b : TimerNotification | null) : boolean
{
    return b != null && a.title === b.title && a.body === b.body && a.endTimeMillis === b.endTimeMillis && a.showSkip === b.showSkip;
}

/*
 * NativeTimerHost
 * Arms the native wake-up for the workout's next deadline and relays the notification's Skip action.
 */
export class NativeTimerHost implements WorkoutTimerHost
{
    scheduleWake(atMillis : number) : void
    {
        IronTrekNative?.scheduleWake(atMillis);
    }

    cancelWake() : void
    {
        IronTrekNative?.cancelWake();
    }

    onWake(listener : () => void) : Unsubscribe
    {
        const subscription = IronTrekNative?.addListener('onWake', listener);
        return () => subscription?.remove();
    }

    onSkipRest(listener : () => void) : Unsubscribe
    {
        const subscription = IronTrekNative?.addListener('onSkipRest', listener);
        return () => subscription?.remove();
    }
}
