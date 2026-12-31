package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.MessageImageAttachment
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ReplyExportTest {
    private val reply = Message("one", Message.Role.BOT, Message.Kind.TEXT, 0.0, "An **answer**")

    @Test
    fun exportsOnlyTheReplyWithSafeAttributionAndLocalTime() {
        val source = reply.copy(
            attachments = listOf(MessageImageAttachment("file", "/private/secret.pdf")),
            text = """An **answer**
<attached-file path="/private/notes.md" name="notes.md"/>
~~~~kotlin
val ready = true""",
        )
        val file = assertNotNull(SharePayload.reply(
            source, "../Ada [Bot]", "Reply from Ada [Bot]\n*one*", ZoneOffset.ofHoursMinutes(5, 30),
        ))
        assertEquals("ada-bot-reply-1970-01-01-0530.md", file.filename)
        assertEquals("text/markdown", file.contentType)
        val text = file.data.decodeToString()
        assertTrue(text.startsWith("# Reply from Ada \\[Bot\\] \\*one\\*\n"))
        assertTrue(text.endsWith("\n---\n\nAn **answer**\n~~~~kotlin\nval ready = true\n~~~~\n"))
        assertFalse("private" in text)
        assertFalse("notes.md" in text)
    }

    @Test
    fun leavesClosedFencesAloneAndRejectsAnythingOtherThanBotText() {
        val markdown = "```sh\npwd\n```"
        val file = assertNotNull(SharePayload.reply(reply.copy(text = markdown), "助手", "助手", ZoneOffset.UTC))
        assertEquals("bot-reply-1970-01-01-0000.md", file.filename)
        assertTrue(file.data.decodeToString().endsWith("\n---\n\n$markdown\n"))
        for (other in listOf(
            reply.copy(role = Message.Role.USER), reply.copy(kind = Message.Kind.ACTIVITY),
            reply.copy(kind = Message.Kind.OPTIONS), reply.copy(text = " "),
            reply.copy(text = """<attached-image path="/private/image.png"/>"""),
        )) assertNull(SharePayload.reply(other, "Ada", "Ada"))
    }
}
