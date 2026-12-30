package com.openmausbot.companion.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.RoomAudience
import com.openmausbot.companion.core.RoomSchedule
import com.openmausbot.companion.core.RoomSchedules
import com.openmausbot.companion.core.Session
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun RoomScheduleClock(
    session: Session,
    connection: Connection?,
    room: Room,
    bots: List<Bot>,
    composer: ChatComposerDraft,
    canUseDraft: Boolean,
    onOpen: () -> Unit,
    onDraftChanged: () -> Unit,
) {
    if (connection == null || !connection.pairedWithServer || "admin" !in connection.serverScopes.orEmpty()) return
    val status by session.status.collectAsState()
    if (status != Session.Status.Live) return
    val audience = remember(room, bots) { RoomAudience.from(room, bots) } ?: return
    key(session, connection, audience) {
        var control by remember { mutableStateOf<RoomSchedules?>(null) }
        var open by remember { mutableStateOf(false) }
        LaunchedEffect(open) {
            if (!open) control = session.roomSchedules(connection.id, audience)
        }
        val current = control
        if (current != null) {
            val label = if (current.needsReview) R.string.mobile_room_schedule_attention else R.string.mobile_room_schedule_title
            ChromeButton(
                painter = painterResource(R.drawable.ic_schedule),
                contentDescription = stringResource(label),
                tint = if (current.needsReview) MaterialTheme.colorScheme.error else Color.Unspecified,
                onClick = {
                    onOpen()
                    open = true
                },
            )
            if (open) {
                RoomScheduleSheet(current, composer, canUseDraft, onDraftChanged) { open = false }
            }
        }
    }
}

private fun nextHour() = (System.currentTimeMillis() + RoutineRules.ONCE_DEFAULT_OFFSET_MILLIS) / 60_000 * 60_000
private fun localTime(at: Long, zone: ZoneId) = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.LONG)
    .format(Instant.ofEpochMilli(at).atZone(zone))

private class Cancellation(val row: RoomSchedule, val edit: Boolean)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RoomScheduleSheet(
    initial: RoomSchedules,
    composer: ChatComposerDraft,
    canUseDraft: Boolean,
    onDraftChanged: () -> Unit,
    dismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val scroll = rememberLazyListState()
    val audience = initial.audience
    var control by remember { mutableStateOf(initial) }
    var selected by remember { mutableStateOf<RoomSchedule?>(null) }
    var editText by remember { mutableStateOf<String?>(null) }
    var cancellation by remember { mutableStateOf<Cancellation?>(null) }
    var canceledText by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    var draftTime by remember { mutableLongStateOf(nextHour()) }
    var reviewTime by remember { mutableLongStateOf(0L) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val mayMoveToComposer by rememberUpdatedState(canUseDraft && composer.text.isEmpty())
    val rows = control.rows
    val ready = !pending && !error && rows != null
    val review = selected
    val editing = editText != null && review != null
    val stale = editing && !control.canEdit(review)
    val at = if (review == null) draftTime else reviewTime
    val content = editText?.trim() ?: review?.text ?: composer.text.trim().takeIf { canUseDraft }.orEmpty()
    val responders = remember(content, audience) { audience.responders(content) }
    val accepted = review == null && rows?.any { it.id == composer.scheduleId } == true
    val eligible = remember(content, review, editing, audience) { audience.eligible(content, if (editing) null else review) }
    val memberNames = audience.members.associate { it.id to it.name }

    fun select(row: RoomSchedule, edit: Boolean) {
        selected = row
        editText = if (edit) row.text else null
        reviewTime = row.at.takeIf { it > System.currentTimeMillis() } ?: nextHour()
        scope.launch { scroll.scrollToItem(0) }
    }

    fun request(refresh: Boolean = false, operation: suspend () -> RoomSchedules) {
        if (pending) return
        pending = true
        error = false
        cancellation = null
        scope.launch {
            try {
                control = operation()
                if (refresh && editing) {
                    selected = control.rows?.find { it.id == review.id && it.revision == review.revision } ?: review
                } else {
                    selected = null
                    editText = null
                }
            } catch (failure: APIError) {
                if ((failure as? APIError.Status)?.code in listOf(401, 403, 404)) dismiss()
                else error = true
            } catch (_: IllegalArgumentException) {
                error = true
            } finally {
                pending = false
            }
            if (error) scroll.scrollToItem(0)
        }
    }

    LaunchedEffect(Unit) {
        request { initial.list() }
        while (true) {
            delay(15_000)
            now = System.currentTimeMillis()
        }
    }
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = {
        it != SheetValue.Hidden || !pending
    })
    ModalBottomSheet(onDismissRequest = { if (!pending) dismiss() }, sheetState = sheet) {
        LazyColumn(
            state = scroll,
            modifier = Modifier.testTag("room-schedules").fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item {
                Text(stringResource(R.string.mobile_room_schedule_title), style = MaterialTheme.typography.titleLarge)
                Text(listOf(audience.roomName, audience.threadTitle).filter(String::isNotBlank).joinToString(" · "))
                Text(stringResource(R.string.mobile_room_schedule_members, memberNames.values.joinToString()))
            }
            item {
                Row {
                    TextButton(enabled = !pending, onClick = dismiss) { Text(stringResource(R.string.mobile_a11y_close)) }
                    TextButton(enabled = !pending, onClick = { request(refresh = true) { control.list() } }) {
                        Text(stringResource(R.string.mobile_refresh_56e3badc))
                    }
                }
                if (pending) CircularProgressIndicator()
                if (error) Text(stringResource(R.string.mobile_room_schedule_failed), color = MaterialTheme.colorScheme.error)
            }
            if (editing) item {
                OutlinedTextField(
                    value = editText.orEmpty(),
                    onValueChange = { editText = it },
                    label = { Text(stringResource(R.string.mobile_room_schedule_message)) },
                    readOnly = pending || error || stale,
                    minLines = 2,
                    maxLines = 6,
                    modifier = Modifier.fillMaxWidth().testTag("room-schedule-edit"),
                )
                if (stale) Text(stringResource(R.string.mobile_room_schedule_stale), color = MaterialTheme.colorScheme.error)
                else if (review?.status == "pending") Text(stringResource(R.string.mobile_room_schedule_active))
            } else if (content.isNotEmpty()) item { Text(content) }
            if (review != null) item {
                if (review.memberIds != memberNames.keys.toList()) {
                    Text(stringResource(R.string.mobile_room_schedule_changed), color = MaterialTheme.colorScheme.error)
                }
                if (review.at <= now) {
                    Text(stringResource(R.string.mobile_room_schedule_scheduled, localTime(review.at, zone)))
                    Text(stringResource(R.string.mobile_room_schedule_waiting), color = MaterialTheme.colorScheme.error)
                }
                TextButton(enabled = !pending, onClick = { selected = null; editText = null }) {
                    Text(stringResource(R.string.mobile_cancel_77dfd213))
                }
            }
            when {
                stale -> Unit
                audience.closed -> item { Text(stringResource(R.string.mobile_room_schedule_closed)) }
                accepted -> item { Text(stringResource(R.string.mobile_room_schedule_existing)) }
                !eligible -> item {
                    val hint = when {
                        review != null && !editing -> R.string.mobile_room_schedule_unavailable
                        !editing && !canUseDraft -> R.string.mobile_room_schedule_blocked
                        content.length > 20_000 -> R.string.mobile_room_schedule_long
                        responders.any { it.held } -> R.string.mobile_room_schedule_held
                        editing -> R.string.mobile_room_schedule_mention
                        else -> R.string.mobile_room_schedule_hint
                    }
                    Text(stringResource(hint))
                }
                else -> item {
                    Text(stringResource(R.string.mobile_room_schedule_responders, responders.joinToString { it.name }))
                    Text(localTime(at, zone))
                    ScheduleTimePicker(at, zone, ready) {
                        if (review == null) draftTime = it else reviewTime = it
                    }
                    if (at <= now) Text(stringResource(R.string.mobile_room_schedule_future))
                    Text(stringResource(R.string.mobile_room_schedule_awake), style = MaterialTheme.typography.bodySmall)
                    Button(enabled = ready && at > now, onClick = {
                        now = System.currentTimeMillis()
                        if (ready && at > now && (review != null || content == composer.text.trim())) {
                            if (editing) {
                                request { control.edit(review, content, at, confirmed = true) }
                                return@Button
                            }
                            val id = review?.id ?: composer.claimSchedule()
                            request {
                                val result = control.schedule(id, content, at, confirmed = true, review = review)
                                if (review == null && composer.clearScheduled(id)) {
                                    draftTime = nextHour()
                                    onDraftChanged()
                                }
                                result
                            }
                        }
                    }) { Text(stringResource(if (editing) R.string.mobile_room_schedule_save else R.string.mobile_room_schedule_confirm)) }
                }
            }
            items(rows.orEmpty(), key = { it.id }) { row ->
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    HorizontalDivider()
                    Text(stringResource(R.string.mobile_room_schedule_scheduled, localTime(row.at, zone)), style = MaterialTheme.typography.titleSmall)
                    Text(row.text)
                    Text(stringResource(R.string.mobile_room_schedule_responders, row.responderIds.joinToString { memberNames[it] ?: it }))
                    val warning = when {
                        row.uncertain -> R.string.mobile_linked_uncertain
                        row.status == "review" -> R.string.mobile_room_schedule_review_needed
                        else -> null
                    }
                    warning?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                    if (row != review && row.memberIds != memberNames.keys.toList()) {
                        Text(stringResource(R.string.mobile_room_schedule_changed), color = MaterialTheme.colorScheme.error)
                    }
                    if (row != review && !row.uncertain && row.at <= now) {
                        Text(stringResource(R.string.mobile_room_schedule_waiting), color = MaterialTheme.colorScheme.error)
                    }
                    if (row.readOnly) Text(stringResource(R.string.mobile_room_schedule_readonly))
                    else if (!editing) {
                        if (row.canConfirm && !audience.closed) {
                            TextButton(enabled = ready, onClick = { select(row, edit = false) }) {
                                Text(stringResource(R.string.mobile_room_schedule_review))
                            }
                        }
                        if (control.canEdit(row)) {
                            TextButton(enabled = ready, onClick = { select(row, edit = true) }) {
                                Text(stringResource(R.string.mobile_room_schedule_modify))
                            }
                        }
                        if (!row.uncertain && !audience.closed && mayMoveToComposer) {
                            TextButton(enabled = ready, onClick = { cancellation = Cancellation(row, edit = true) }) {
                                Text(stringResource(R.string.mobile_room_schedule_edit))
                            }
                        }
                        TextButton(enabled = ready, onClick = { cancellation = Cancellation(row, edit = false) }) {
                            Text(stringResource(if (row.uncertain) R.string.mobile_dismiss_70afe9ef else R.string.mobile_room_schedule_cancel))
                        }
                    }
                }
            }
        }
    }

    cancellation?.let { action ->
        val prompt = when {
            action.edit -> R.string.mobile_room_schedule_edit_prompt
            action.row.uncertain -> R.string.mobile_room_schedule_dismiss_prompt
            else -> R.string.mobile_room_schedule_cancel_prompt
        }
        AlertDialog(
            onDismissRequest = { cancellation = null },
            title = { Text(stringResource(prompt)) },
            text = { Text(action.row.text, maxLines = 6) },
            dismissButton = {
                TextButton(onClick = { cancellation = null }) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
            },
            confirmButton = {
                Button(enabled = ready && (!action.edit || mayMoveToComposer), onClick = {
                    request {
                        val next = control.cancel(action.row)
                        if (action.edit) {
                            if (mayMoveToComposer && composer.editCanceledSchedule(action.row.text)) {
                                onDraftChanged()
                                dismiss()
                            } else {
                                canceledText = action.row.text
                            }
                        }
                        next
                    }
                }) { Text(stringResource(R.string.mobile_ok_9ce3bd42)) }
            },
        )
    }
    canceledText?.let { message ->
        AlertDialog(
            onDismissRequest = { canceledText = null },
            title = { Text(stringResource(R.string.mobile_room_schedule_saved_draft)) },
            text = { SelectionContainer { Text(message) } },
            confirmButton = {
                TextButton(onClick = { canceledText = null }) { Text(stringResource(R.string.mobile_a11y_close)) }
            },
        )
    }
}

@Composable
private fun ScheduleTimePicker(at: Long, zone: ZoneId, enabled: Boolean, onSelected: (Long) -> Unit) {
    val context = LocalContext.current
    var pick by remember { mutableStateOf(false) }
    var date by remember { mutableStateOf<LocalDate?>(null) }
    TextButton(enabled = enabled, onClick = { pick = true }) { Text(stringResource(R.string.mobile_room_schedule_when)) }
    if (pick) DisposableEffect(at, zone) {
        val day = OnceDraft(at).date(zone)
        val picker = DatePickerDialog(context, { _, year, month, number ->
            date = LocalDate.of(year, month + 1, number)
        }, day.year, day.monthValue - 1, day.dayOfMonth)
        picker.datePicker.minDate = LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
        picker.setOnDismissListener { pick = false }
        picker.show()
        onDispose { picker.dismiss() }
    }
    date?.let { day ->
        DisposableEffect(day, zone) {
            val draft = OnceDraft(at).stage(day)
            val time = RoutineRules.onceTimeStart(day, draft.time(zone), Instant.now(), zone)
            val picker = TimePickerDialog(context, { _, hour, minute ->
                onSelected(draft.confirm(hour, minute, zone).millis)
            }, time.hour, time.minute, DateFormat.is24HourFormat(context))
            picker.setOnDismissListener { date = null }
            picker.show()
            onDispose { picker.dismiss() }
        }
    }
}
