package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.dictation.playBella
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

@Composable
internal fun MicrophoneMenu(direct: Boolean, onDismiss: () -> Unit, onLocal: (Boolean) -> Unit, onLive: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.local_microphone)) },
        text = {
            Column {
                Button(onClick = { onLocal(false) }) { Text(stringResource(R.string.local_dictate)) }
                if (direct) {
                    TextButton(onClick = { onLocal(true) }) { Text(stringResource(R.string.local_voice)) }
                    TextButton(onClick = onLive) { Text(stringResource(R.string.online_voice)) }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(android.R.string.cancel)) } },
    )
}

@Composable
internal fun rememberLocalVoice(thread: String, session: Session): LocalVoice {
    val owner = LocalLifecycleOwner.current
    val connection by session.connection.collectAsState()
    val voice = remember(thread, connection?.id) { LocalVoice() }
    DisposableEffect(owner, voice) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) voice.cancel() }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            voice.cancel()
        }
    }
    return voice
}

internal class LocalVoice {
    private var generation = 0
    private var selected by mutableStateOf(false)
    var completed by mutableStateOf<String?>(null)
        private set
    var resume by mutableStateOf(false)
        private set
    private var automatic by mutableStateOf(false)
    private var ready by mutableStateOf(false)
    private var pending by mutableStateOf<String?>(null)
    private var playing by mutableStateOf(false)
    private var failed by mutableStateOf(false)

    fun cancel() {
        generation++
        selected = false
        automatic = false
        completed = null
        resume = false
        ready = false
        pending = null
        playing = false
        failed = false
    }

    fun begin(read: Boolean, handsFree: Boolean = read) {
        cancel()
        selected = read
        automatic = read && handsFree
    }

    fun heard() { ready = selected }

    fun pause(text: String) {
        if (automatic && text.isNotBlank()) {
            ready = true
            completed = text
        }
    }

    fun takeCompleted(draft: String, eligible: Boolean): Boolean {
        val expected = completed ?: return false
        completed = null
        return eligible && selected && expected == draft
    }

    fun takeReceipt(eligible: Boolean): ((String) -> Unit)? {
        val speak = eligible && ready
        cancel()
        val ticket = generation
        if (!speak) return null
        return { id -> if (generation == ticket) pending = id }
    }

    @Composable
    fun Status(listening: Boolean, stop: () -> Unit) {
        val label = when {
            failed -> R.string.local_failed
            playing -> R.string.local_playing
            pending != null -> R.string.local_waiting
            automatic && listening -> R.string.local_automatic
            ready -> R.string.local_review
            else -> return
        }
        TextButton(onClick = stop) { Text(stringResource(label)) }
    }

    @Composable
    fun Playback(messages: List<Message>) {
        val context = LocalContext.current
        val id = pending
        val answer = if (id == null) null else spokenAnswer(messages, id)
        LaunchedEffect(id, answer == null) {
            if (id != null && answer == null) {
                delay(180_000)
                if (pending == id) this@LocalVoice.cancel()
            }
        }
        LaunchedEffect(id, answer?.id) {
            if (id == null || answer == null) return@LaunchedEffect
            readReply(id, answer) { line -> playBella(context, line) }
        }
    }

    suspend fun readReply(id: String, answer: Message, play: suspend (String) -> Unit) {
        if (pending != id || playing) return
        val ticket = generation
        try {
            val line = spokenText(answer.text.orEmpty())
            if (line.isNotBlank() && answer.turnSucceeded != false) {
                playing = true
                play(line)
                if (generation == ticket) resume = true
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            if (generation == ticket) failed = true
        } finally {
            if (generation == ticket) {
                pending = null
                playing = false
            }
        }
    }
}

internal fun spokenAnswer(messages: List<Message>, sendId: String): Message? {
    val source = messages.lastOrNull { it.role == Message.Role.USER && it.sendId == sendId } ?: return null
    if (source.steered == true) return null
    return messages.firstOrNull {
        it.role == Message.Role.BOT && it.kind == Message.Kind.TEXT && it.turnTerminal == true && it.turnSucceeded != null && it.requestMessageId == source.id
    }
}

internal fun spokenText(text: String) = text.take(8000)
    .replace(Regex("```[\\s\\S]*?(?:```|$)"), "")
    .replace(Regex("\\[([^\\]\\n]+)\\]\\([^)]*\\)"), "$1")
    .replace(Regex("https?://\\S+"), "")
    .replace(Regex("(?m)^\\s*(?:[-*•]|\\d+[.)])\\s+"), "")
    .replace(Regex("[*#`_]"), "")
    .replace(Regex("(?<=\\d)\\.(?=\\d)"), " point ")
    .replace(Regex("(?<!\\w)-(?=\\d)"), "minus ")
    .replace("%", " percent ").trim().take(1200)
