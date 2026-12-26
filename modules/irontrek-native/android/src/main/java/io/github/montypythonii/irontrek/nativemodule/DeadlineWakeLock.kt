package io.github.montypythonii.irontrek.nativemodule

import android.content.Context
import android.os.PowerManager

/*
 * DeadlineWakeLock
 * Keeps the CPU awake until a workout deadline has been handled. The wake-up that ends a countdown is a main-looper callback, and that clock stops while the device sleeps: the foreground service keeps the process alive, not the CPU running, so with the screen off "Rest complete" could sound minutes late. The lock is partial (the screen stays off) and always has a timeout, so it can never outlive the workout. It is held a little past the deadline to give JavaScript time to play the cue and arm the next deadline.
 */
internal class DeadlineWakeLock(context : Context)
{
    private val lock : PowerManager.WakeLock? = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)
        ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, TAG)
        ?.apply { setReferenceCounted(false) }

    // Replaces any earlier hold: the lock is not reference counted, so acquiring again only moves its timeout.
    fun holdUntil(atMillis : Long)
    {
        val remaining = (atMillis - System.currentTimeMillis()).coerceAtLeast(0L)
        runCatching { lock?.acquire((remaining + HANDLING_MARGIN_MILLIS).coerceAtMost(MAX_HOLD_MILLIS)) }
    }

    fun release()
    {
        runCatching { if (lock?.isHeld == true) lock.release() }
    }

    private companion object
    {
        const val TAG = "irontrek:workoutDeadline"
        const val HANDLING_MARGIN_MILLIS = 10_000L

        // Longer than any realistic rest or timed set. Past it the device may sleep again and the cue can be late, which beats holding the CPU awake for a forgotten timer.
        const val MAX_HOLD_MILLIS = 3L * 60L * 60L * 1000L
    }
}
