package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.DesktopAction
import com.openmausbot.companion.core.ExecutionControl
import com.openmausbot.companion.core.ExecutionLimit
import com.openmausbot.companion.core.ExecutionPolicy
import com.openmausbot.companion.core.ExecutionStep
import com.openmausbot.companion.core.RoutineExecution
import com.openmausbot.companion.core.RoutineInput
import com.openmausbot.companion.core.Session
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.launch

internal data class RoutineLimitsDraft(
    val original: Map<ExecutionLimit, String>,
    val values: Map<ExecutionLimit, String> = original,
) {
    constructor(seed: RoutineExecution?) : this(
        RoutineExecution.fields.associateWith { seed?.get(it)?.toString().orEmpty() },
    )

    val modified: Boolean get() = original != values
    val valid: Boolean get() = values.all { (key, text) -> key.accepts(text, inherit = true) }

    fun applyTo(input: RoutineInput): RoutineInput {
        if (!modified) return input
        require(valid)
        val limits = RoutineExecution(
            queueMinutes = values[ExecutionLimit.QUEUE]?.toIntOrNull(),
            approvalMinutes = values[ExecutionLimit.APPROVAL]?.toIntOrNull(),
            graceMinutes = values[ExecutionLimit.GRACE]?.toIntOrNull(),
            retentionMinutes = values[ExecutionLimit.RETENTION]?.toIntOrNull(),
        )
        val clear = limits == RoutineExecution()
        return input.copy(execution = limits.takeUnless { clear }, clearExecution = clear)
    }

    companion object {
        val Saver = listSaver<RoutineLimitsDraft, String>(
            save = { draft ->
                RoutineExecution.fields.flatMap { listOf(draft.original.getValue(it), draft.values.getValue(it)) }
            },
            restore = { saved ->
                val fields = RoutineExecution.fields
                RoutineLimitsDraft(
                    fields.zip(saved.filterIndexed { index, _ -> index % 2 == 0 }).toMap(),
                    fields.zip(saved.filterIndexed { index, _ -> index % 2 == 1 }).toMap(),
                )
            },
        )
    }
}

internal fun ExecutionPolicy.withLimits(inputs: Map<ExecutionLimit, String>): ExecutionPolicy? {
    if (!ExecutionLimit.entries.all { it.accepts(inputs[it].orEmpty(), inherit = false) }) return null
    return copy(
        executionMinutes = inputs.getValue(ExecutionLimit.ACTIVE).toInt(),
        queueMinutes = inputs.getValue(ExecutionLimit.QUEUE).toInt(),
        approvalMinutes = inputs.getValue(ExecutionLimit.APPROVAL).toInt(),
        graceMinutes = inputs.getValue(ExecutionLimit.GRACE).toInt(),
        disconnectMinutes = inputs.getValue(ExecutionLimit.DISCONNECT).toInt(),
        retentionMinutes = inputs.getValue(ExecutionLimit.RETENTION).toInt(),
    )
}

@Composable
internal fun ExecutionFields(
    values: Map<ExecutionLimit, String>,
    defaults: ExecutionPolicy? = null,
    enabled: Boolean,
    onChange: (Map<ExecutionLimit, String>) -> Unit,
) {
    Text(stringResource(R.string.mobile_execution_limits), style = MaterialTheme.typography.labelLarge)
    for ((limit, text) in values) {
        val title = when (limit) {
            ExecutionLimit.ACTIVE -> R.string.mobile_execution_active
            ExecutionLimit.QUEUE -> R.string.mobile_execution_queue
            ExecutionLimit.APPROVAL -> R.string.mobile_execution_approval
            ExecutionLimit.GRACE -> R.string.mobile_execution_grace
            ExecutionLimit.DISCONNECT -> R.string.mobile_execution_disconnect
            ExecutionLimit.RETENTION -> R.string.mobile_execution_retention
        }
        OutlinedTextField(
            value = text,
            onValueChange = { onChange(values + (limit to it)) },
            enabled = enabled,
            label = { Text(stringResource(title)) },
            supportingText = {
                val range = limit.minutes
                val inherited = defaults?.let { stringResource(R.string.mobile_execution_default, it[limit]) }
                Text(listOfNotNull("${range.first}–${range.last}", inherited).joinToString(" · "))
            },
            singleLine = true,
            isError = !limit.accepts(text, inherit = defaults != null),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
internal fun ExecutionSettings(session: Session, connectionId: String, name: String, onThread: ((String) -> Unit)? = null) {
    key(session, connectionId) {
        var control by remember { mutableStateOf<ExecutionControl?>(null) }
        LaunchedEffect(session) { control = session.executionControl(connectionId) }
        val current = control
        if (current != null) {
            SettingsSection(stringResource(R.string.mobile_execution_title, name)) {
                val state by session.state.collectAsState()
                val connected by session.connection.collectAsState()
                val status by session.status.collectAsState()
                val open = onThread?.takeIf { connected?.id == connectionId && status == Session.Status.Live }?.let { navigate ->
                    { id: String ->
                        if (session.connection.value?.id == connectionId && session.status.value == Session.Status.Live) navigate(id)
                    }
                }
                ExecutionPanel(current, state, open, onChanged = { control = it })
                key(current) {
                    ExecutionHistoryPanel(current, open) { control = null }
                    OwnerDeviceSettings(current) { control = null }
                }
            }
        }
    }
}

@Composable
private fun ExecutionPanel(control: ExecutionControl, snapshot: CompanionState, onThread: ((String) -> Unit)?, onChanged: (ExecutionControl?) -> Unit) {
    val scope = rememberCoroutineScope()
    val status = control.status
    var expanded by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf(false) }
    var error by remember(control) { mutableStateOf<Int?>(null) }
    var verified by remember(control) { mutableStateOf<String?>(null) }
    var releaseCandidate by remember(control) { mutableStateOf<String?>(null) }
    val initial = remember(control) { ExecutionLimit.entries.associateWith { status.policy[it].toString() } }
    var limits by remember(control) { mutableStateOf(initial) }
    var flags by remember(control) { mutableStateOf(status.policy) }
    val dirty = limits != initial || flags != status.policy
    val validPolicy = flags.withLimits(limits)
    val enabled = !pending && error == null

    fun request(recovery: Boolean = false, operation: suspend () -> ExecutionControl) {
        if (pending) return
        pending = true
        verified = null
        error = null
        scope.launch {
            try {
                onChanged(operation())
            } catch (failure: APIError) {
                when ((failure as? APIError.Status)?.code) {
                    401, 403, 404 -> onChanged(null)
                    409 -> error = if (recovery) R.string.mobile_execution_recheck else R.string.mobile_execution_conflict
                    else -> error = if (recovery) R.string.mobile_execution_recheck else R.string.mobile_execution_error
                }
            } finally {
                pending = false
            }
        }
    }

    val primaryLabel = when (status.primary) {
        "unconfigured" -> R.string.mobile_execution_unconfigured
        "online" -> R.string.mobile_execution_online
        "offline" -> R.string.mobile_execution_offline
        else -> R.string.mobile_execution_unknown
    }
    Text(stringResource(primaryLabel))
    val laptop = status.laptop
    if (laptop != null && status.primary == "online") {
        val reason = when (laptop.state) {
            "locked" -> R.string.mobile_laptop_locked
            "busy" -> R.string.mobile_laptop_busy
            "unavailable" -> R.string.mobile_laptop_unavailable
            "disconnected" -> R.string.mobile_laptop_disconnected
            "unenrolled" -> R.string.mobile_laptop_unenrolled
            else -> null
        }
        reason?.let { Text(stringResource(it)) }
    }
    if (laptop != null && laptop.active > 0) {
        Text(stringResource(R.string.mobile_laptop_active, laptop.active, status.queued))
    } else {
        val activity = if (status.active) R.string.mobile_execution_running else R.string.mobile_execution_idle
        Text(stringResource(activity, status.queued))
    }
    if (status.policy.paused) Text(stringResource(R.string.mobile_execution_paused))
    if (status.uncertain.isNotEmpty()) Text(stringResource(R.string.mobile_execution_blocked))
    error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
    Row {
        TextButton(
            enabled = !pending && !dirty,
            onClick = { request { control.refresh() } },
        ) { Text(stringResource(R.string.mobile_refresh_56e3badc)) }
        TextButton(
            enabled = !pending && !dirty,
            onClick = {
                expanded = !expanded
                verified = null
            },
        ) {
            Text(stringResource(if (expanded) R.string.mobile_hide_34d8b60f else R.string.mobile_settings_c7f73bb5))
        }
    }
    if (status.steps.isNotEmpty()) {
        TextButton(onClick = { details = !details }) {
            Text(stringResource(R.string.mobile_step_details))
        }
        if (details) {
            status.steps.forEach { StepDetails(it, snapshot, onThread) }
            if (status.queued > 32) Text(stringResource(R.string.mobile_step_queue_limit))
        }
    }
    if (!expanded) return
    SwitchRow(stringResource(R.string.mobile_execution_pause), flags.paused, enabled) {
        flags = flags.copy(paused = it)
        verified = null
    }
    SwitchRow(stringResource(R.string.mobile_execution_agy), flags.agyEnabled, enabled) {
        flags = flags.copy(agyEnabled = it)
        verified = null
    }
    ExecutionFields(limits, enabled = enabled) {
        limits = it
        verified = null
    }
    if (dirty) {
        Row {
            Button(
                enabled = enabled && validPolicy != null,
                onClick = { validPolicy?.let { request { control.save(it) } } },
            ) { Text(stringResource(R.string.mobile_save_efc007a3)) }
            TextButton(
                enabled = !pending,
                onClick = {
                    flags = status.policy
                    limits = initial
                },
            ) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
        }
    }
    for (id in status.uncertain) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val interrupted = status.steps.firstOrNull { it.id == id }
            if (interrupted == null) Text(id, style = MaterialTheme.typography.bodySmall)
            else StepDetails(interrupted, snapshot, onThread)
            SwitchRow(stringResource(R.string.mobile_execution_confirm), verified == id, enabled && !dirty) {
                verified = if (it) id else null
            }
            Button(
                enabled = enabled && !dirty && verified == id,
                onClick = { releaseCandidate = id },
            ) { Text(stringResource(R.string.mobile_execution_release)) }
        }
    }
    releaseCandidate?.let { id ->
        var remaining by remember(id) { mutableStateOf("") }
        var skip by remember(id) { mutableStateOf(false) }
        val interrupted = status.steps.firstOrNull { it.id == id }
        AlertDialog(
            onDismissRequest = { if (!pending) releaseCandidate = null },
            title = { Text(stringResource(R.string.mobile_execution_release_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.mobile_execution_release_review))
                    interrupted?.let { StepDetails(it, snapshot) }
                    if (interrupted?.recoverableTurn == true && !skip) {
                        OutlinedTextField(
                            value = remaining,
                            onValueChange = { if (it.length <= 2000) remaining = it },
                            enabled = !pending,
                            maxLines = 4,
                            label = { Text(stringResource(R.string.mobile_execution_remaining)) },
                        )
                    }
                    if (interrupted?.teamReview == true && remaining.isBlank()) {
                        SwitchRow(stringResource(R.string.mobile_execution_skip), skip, !pending) { skip = it }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !pending && !dirty && error == null && verified == id && id in status.uncertain,
                    onClick = {
                        releaseCandidate = null
                        request(recovery = true) { control.reconcile(id, confirmedStopped = true, skip = skip, remainingWork = remaining.takeIf { it.isNotBlank() }) }
                    },
                ) { Text(stringResource(if (remaining.isNotBlank()) R.string.mobile_execution_continue else R.string.mobile_execution_release)) }
            },
            dismissButton = {
                TextButton(onClick = { releaseCandidate = null }, enabled = !pending) {
                    Text(stringResource(R.string.mobile_cancel_77dfd213))
                }
            },
        )
    }
}

@Composable
internal fun ExecutionHeading(kindName: String, executorName: String, stateName: String) {
    val kind = when (kindName) {
        "turn" -> R.string.mobile_step_turn
        "helper" -> R.string.mobile_step_helper
        "agy" -> R.string.mobile_step_agy
        else -> R.string.mobile_step_unknown
    }
    val executor = when (executorName) {
        "main" -> R.string.mobile_step_main
        "second" -> R.string.mobile_step_second
        "laptop" -> R.string.mobile_step_laptop
        else -> R.string.mobile_step_unknown
    }
    val state = when (stateName) {
        "queued" -> R.string.mobile_step_queued
        "paused" -> R.string.mobile_step_paused
        "blocked" -> R.string.mobile_step_reconcile
        "offlineRequired" -> R.string.mobile_step_offline
        "approval" -> R.string.mobile_step_approval
        "running" -> R.string.mobile_step_running
        "uncertain" -> R.string.mobile_step_uncertain
        "parked" -> R.string.history_parked
        "completed" -> R.string.history_completed
        "cancelled" -> R.string.history_cancelled
        "expired" -> R.string.history_expired
        "failed" -> R.string.history_failed
        else -> R.string.mobile_step_unknown
    }
    Text("${stringResource(kind)} · ${stringResource(executor)}", style = MaterialTheme.typography.titleSmall)
    Text(stringResource(state))
}

@Composable
private fun StepDetails(step: ExecutionStep, snapshot: CompanionState, onThread: ((String) -> Unit)? = null) {
    val activity = remember(step, snapshot) { step.activity(snapshot) }
    val formatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.LONG)
        .withZone(ZoneId.systemDefault())
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        ExecutionHeading(step.kind, step.executor, step.state)
        step.started?.let { Text(stringResource(R.string.mobile_step_started, formatter.format(Instant.ofEpochMilli(it)))) }
        step.deadline?.let { Text(stringResource(R.string.mobile_step_deadline, formatter.format(Instant.ofEpochMilli(it)))) }
        step.threadId?.let { id ->
            val title = activity.conversation?.let { (name, task) -> "$name · $task" } ?: id
            if (onThread == null) Text(stringResource(R.string.mobile_step_thread, title))
            else TextButton(onClick = { onThread(id) }) { Text(stringResource(R.string.mobile_step_thread, title)) }
        }
        step.runId?.let { id ->
            Text(stringResource(R.string.mobile_step_run, activity.routineName?.let { "$it · $id" } ?: id))
        }
        DesktopActions(step.desktopActions, formatter)
        Text(step.id, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun DesktopActions(
    actions: List<DesktopAction>,
    formatter: DateTimeFormatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.LONG)
        .withZone(ZoneId.systemDefault()),
) {
    if (actions.isEmpty()) return
    Text(stringResource(R.string.mobile_execution_recent_actions), style = MaterialTheme.typography.titleSmall)
    actions.forEach { action ->
        val outcome = when (action.result) {
            "completed" -> R.string.mobile_execution_action_completed
            "failed" -> R.string.mobile_execution_action_failed
            else -> R.string.mobile_execution_action_unverified
        }
        Text(stringResource(R.string.mobile_execution_action_row, action.tool,
            formatter.format(Instant.ofEpochMilli(action.authorizedAt)), stringResource(outcome)))
    }
    Text(stringResource(R.string.mobile_execution_action_warning), style = MaterialTheme.typography.bodySmall)
}
