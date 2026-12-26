package io.github.montypythonii.irontrek.nativemodule

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/*
 * WorkoutTimerService
 * Foreground service that runs for the length of a workout. It keeps the process alive so countdowns keep ticking when the app is in the background, shows the current rest or timed-set countdown as a live chronometer in the notification shade, and posts a high-priority alert when a timer ends while the app is not visible. The JavaScript workout controller stays the single source of truth; this service only renders what it is told and relays the Skip action back.
 */
class WorkoutTimerService : Service()
{
    private var lastOngoing : Notification? = null

    override fun onBind(intent : Intent?) : IBinder? = null

    override fun onStartCommand(intent : Intent?, flags : Int, startId : Int) : Int
    {
        ensureChannels(this)
        when (intent?.action)
        {
            ACTION_SKIP_REST ->
            {
                skipRestListener?.invoke()
            }
            ACTION_ALERT ->
            {
                postAlert(intent.getStringExtra(EXTRA_TITLE) ?: "Timer finished", intent.getStringExtra(EXTRA_BODY) ?: "")
            }
            ACTION_UPDATE ->
            {
                lastOngoing = buildOngoing(
                    title = intent.getStringExtra(EXTRA_TITLE) ?: "Workout in progress",
                    body = intent.getStringExtra(EXTRA_BODY) ?: "",
                    endTimeMillis = intent.getLongExtra(EXTRA_END_TIME, 0L).takeIf { it > 0L },
                    showSkip = intent.getBooleanExtra(EXTRA_SHOW_SKIP, false)
                )
            }
        }
        // Every start must be answered with startForeground, so re-post the last ongoing notification even for action intents. A refusal (starting from the background can be refused) ends the service: the in-app timers still work, only the notification is lost.
        val shown = showOngoing(lastOngoing ?: buildOngoing("Workout in progress", "", null, false).also { lastOngoing = it })
        if (!shown || intent?.action == ACTION_STOP)
        {
            // Stopping by start id leaves the service running when a newer command is already on its way, as when one workout ends and the next begins. Stopping outright there would bring the service down with that start unanswered, which Android punishes by killing the app.
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    private fun showOngoing(notification : Notification) : Boolean
    {
        return try
        {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
            {
                startForeground(ONGOING_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            }
            else
            {
                startForeground(ONGOING_ID, notification)
            }
            true
        }
        catch (e : Exception)
        {
            false
        }
    }

    private fun buildOngoing(title : String, body : String, endTimeMillis : Long?, showSkip : Boolean) : Notification
    {
        val builder = NotificationCompat.Builder(this, CHANNEL_PROGRESS)
            .setSmallIcon(R.drawable.irontrek_ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openAppIntent(this))
        if (endTimeMillis != null)
        {
            // The system renders the countdown itself, so no per-second updates are needed.
            builder.setWhen(endTimeMillis).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
        }
        else
        {
            builder.setShowWhen(false)
        }
        if (showSkip)
        {
            val skip = Intent(this, WorkoutTimerService::class.java).setAction(ACTION_SKIP_REST)
            builder.addAction(0, "Skip rest", PendingIntent.getForegroundService(this, 1, skip, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        return builder.build()
    }

    private fun postAlert(title : String, body : String)
    {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return
        val notification = NotificationCompat.Builder(this, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.irontrek_ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_SOUND)
            .setVibrate(ALERT_VIBRATION)
            .setAutoCancel(true)
            .setTimeoutAfter(ALERT_TIMEOUT_MILLIS)
            .setContentIntent(openAppIntent(this))
            .build()
        try
        {
            NotificationManagerCompat.from(this).notify(ALERT_ID, notification)
        }
        catch (e : SecurityException)
        {
            // Permission revoked between the check and the post; nothing else to do.
        }
    }

    override fun onDestroy()
    {
        lastOngoing = null
        super.onDestroy()
    }

    companion object
    {
        private const val ACTION_UPDATE = "io.github.montypythonii.irontrek.timer.UPDATE"
        private const val ACTION_ALERT = "io.github.montypythonii.irontrek.timer.ALERT"
        private const val ACTION_SKIP_REST = "io.github.montypythonii.irontrek.timer.SKIP_REST"
        private const val ACTION_STOP = "io.github.montypythonii.irontrek.timer.STOP"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_BODY = "body"
        private const val EXTRA_END_TIME = "endTime"
        private const val EXTRA_SHOW_SKIP = "showSkip"
        private const val CHANNEL_PROGRESS = "workout_progress"
        private const val CHANNEL_ALERTS = "timer_alerts"
        private const val ONGOING_ID = 41
        private const val ALERT_ID = 42
        private const val ALERT_TIMEOUT_MILLIS = 90_000L
        private val ALERT_VIBRATION = longArrayOf(0, 250, 120, 250, 120, 600)

        // Set by the module so the notification's Skip action reaches the JavaScript workout controller.
        @Volatile
        var skipRestListener : (() -> Unit)? = null

        // Whether the service has been asked to run and not yet to stop, so a stop with nothing to stop does not start it.
        @Volatile
        private var requested = false

        fun update(context : Context, title : String, body : String, endTimeMillis : Long?, showSkip : Boolean)
        {
            val intent = Intent(context, WorkoutTimerService::class.java)
                .setAction(ACTION_UPDATE)
                .putExtra(EXTRA_TITLE, title)
                .putExtra(EXTRA_BODY, body)
                .putExtra(EXTRA_END_TIME, endTimeMillis ?: 0L)
                .putExtra(EXTRA_SHOW_SKIP, showSkip)
            ContextCompat.startForegroundService(context, intent)
            requested = true
        }

        fun alert(context : Context, title : String, body : String)
        {
            val intent = Intent(context, WorkoutTimerService::class.java)
                .setAction(ACTION_ALERT)
                .putExtra(EXTRA_TITLE, title)
                .putExtra(EXTRA_BODY, body)
            ContextCompat.startForegroundService(context, intent)
            requested = true
        }

        // The stop is sent as a command like the updates. Commands are handled in order on the main thread, so it lands behind any update still queued; a direct stopService can overtake one, and Android kills an app whose startForegroundService call is never answered with startForeground.
        fun stop(context : Context)
        {
            if (!requested) return
            requested = false
            val service = Intent(context, WorkoutTimerService::class.java)
            try
            {
                ContextCompat.startForegroundService(context, Intent(service).setAction(ACTION_STOP))
            }
            catch (e : Exception)
            {
                context.stopService(service)
            }
        }

        // Channels are idempotent to create; the alerts channel carries sound and vibration, the progress channel is silent.
        fun ensureChannels(context : Context)
        {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (manager.getNotificationChannel(CHANNEL_PROGRESS) == null)
            {
                manager.createNotificationChannel(
                    NotificationChannel(CHANNEL_PROGRESS, "Workout in progress", NotificationManager.IMPORTANCE_LOW).apply {
                        description = "Live countdown while a workout is open"
                        setShowBadge(false)
                    }
                )
            }
            if (manager.getNotificationChannel(CHANNEL_ALERTS) == null)
            {
                manager.createNotificationChannel(
                    NotificationChannel(CHANNEL_ALERTS, "Timer alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "Rest and timed-set countdowns that finish while the app is in the background"
                        enableVibration(true)
                        vibrationPattern = ALERT_VIBRATION
                    }
                )
            }
        }

        // Brings the existing app task to the front rather than starting a second copy.
        private fun openAppIntent(context : Context) : PendingIntent
        {
            val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
            launch.setPackage(null)
            launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
    }
}
