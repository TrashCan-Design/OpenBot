package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Message
import kotlin.test.*
import kotlinx.coroutines.runBlocking

class LocalVoiceTest {
    @Test fun onlyReadsTheTerminalReplyForTheSelectedSend() {
        val user = Message("u", Message.Role.USER, Message.Kind.TEXT, 0.0, sendId = "local")
        val bot = Message("b", Message.Role.BOT, Message.Kind.TEXT, 1.0, requestMessageId = "u", turnTerminal = true, turnSucceeded = true)
        val transcript = listOf(user, bot.copy(requestMessageId = "other"), bot.copy(turnTerminal = false), bot.copy(turnSucceeded = null))
        assertNull(spokenAnswer(transcript, "local"))
        assertEquals(bot, spokenAnswer(transcript + bot, "local"))
        assertNull(spokenAnswer(transcript + bot, "elsewhere"))
    }

    @Test fun voiceRequiresSelectionAndAnActualTranscript() {
        val voice = LocalVoice()
        voice.begin(false)
        voice.heard()
        assertNull(voice.takeReceipt(true))
        voice.begin(true)
        assertNull(voice.takeReceipt(true))
        voice.begin(true)
        voice.heard()
        assertNotNull(voice.takeReceipt(true))
        assertNull(voice.takeReceipt(true))
        voice.begin(true)
        voice.heard()
        voice.cancel()
        assertNull(voice.takeReceipt(true))
    }

    @Test fun onlyAnUneditedVoiceTurnCanAutoSendOnce() {
        val voice = LocalVoice()
        voice.begin(true)
        voice.pause("Question")
        assertFalse(voice.takeCompleted("Unrelated draft", true))
        voice.begin(true)
        voice.pause("Question")
        assertFalse(voice.takeCompleted("Question", false))
        voice.begin(true, false)
        voice.pause("Question")
        assertNull(voice.completed)
        voice.begin(true)
        voice.pause("Question")
        assertTrue(voice.takeCompleted("Question", true))
        assertFalse(voice.takeCompleted("Question", true))
        assertNotNull(voice.takeReceipt(true))
        voice.cancel()
        voice.pause("Late")
        assertNull(voice.completed)
    }

    @Test fun handsFreeResumesAfterPlaybackAndStopsOnFailureOrCancel() = runBlocking {
        val voice = LocalVoice()
        val answer = Message("b", Message.Role.BOT, Message.Kind.TEXT, 1.0, text = "Ready")
        fun submit(id: String) {
            voice.begin(true)
            voice.pause("Question")
            assertTrue(voice.takeCompleted("Question", true))
            voice.takeReceipt(true)!!.invoke(id)
        }
        submit("first")
        voice.readReply("other", answer) { fail("wrong send") }
        voice.readReply("first", answer) {
            assertEquals("Ready", it)
            assertFalse(voice.resume)
        }
        assertTrue(voice.resume)
        voice.readReply("first", answer) { fail("replay") }
        submit("next")
        voice.readReply("next", answer) { voice.cancel() }
        assertFalse(voice.resume)
        submit("failed")
        voice.readReply("failed", answer.copy(turnSucceeded = false)) { fail("failed reply") }
        assertFalse(voice.resume)
        submit("audio")
        voice.readReply("audio", answer) { error("no output device") }
        assertFalse(voice.resume)
    }

    @Test fun skipsCodeAndLinks() {
        assertEquals("Done\nOpen file", spokenText("- **Done**\n2. [Open file](https://host)\n```hidden```"))
    }
}
