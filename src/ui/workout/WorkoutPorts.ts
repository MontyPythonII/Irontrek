import { Unsubscribe } from '../../data/Observable';

// What the ongoing workout notification should show right now.
export interface TimerNotification
{
    readonly title : string;
    readonly body : string;
    readonly endTimeMillis : number | null;
    readonly showSkip : boolean;
}

// Sound and vibration feedback for timer events.
export interface WorkoutCuesPort
{
    soundEnabled : boolean;
    hapticEnabled : boolean;
    tap() : void;
    setDone() : void;
    go() : void;
    timerDone() : void;
}

// The ongoing notification (Android foreground service, iOS local notifications) that mirrors the workout's timers.
export interface WorkoutNotifierPort
{
    start(routineName : string) : void;
    update(notification : TimerNotification) : void;
    alertIfBackgrounded(title : string, body : string) : void;
    stop() : void;
}

// Native timing hooks: JS timers stop while the app is backgrounded, so the platform wakes the workout at its next deadline and relays the notification's Skip action.
export interface WorkoutTimerHost
{
    scheduleWake(atMillis : number) : void;
    cancelWake() : void;
    onWake(listener : () => void) : Unsubscribe;
    onSkipRest(listener : () => void) : Unsubscribe;
}
