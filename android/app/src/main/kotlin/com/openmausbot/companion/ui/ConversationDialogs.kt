package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.AttachedMessageContent
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.ConversationAccess
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.SavedDocument
import com.openmausbot.companion.core.SideConversation
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal val privateDialog = DialogProperties(
    securePolicy = SecureFlagPolicy.SecureOn,
    usePlatformDefaultWidth = false,
)
internal val privateDialogBounds = Modifier.padding(horizontal = 20.dp).fillMaxWidth()
internal val privateKeyboard = KeyboardOptions(autoCorrectEnabled = false)
private val hiddenMarkup = Regex("""</?SYSTEM_(?:MESSAGE|NOTIFICATION)>|<!--omb-citation-|<attached-(?:file|image)\b""", RegexOption.IGNORE_CASE)

internal fun Message.planProposal(room: Room): String? {
    if (room.working == true || room.busyBotId != null || role != Message.Role.BOT || kind != Message.Kind.TEXT ||
        from?.botId !in room.memberIds || webhookPost == true
    ) return null
    val body = AttachedMessageContent.parse(text ?: return null).text
    return body.takeIf { it.isNotBlank() && SavedDocument.valid(it) && !hiddenMarkup.containsMatchIn(it) }
}

@Composable
internal fun ConversationDocumentDialog(
    access: ConversationAccess,
    chat: Chat,
    messages: List<Message>,
    insert: ((String) -> Unit)?,
    dismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val room = (chat as? Chat.RoomChat)?.room
    val model = (chat as? Chat.BotChat)?.bot?.modelSelection?.model
    val title = stringResource(if (room == null) R.string.mobile_notes_title else R.string.mobile_room_plan)
    val planRequest = stringResource(R.string.mobile_plan_request)
    var saved by remember { mutableStateOf<SavedDocument?>(null) }
    var previous by remember { mutableStateOf<SavedDocument.DeviceNote?>(null) }
    var sharing by remember { mutableStateOf(false) }
    var edit by remember { mutableStateOf("") }
    var proposal by remember { mutableStateOf<Message?>(null) }
    var chooseProposal by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var discard by remember { mutableStateOf(false) }
    val doc = saved
    val dirty = doc != null && edit != doc.text
    val ready = doc != null && error == null && !busy
    val candidates = remember(room, messages) {
        if (room == null) emptyList() else messages.asReversed().mapNotNull { item ->
            item.planProposal(room)?.let { item to it }
        }
    }
    val proposalCurrent = proposal == null || candidates.any { it.first == proposal }

    fun close() {
        if (busy) return
        if (dirty) discard = true else dismiss()
    }

    fun submit(write: Boolean = false, action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                action()
            } catch (failure: APIError) {
                error = when ((failure as? APIError.Status)?.code) {
                    409 -> R.string.mobile_document_conflict
                    401, 403, 404 -> {
                        saved = null
                        previous = null
                        edit = ""
                        R.string.mobile_document_error
                    }
                    else -> if (write) R.string.mobile_document_unconfirmed else R.string.mobile_document_error
                }
            } finally {
                busy = false
            }
        }
    }

    fun read() = submit {
        val result = access.read()
        previous = null
        proposal = null
        saved = result
        edit = result.text
    }

    LaunchedEffect(Unit) { read() }
    if (sharing && doc != null && model != null) {
        SideQuestionDialog(access, model, doc, null, dismiss = dismiss)
        return
    }
    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        title = { Text("$title · ${chat.name}") },
        onDismissRequest = ::close,
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (busy) Text(stringResource(R.string.mobile_loading_33ce4174))
                if (doc != null) {
                    Text(stringResource(if (room == null) R.string.mobile_notes_hint else R.string.mobile_plan_hint))
                    if (doc.linked) Text(stringResource(R.string.mobile_notes_linked))
                    val old = previous
                    if (doc.hasDeviceNote && !dirty) {
                        if (old == null) TextButton(
                            onClick = { submit { previous = doc.previewDeviceNote() } }, enabled = ready,
                        ) { Text(stringResource(R.string.mobile_notes_previous)) }
                        else {
                            SelectionContainer { Text(old.previousText) }
                            if (old.canCopy) TextButton(
                                onClick = { submit(true) { old.copyToLinkedDevices(true); dismiss() } }, enabled = ready,
                            ) { Text(stringResource(R.string.mobile_notes_copy)) }
                        }
                    }
                    if (candidates.isNotEmpty() && !dirty) TextButton(
                        onClick = { chooseProposal = true }, enabled = ready,
                    ) { Text(stringResource(R.string.mobile_plan_proposal)) }
                    if (proposal != null && doc.text.isNotEmpty()) {
                        Text(stringResource(R.string.mobile_plan_current), style = MaterialTheme.typography.labelMedium)
                        Text(doc.text)
                    }
                    OutlinedTextField(
                        value = edit,
                        onValueChange = {
                            if (it.length <= SavedDocument.LIMIT) {
                                edit = it
                                if (it == doc.text) proposal = null
                            }
                        },
                        label = { Text(title) },
                        keyboardOptions = privateKeyboard,
                        enabled = !busy, minLines = 4, maxLines = 9, modifier = Modifier.fillMaxWidth(),
                        supportingText = { Text(stringResource(R.string.mobile_document_limit, edit.length, SavedDocument.LIMIT)) },
                    )
                    if (!dirty && room != null && insert != null &&
                        room.tasks?.any { it.threadId == room.threadId && it.closedAt == null } == true
                    ) TextButton(
                        onClick = { insert(listOf(planRequest, doc.text).filter(String::isNotBlank).joinToString("\n\n")); dismiss() },
                        enabled = ready,
                    ) { Text(stringResource(R.string.mobile_plan_draft)) }
                    if (!dirty && model != null && edit.isNotBlank()) TextButton(
                        onClick = { sharing = true }, enabled = ready,
                    ) { Text(stringResource(R.string.mobile_share_note)) }
                }
                val warning = if (!proposalCurrent) R.string.mobile_document_conflict else error
                warning?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            if (error != null && !dirty) TextButton(onClick = { read() }, enabled = !busy) {
                Text(stringResource(R.string.mobile_refresh_56e3badc))
            } else if (doc != null) TextButton(
                enabled = ready && dirty && proposalCurrent && SavedDocument.valid(edit),
                onClick = { submit(true) { doc.save(edit); dismiss() } },
            ) { Text(stringResource(if (proposal == null) R.string.mobile_save_efc007a3 else R.string.mobile_plan_accept)) }
        },
        dismissButton = {
            TextButton(onClick = ::close, enabled = !busy) { Text(stringResource(R.string.mobile_a11y_close)) }
        },
    )
    if (chooseProposal) AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = { chooseProposal = false },
        title = { Text(stringResource(R.string.mobile_plan_proposal)) },
        text = {
            LazyColumn(Modifier.heightIn(max = 390.dp)) {
                items(candidates) { (message, body) ->
                    TextButton(onClick = {
                        proposal = message.takeIf { body != doc?.text }
                        edit = body
                        chooseProposal = false
                    }) { Text("${message.from?.name} · $body", maxLines = 3, overflow = TextOverflow.Ellipsis) }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { chooseProposal = false }) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
        },
    )
    if (discard) AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = { discard = false },
        title = { Text(stringResource(R.string.mobile_document_discard)) },
        confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_document_discard)) } },
        dismissButton = {
            TextButton(onClick = { discard = false }) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
        },
    )
}

@Composable
internal fun SideQuestionDialog(
    access: ConversationAccess,
    model: String,
    note: SavedDocument?,
    insert: ((String) -> Unit)?,
    messages: List<Message> = emptyList(),
    dismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val candidates = remember(messages, note) {
        if (note == null) messages.asReversed().filter(SideConversation::canQuote) else emptyList()
    }
    var picking by remember { mutableStateOf(false) }
    var quote by remember { mutableStateOf<Message?>(null) }
    val stale = quote != null && quote !in candidates
    var side by remember { mutableStateOf<SideConversation?>(null) }
    var question by remember { mutableStateOf("") }
    var pairs by remember { mutableStateOf(emptyList<Pair<String, String>>()) }
    var error by remember { mutableStateOf<Int?>(null) }
    var operation by remember { mutableStateOf<Job?>(null) }
    var saving by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    val busy = operation != null
    val chat = side

    LaunchedEffect(Unit) {
        if (note == null) try {
            side = access.sideChat()
        } catch (_: APIError) {
            error = R.string.mobile_side_unavailable
        }
    }
    DisposableEffect(Unit) { onDispose { side?.close() } }
    LaunchedEffect(pairs.size, busy) {
        delay(SideConversation.IDLE_MS)
        dismiss()
    }

    fun close() {
        if (saving) return
        operation?.cancel()
        dismiss()
    }

    fun run(save: Boolean) {
        if (operation != null || saved || error != null) return
        val input = question
        saving = save
        operation = scope.launch {
            try {
                if (save && chat != null) {
                    chat.save()
                    saved = true
                } else {
                    val answer = note?.askOnce(input, confirmed = true) ?: requireNotNull(chat).ask(input, quote)
                    quote = null
                    pairs = pairs + (input to answer)
                    question = ""
                }
            } catch (failure: APIError) {
                error = when {
                    save -> R.string.mobile_side_save_failed
                    (failure as? APIError.Status)?.code == 404 -> R.string.mobile_side_ended
                    failure is APIError.Status && failure.code == 409 && note != null -> R.string.mobile_document_conflict
                    else -> R.string.mobile_side_failed
                }
            } finally {
                saving = false
                operation = null
            }
        }
    }

    if (picking) {
        AlertDialog(
            properties = privateDialog,
            modifier = privateDialogBounds,
            onDismissRequest = { picking = false },
            title = { Text(stringResource(R.string.mobile_quote_choose)) },
            text = {
                LazyColumn(Modifier.heightIn(max = 360.dp)) {
                    items(candidates) { message ->
                        TextButton(onClick = { quote = message; picking = false }, modifier = Modifier.fillMaxWidth()) {
                            Text(message.text.orEmpty(), maxLines = 4, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { picking = false }) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
            },
        )
        return
    }
    val canAsk = !saved && error == null && if (note == null) chat?.canAsk == true else pairs.isEmpty()
    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        title = { Text(stringResource(if (note == null) R.string.mobile_side_title else R.string.mobile_share_note)) },
        onDismissRequest = ::close,
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.mobile_side_model, model))
                Text(stringResource(if (note == null) R.string.mobile_side_notice else R.string.mobile_side_note))
                if (note != null) Text(note.text, Modifier.heightIn(max = 120.dp).verticalScroll(rememberScrollState()))
                for ((prompt, answer) in pairs) {
                    Text(prompt, style = MaterialTheme.typography.titleSmall)
                    SelectionContainer { Text(answer) }
                }
                if (saved) Text(stringResource(R.string.mobile_document_saved))
                if (busy || (note == null && chat == null && error == null)) Text(stringResource(R.string.mobile_loading_33ce4174))
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                if (note == null && pairs.isNotEmpty()) {
                    if (insert != null) TextButton(
                        onClick = { insert(pairs.last().second); dismiss() }, enabled = !busy,
                    ) { Text(stringResource(R.string.mobile_side_insert)) }
                    if (chat?.canSave == true && !saved) TextButton(
                        onClick = { run(true) }, enabled = !busy,
                    ) { Text(stringResource(R.string.mobile_side_save)) }
                }
                if (canAsk && quote != null) {
                    Text(quote?.text.orEmpty(), maxLines = 4, overflow = TextOverflow.Ellipsis)
                    if (stale) Text(stringResource(R.string.mobile_quote_changed), color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = { quote = null }, enabled = !busy) {
                        Text(stringResource(R.string.mobile_quote_remove))
                    }
                } else if (canAsk && candidates.isNotEmpty()) {
                    TextButton(onClick = { picking = true }, enabled = !busy) {
                        Text(stringResource(R.string.mobile_quote_choose))
                    }
                }
                if (canAsk) OutlinedTextField(
                    value = question, onValueChange = { if (it.length <= SideConversation.LIMIT) question = it },
                    label = { Text(stringResource(R.string.mobile_side_field)) },
                    keyboardOptions = privateKeyboard,
                    enabled = !busy, maxLines = 5, modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            if (canAsk) TextButton(onClick = { run(false) }, enabled = !busy && !stale && SideConversation.valid(question)) {
                Text(stringResource(if (note == null) R.string.mobile_send_9bc2575c else R.string.mobile_notes_send))
            }
        },
        dismissButton = {
            TextButton(onClick = ::close, enabled = !saving) {
                Text(stringResource(if (busy && !saving) R.string.mobile_side_stop else R.string.mobile_a11y_close))
            }
        },
    )
}
