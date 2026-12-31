package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.AgyChat
import com.openmausbot.companion.core.AgyJob
import com.openmausbot.companion.core.AgyPhase
import com.openmausbot.companion.core.AgyReview
import com.openmausbot.companion.core.AgyView
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.allowsAgyChat
import com.openmausbot.companion.core.canAskAgy
import kotlinx.coroutines.delay

@Composable
internal fun rememberAgyAction(
    session: Session,
    connection: Connection?,
    chat: Chat,
    messages: List<Message>,
    onOpen: () -> Unit,
): ((Message) -> Unit)? {
    if (chat !is Chat.BotChat || connection == null || !connection.pairedWithServer ||
        "admin" !in connection.serverScopes.orEmpty()
    ) return null
    val status by session.status.collectAsState()
    if (status != Session.Status.Live) return null
    val target = ChatTarget.Bot(chat.id, chat.threadId)
    if (!chat.bot.allowsAgyChat) return null
    var control by remember(session, connection, target) { mutableStateOf<AgyChat?>(null) }
    var selected by remember(session, connection, target) { mutableStateOf<String?>(null) }
    LaunchedEffect(session, connection, target) { control = session.agyChat(connection.id, target) }
    val ready = control ?: return null
    selected?.let { id ->
        val source = messages.firstOrNull { it.id == id && it.canAskAgy }
        if (source == null) LaunchedEffect(id) { selected = null }
        else key(ready, id) { AgyDialog(ready, source) { selected = null } }
    }
    return { message ->
        onOpen()
        selected = message.id
    }
}

private class AgyOperation(val run: suspend () -> AgyView)

private fun AgyJob.label(): Int = when {
    recoverable || phase == AgyPhase.UNCERTAIN -> R.string.mobile_agy_unconfirmed
    stopping || phase == AgyPhase.STOPPING -> R.string.mobile_agy_stopping
    pending && phase == AgyPhase.QUEUED -> R.string.mobile_agy_queued
    pending -> R.string.mobile_running_73989d9c
    needsSignIn -> R.string.mobile_agy_sign_in
    phase == AgyPhase.COMPLETED -> R.string.mobile_agy_completed
    phase == AgyPhase.PARTIAL -> R.string.mobile_agy_partial
    phase == AgyPhase.EXPIRED -> R.string.mobile_agy_expired
    phase == AgyPhase.CANCELLED -> R.string.mobile_agy_cancelled
    else -> R.string.mobile_agy_failed
}

@Composable
private fun AgyDialog(chat: AgyChat, message: Message, dismiss: () -> Unit) {
    var view by remember { mutableStateOf<AgyView?>(null) }
    var busy by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<Int?>(null) }
    var share by remember { mutableStateOf(false) }
    var question by remember { mutableStateOf("") }
    var operation by remember { mutableStateOf(AgyOperation { chat.inspect(message) }) }

    fun start(request: suspend () -> AgyView) {
        if (busy) return
        busy = true
        error = null
        operation = AgyOperation(request)
    }

    LaunchedEffect(operation) {
        try {
            var result = operation.run()
            view = result
            busy = false
            while (result is AgyJob && result.pending && !result.recoverable) {
                delay(3000)
                result = result.refresh()
                view = result
            }
        } catch (failure: APIError) {
            view = null
            share = false
            question = ""
            error = if (failure is APIError.Status && failure.serverCode == "agy_disabled")
                R.string.mobile_agy_disabled else R.string.mobile_agy_unavailable
            busy = false
        }
    }

    val preview = view as? AgyReview
    val job = view as? AgyJob
    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_agy_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (busy) Text(stringResource(R.string.mobile_loading_33ce4174))
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                if (preview != null) {
                    Text(stringResource(R.string.mobile_agy_explain))
                    if (preview.text.isNotBlank()) Text(
                        preview.text,
                        Modifier.fillMaxWidth().heightIn(max = 168.dp).verticalScroll(rememberScrollState()),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (preview.files.isNotEmpty()) {
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(
                                value = share, enabled = !busy, role = Role.Checkbox, onValueChange = { share = it },
                            ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Checkbox(checked = share, onCheckedChange = null, enabled = !busy)
                            Text(stringResource(R.string.mobile_agy_share))
                        }
                        preview.files.forEach { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
                    if (preview.canAsk) OutlinedTextField(
                        value = question,
                        onValueChange = { question = it },
                        keyboardOptions = privateKeyboard,
                        enabled = !busy,
                        label = { Text(stringResource(R.string.mobile_agy_question)) },
                        supportingText = { Text(stringResource(R.string.mobile_agy_hint, question.length, AgyReview.QUESTION_LIMIT)) },
                        isError = !preview.validQuestion(question),
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (job != null) {
                    Text(stringResource(job.label()), Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                    if (job.canCancel) TextButton(
                        onClick = { start { job.cancel() } }, enabled = !busy,
                    ) { Text(stringResource(R.string.mobile_agy_stop), color = MaterialTheme.colorScheme.error) }
                }
            }
        },
        confirmButton = {
            when {
                error != null -> TextButton(onClick = { start { chat.inspect(message) } }, enabled = !busy) {
                    Text(stringResource(R.string.mobile_refresh_56e3badc))
                }
                preview != null -> TextButton(
                    onClick = { start { preview.submit(confirmed = true, shareAttachments = share, question = question) } },
                    enabled = !busy && preview.canSubmit(share, question),
                ) { Text(stringResource(R.string.mobile_agy_submit)) }
                job != null && job.recoverable -> TextButton(
                    onClick = { start { job.recover() } }, enabled = !busy,
                ) { Text(stringResource(R.string.mobile_agy_recover)) }
            }
        },
        dismissButton = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_a11y_close)) }
        },
    )
}
