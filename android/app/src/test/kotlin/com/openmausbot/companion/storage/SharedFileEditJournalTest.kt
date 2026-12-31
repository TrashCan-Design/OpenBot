package com.openmausbot.companion.storage

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SharedFileEditJournalTest {
    @Test
    fun pendingOperationSurvivesReopeningAndBlocksAnotherCommit() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("shared-file-journal-test", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        val connection = "server-a"
        val first = "12345678-1234-1234-1234-123456789abc"
        val second = "23456789-1234-1234-1234-123456789abc"
        val journal = SharedFileEditJournal(prefs)
        assertTrue(journal.begin(connection, first))
        assertEquals(first, SharedFileEditJournal(prefs).pending(connection))
        assertFalse(journal.begin(connection, second))
        assertFalse(journal.clear(connection, second))
        assertEquals(first, journal.pending(connection))
        assertTrue(journal.clear(connection, first))
        assertNull(journal.pending(connection))
        assertTrue(journal.begin(connection, second))
        assertEquals(second, journal.pending(connection))
    }

    @Test
    fun malformedSavedReceiptRemainsVisibleAndBlocksASecondEdit() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("shared-file-malformed-receipt-test", Context.MODE_PRIVATE)
        prefs.edit().putString("server-a", "damaged-receipt").commit()
        val journal = SharedFileEditJournal(prefs)

        assertEquals("damaged-receipt", journal.pending("server-a"))
        assertFalse(journal.begin("server-a", "12345678-1234-1234-1234-123456789abc"))
        assertTrue(journal.clear("server-a", "damaged-receipt"))
        assertNull(journal.pending("server-a"))
    }
}
