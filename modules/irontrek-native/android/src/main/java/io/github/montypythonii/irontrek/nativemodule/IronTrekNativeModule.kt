package io.github.montypythonii.irontrek.nativemodule

import android.app.Activity
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/*
 * IronTrekNativeModule
 * The platform services the React Native app needs beyond Expo's libraries: the workout foreground service and its alerts, a wake-up at the next timer deadline (JavaScript timers stop while the activity is paused), system tones, text shared into the app, Material You palettes, and saving a backup through the system "create document" picker.
 */
class IronTrekNativeModule : Module()
{
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingWake : Runnable? = null
    private var pendingDocument : PendingDocument? = null
    private var initialIntentConsumed = false

    private val context : Context
        get() = requireNotNull(appContext.reactContext) { "React context is not available" }.applicationContext

    override fun definition() = ModuleDefinition {
        Name("IronTrekNative")

        Events(EVENT_WAKE, EVENT_SKIP_REST, EVENT_SHARED_TEXT)

        OnCreate {
            WorkoutTimerService.skipRestListener = { sendEvent(EVENT_SKIP_REST, mapOf<String, Any?>()) }
        }

        OnDestroy {
            WorkoutTimerService.skipRestListener = null
            cancelPendingWake()
        }

        Function("updateWorkoutNotification") { title : String, body : String, endTimeMillis : Double, showSkip : Boolean ->
            runCatching { WorkoutTimerService.update(context, title, body, endTimeMillis.toLong().takeIf { it > 0L }, showSkip) }
            Unit
        }

        Function("alertWorkout") { title : String, body : String ->
            runCatching { WorkoutTimerService.alert(context, title, body) }
            Unit
        }

        Function("stopWorkoutNotification") {
            runCatching { WorkoutTimerService.stop(context) }
            Unit
        }

        // A main-looper callback keeps firing while the activity is paused, unlike JavaScript timers.
        Function("scheduleWake") { atMillis : Double ->
            cancelPendingWake()
            val delay = (atMillis.toLong() - System.currentTimeMillis()).coerceAtLeast(0L)
            val runnable = Runnable {
                pendingWake = null
                sendEvent(EVENT_WAKE, mapOf<String, Any?>())
            }
            pendingWake = runnable
            mainHandler.postDelayed(runnable, delay)
            Unit
        }

        Function("cancelWake") {
            cancelPendingWake()
            Unit
        }

        Function("playTone") { kind : String, durationMillis : Int ->
            TonePlayer.play(kind, durationMillis)
            Unit
        }

        Function("areNotificationsEnabled") {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }

        // Opens this app's notification settings so the user can re-enable alerts they turned off.
        Function("openNotificationSettings") {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            (appContext.currentActivity ?: context).startActivity(intent)
        }

        // Text shared to the app before JavaScript was ready; read once so a later resume does not re-import it.
        Function("consumeInitialSharedText") {
            if (initialIntentConsumed) return@Function null
            initialIntentConsumed = true
            sharedText(appContext.currentActivity?.intent)
        }

        Function("getDynamicPalette") {
            DynamicPalette.read(context)
        }

        // Android 12+ draws the splash screen before any app code runs, using the night mode the system stores for this app, so the in-app theme choice is persisted there for the next launch. Older versions can only follow the system setting.
        Function("setAppNightMode") { mode : String ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            {
                val nightMode = when (mode)
                {
                    "dark" -> UiModeManager.MODE_NIGHT_YES
                    "light" -> UiModeManager.MODE_NIGHT_NO
                    else -> UiModeManager.MODE_NIGHT_AUTO
                }
                runCatching { context.getSystemService(UiModeManager::class.java)?.setApplicationNightMode(nightMode) }
            }
            Unit
        }

        AsyncFunction("saveDocument") { fileName : String, mimeType : String, content : String, promise : Promise ->
            val activity = appContext.currentActivity
            if (activity == null)
            {
                promise.resolve(false)
                return@AsyncFunction
            }
            pendingDocument?.promise?.resolve(false)
            pendingDocument = PendingDocument(content, promise)
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mimeType)
                .putExtra(Intent.EXTRA_TITLE, fileName)
            activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
        }

        OnActivityResult { activity, payload ->
            if (payload.requestCode != REQUEST_CREATE_DOCUMENT) return@OnActivityResult
            val pending = pendingDocument ?: return@OnActivityResult
            pendingDocument = null
            val uri = payload.data?.data
            if (payload.resultCode != Activity.RESULT_OK || uri == null)
            {
                pending.promise.resolve(false)
                return@OnActivityResult
            }
            try
            {
                activity.contentResolver.openOutputStream(uri, "wt")?.use { stream -> stream.write(pending.content.toByteArray(Charsets.UTF_8)) }
                    ?: throw IllegalStateException("Could not open the chosen file")
                pending.promise.resolve(true)
            }
            catch (e : Exception)
            {
                pending.promise.reject("ERR_SAVE_DOCUMENT", e.message ?: "Could not write the file", e)
            }
        }

        OnNewIntent { intent ->
            sharedText(intent)?.let { sendEvent(EVENT_SHARED_TEXT, mapOf("text" to it)) }
        }
    }

    private fun cancelPendingWake()
    {
        pendingWake?.let { mainHandler.removeCallbacks(it) }
        pendingWake = null
    }

    // Text shared from another app is treated as a share code candidate; the import screen validates it.
    private fun sharedText(intent : Intent?) : String?
    {
        if (intent?.action != Intent.ACTION_SEND) return null
        return intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.takeIf { it.isNotEmpty() }
    }

    /*
     * PendingDocument
     * A backup waiting for the user to choose where to save it.
     */
    private class PendingDocument(val content : String, val promise : Promise)

    companion object
    {
        private const val EVENT_WAKE = "onWake"
        private const val EVENT_SKIP_REST = "onSkipRest"
        private const val EVENT_SHARED_TEXT = "onSharedText"
        private const val REQUEST_CREATE_DOCUMENT = 0x1A7E
    }
}
