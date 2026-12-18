package com.openmausbot.companion.notifications

import android.app.PendingIntent
import android.content.Intent
import com.openmausbot.companion.core.NotificationFrame
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * PendingIntent identity must not collapse distinct notification payloads.
 *
 * Android's PendingIntent equality ignores extras; only filterable Intent
 * fields (and the request code) discriminate. Expectations come from
 * `ios/App/Notifications.swift:35-45,65-69` (each request keeps its own
 * userInfo) and `_temp/PARITY_DELTA_AUDIT_2.md` §D2-03 (open the pair that
 * *that* notification carried).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26])
class NotificationIntentsTest {

    @Test
    fun `same room thread with different botIds has distinct identity`() {
        val roomThread = "room-thread-1"
        val asker = identity("asker", roomThread)
        val other = identity("other-bot", roomThread)
        assertNotEquals(asker, other)
        // The old requestCode = threadId.hashCode() would have collided here.
        assertEquals(roomThread.hashCode(), roomThread.hashCode())
    }

    @Test
    fun `thread ids that share a String hashCode still differ`() {
        // Classic Java String.hashCode collision: "Aa" and "BB" both equal 2112.
        assertEquals("Aa".hashCode(), "BB".hashCode())
        assertNotEquals(identity("bot", "Aa"), identity("bot", "BB"))
        assertNotEquals(identity("bot", "FB"), identity("bot", "Ea"))
    }

    @Test
    fun `identity encodes the payload pair into the data URI`() {
        assertEquals(
            "openmaus://notification/computer%2Fone/bot%3A1/thread%2F2",
            NotificationIntents.contentIdentity("computer/one", "bot:1", "thread/2"),
        )
        assertEquals(
            "openmaus://notification/computer%20one/bot%20one/a%2Fb%3Fc",
            NotificationIntents.contentIdentity("computer one", "bot one", "a/b?c"),
        )
    }

    @Test
    fun `same bot and thread on different computers keep separate pending intents`() {
        val context = RuntimeEnvironment.getApplication()
        val frame = NotificationFrame("done", "bot", "Scout", "thread", "Done", "Finished")
        fun pending(connectionId: String): PendingIntent = requireNotNull(PendingIntent.getActivity(
            context, 0, NotificationIntents.contentIntent(context, frame, connectionId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        ))
        val air = pending("air")
        val pro = pending("pro")
        assertNotEquals(air, pro)
        assertEquals(air, pending("air"))
        val airTarget = assertNotNull(shadowOf(air).savedIntent.notificationTarget())
        val proTarget = assertNotNull(shadowOf(pro).savedIntent.notificationTarget())
        assertEquals("air", airTarget.connectionId)
        assertEquals("pro", proTarget.connectionId)
        assertEquals(airTarget.botId, proTarget.botId)
        assertEquals(airTarget.threadId, proTarget.threadId)
    }

    @Test
    fun `legacy and partial intents cannot open an unbound notification`() {
        val intent = Intent()
            .putExtra(LocalNotificationPoster.EXTRA_BOT_ID, "bot")
            .putExtra(LocalNotificationPoster.EXTRA_THREAD_ID, "thread")
        assertNull(intent.notificationTarget())
        intent.putExtra(LocalNotificationPoster.EXTRA_CONNECTION_ID, " ")
        assertNull(intent.notificationTarget())
        intent.putExtra(LocalNotificationPoster.EXTRA_CONNECTION_ID, "air")
        assertEquals("air", assertNotNull(intent.notificationTarget()).connectionId)
        intent.removeExtra(LocalNotificationPoster.EXTRA_THREAD_ID)
        assertNull(intent.notificationTarget())
    }

    private fun identity(botId: String, threadId: String): String =
        NotificationIntents.contentIdentity("computer-1", botId, threadId)
}
