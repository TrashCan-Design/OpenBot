package com.openmausbot.companion.browser

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.openmausbot.companion.OpenMausApp
import com.openmausbot.companion.R

class DesktopViewerService : Service() {
    private var owner: String? = null
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val launcher = (application as OpenMausApp).desktopViewers
        val requested = intent?.getStringExtra(OWNER)
        if (intent?.action == STOP) {
            if (requested != null) launcher.stop(requested)
            if (!launcher.running) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (requested == null || !launcher.owns(requested)) { stopSelf(startId); return START_NOT_STICKY }
        owner = requested
        val system = getSystemService(NotificationManager::class.java)
        system.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.desktop_viewer_notification_title), NotificationManager.IMPORTANCE_LOW))
        if (system.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
            launcher.refuse(requested, getString(R.string.desktop_viewer_notifications_required))
            stopSelf(startId); return START_NOT_STICKY
        }
        val stop = PendingIntent.getService(this, 0, Intent(this, DesktopViewerService::class.java)
            .setAction(STOP).setData(Uri.parse("openbot-desktop-stop:$requested")).putExtra(OWNER, requested), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        try {
            startForeground(NOTIFICATION, NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_maus_mark)
                .setContentTitle(getString(R.string.desktop_viewer_notification_title))
                .setContentText(getString(R.string.desktop_viewer_notification_text))
                .setOngoing(true).setSilent(true)
                .addAction(0, getString(R.string.desktop_viewer_stop), stop).build())
            launcher.foreground(requested)
        } catch (_: Exception) {
            launcher.refuse(requested, getString(R.string.desktop_viewer_failed)); stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        owner?.let { (application as OpenMausApp).desktopViewers.serviceLost(it) }
        owner = null
        super.onDestroy()
    }

    companion object {
        internal const val OWNER = "desktop-viewer-owner"
        internal const val STOP = "com.openmausbot.companion.STOP_DESKTOP_VIEWER"
        internal const val CHANNEL = "desktop_viewer"
        internal const val NOTIFICATION = 2
    }
}
