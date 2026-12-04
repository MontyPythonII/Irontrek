package io.github.montypythonii.irontrek.nativemodule

import android.media.AudioManager
import android.media.ToneGenerator
import java.util.concurrent.Executors

/*
 * TonePlayer
 * Plays short system tones for workout cues so no audio assets are needed. Each tone gets its own generator on a worker thread and is released after it finishes; failures stay silent because audio is a nicety that must never interrupt a workout.
 */
object TonePlayer
{
    private const val VOLUME = 85
    private val executor = Executors.newSingleThreadExecutor()

    fun play(kind : String, durationMillis : Int)
    {
        val tone = when (kind)
        {
            "ack" -> ToneGenerator.TONE_PROP_ACK
            "beep2" -> ToneGenerator.TONE_PROP_BEEP2
            "alarm" -> ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD
            else -> return
        }
        executor.execute {
            var generator : ToneGenerator? = null
            try
            {
                generator = ToneGenerator(AudioManager.STREAM_NOTIFICATION, VOLUME)
                generator.startTone(tone, durationMillis)
                Thread.sleep(durationMillis.toLong() + 100)
            }
            catch (e : Exception)
            {
                // Audio can be unavailable on some devices; silence is acceptable.
            }
            finally
            {
                runCatching { generator?.release() }
            }
        }
    }
}
