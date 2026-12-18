package com.openmausbot.companion.notifications

import android.content.Intent
import android.net.Uri
import com.openmausbot.companion.MainActivity
import com.openmausbot.companion.core.NotificationFrame
import com.openmausbot.companion.core.NotificationTarget

fun Intent.notificationTarget(): NotificationTarget? {
    val connectionId = getStringExtra(LocalNotificationPoster.EXTRA_CONNECTION_ID)
        ?.takeIf { it.isNotBlank() } ?: return null
    return NotificationTarget.from(
        getStringExtra(LocalNotificationPoster.EXTRA_BOT_ID),
        getStringExtra(LocalNotificationPoster.EXTRA_THREAD_ID),
        connectionId,
    )
}

/**
 * Filterable identity for notification content Intents.
 *
 * PendingIntent equality uses request code plus Intent.filterEquals fields
 * (action, data, type, package, component, categories) — **extras do not
 * participate**. Putting connection, bot and thread ids only in extras lets two
 * notifications for the same room thread, or two thread ids whose
 * `String.hashCode()` collide, share one PendingIntent and overwrite each
 * other's target under `FLAG_UPDATE_CURRENT`.
 *
 * The data URI below is the unambiguous discriminator; it is never hashed.
 */
object NotificationIntents {
    const val ACTION_OPEN = "com.openmausbot.companion.OPEN_NOTIFICATION"

    fun contentIdentity(connectionId: String, botId: String, threadId: String): String =
        "openmaus://notification/${encode(connectionId)}/${encode(botId)}/${encode(threadId)}"

    fun contentUri(connectionId: String, botId: String, threadId: String): Uri =
        Uri.parse(contentIdentity(connectionId, botId, threadId))

    fun contentIntent(
        packageContext: android.content.Context,
        notification: NotificationFrame,
        connectionId: String,
    ): Intent = Intent(packageContext, MainActivity::class.java).apply {
        action = ACTION_OPEN
        data = contentUri(connectionId, notification.botId, notification.threadId)
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        putExtra(LocalNotificationPoster.EXTRA_CONNECTION_ID, connectionId)
        putExtra(LocalNotificationPoster.EXTRA_THREAD_ID, notification.threadId)
        putExtra(LocalNotificationPoster.EXTRA_BOT_ID, notification.botId)
        putExtra(LocalNotificationPoster.EXTRA_KIND, notification.kind)
    }

    /** Android's URI encoder is available throughout this app's API range. */
    private fun encode(value: String): String = Uri.encode(value)
}
