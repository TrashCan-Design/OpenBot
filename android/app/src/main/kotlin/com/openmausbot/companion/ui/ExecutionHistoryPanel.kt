package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.BranchCheck
import com.openmausbot.companion.core.BranchTarget
import com.openmausbot.companion.core.ExecutionControl
import com.openmausbot.companion.core.ExecutionHistory
import com.openmausbot.companion.core.ExecutionHistoryEntry
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.launch

internal fun historyTime(at: Long) = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.MEDIUM).format(Date(at))

@Composable
internal fun ExecutionHistoryPanel(control: ExecutionControl, onThread: ((String) -> Unit)?, onRefused: () -> Unit) {
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf<ExecutionHistory?>(null) }
    var selected by remember { mutableStateOf<ExecutionHistoryEntry?>(null) }
    var effect by remember { mutableStateOf<ExecutionHistoryEntry?>(null) }
    var pending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var unavailable by remember { mutableStateOf(false) }
    fun request(check: Boolean = false, operation: suspend () -> ExecutionHistory) {
        if (pending) return
        pending = true
        selected = null
        effect = null
        error = null
        scope.launch {
            try {
                page = operation()
            } catch (failure: APIError) {
                page = null
                when ((failure as? APIError.Status)?.code) {
                    401, 403 -> onRefused()
                    404, 405 -> unavailable = true
                    else -> error = if (check) R.string.history_check_error else R.string.mobile_execution_error
                }
            } finally {
                pending = false
            }
        }
    }

    if (unavailable) return
    HorizontalDivider()
    TextButton(enabled = !pending, onClick = {
        if (page == null) request { control.history() } else page = null
    }) { Text(stringResource(if (page == null) R.string.history_show else R.string.history_hide)) }
    if (pending) Text(stringResource(R.string.mobile_loading_33ce4174))
    error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
    val history = page ?: return
    if (history.entries.isEmpty()) Text(stringResource(R.string.history_empty))
    key(history.entries.firstOrNull()?.id) {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(history.entries, key = { it.id }) { entry ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    ExecutionHeading(entry.kind, entry.executor, entry.state)
                    Text(entry.id, style = MaterialTheme.typography.bodySmall)
                    Text(stringResource(R.string.history_ready, historyTime(entry.ready)))
                    entry.started?.let { Text(stringResource(R.string.mobile_step_started, historyTime(it))) }
                    entry.ended?.let { Text(stringResource(R.string.history_ended, historyTime(it))) }
                    entry.handoff?.let { handoff ->
                        val path = listOfNotNull(handoff.root, handoff.parent, handoff.assignment).distinct()
                        Text(path.joinToString(" → "), style = MaterialTheme.typography.bodySmall)
                        Text(stringResource(R.string.history_attempt, handoff.attempt))
                        handoff.activeMs?.let { Text(stringResource(R.string.history_active, it)) }
                    }
                    entry.threadId?.let { thread ->
                        if (onThread != null) TextButton(enabled = !pending, onClick = { onThread(thread) }) {
                            Text(stringResource(R.string.mobile_open_thread))
                        }
                    }
                    DesktopActions(entry.desktopActions)
                    entry.branchChecks?.let { checks ->
                        TextButton(enabled = !pending, onClick = { selected = entry }) {
                            Text(stringResource(R.string.history_check_title))
                        }
                        checks.forEach { Observation(it) }
                    }
                    entry.effectChecks?.let { checks ->
                        TextButton(enabled = !pending, onClick = { effect = entry }) {
                            Text(stringResource(R.string.history_effects))
                        }
                        checks.forEach { EffectObservation(it) }
                    }
                    HorizontalDivider()
                }
            }
        }
    }
    Row {
        if (history.hasNewer) TextButton(enabled = !pending, onClick = { request { history.newer() } }) {
            Text(stringResource(R.string.history_newer))
        }
        if (history.hasOlder) TextButton(enabled = !pending, onClick = { request { history.older() } }) {
            Text(stringResource(R.string.history_older))
        }
    }
    effect?.let { entry ->
        EffectDialog(entry, onDismiss = { effect = null }) { target, signed ->
            request(check = true) { history.checkEffect(entry.id, true, target, signed) }
        }
    }
    selected?.let { entry ->
        CheckBranchDialog(entry, onDismiss = { selected = null }) { target ->
            request(check = true) { history.checkBranch(entry.id, target, confirmed = true) }
        }
    }
}

@Composable
private fun Observation(check: BranchCheck) {
    val result = when (check.observed) {
        null -> R.string.history_unverified
        check.expected -> R.string.history_match
        else -> R.string.history_different
    }
    Text(stringResource(result), style = MaterialTheme.typography.titleSmall)
    Text(historyTime(check.checkedAt))
    Text("${check.repository} · ${check.branch}")
    Text(stringResource(R.string.history_expected, check.expected), style = MaterialTheme.typography.bodySmall)
    check.observed?.let { Text(stringResource(R.string.history_observed, it), style = MaterialTheme.typography.bodySmall) }
}

@Composable
private fun CheckBranchDialog(entry: ExecutionHistoryEntry, onDismiss: () -> Unit, onCheck: (BranchTarget) -> Unit) {
    val latest = entry.branchChecks?.firstOrNull()
    var repository by remember { mutableStateOf(latest?.repository.orEmpty()) }
    var branch by remember { mutableStateOf(latest?.branch.orEmpty()) }
    var expected by remember { mutableStateOf(latest?.expected.orEmpty()) }
    val target = BranchTarget(repository.trim(), branch.trim(), expected.trim().lowercase())
    val keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii)
    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.history_check_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(entry.id, style = MaterialTheme.typography.bodySmall)
                Text(stringResource(R.string.history_notice))
                OutlinedTextField(repository, { repository = it }, singleLine = true, keyboardOptions = keyboard,
                    label = { Text(stringResource(R.string.history_repo)) }, placeholder = { Text(stringResource(R.string.history_repo_example)) })
                OutlinedTextField(branch, { branch = it }, singleLine = true, keyboardOptions = keyboard,
                    label = { Text(stringResource(R.string.history_branch)) })
                OutlinedTextField(expected, { expected = it }, singleLine = true, keyboardOptions = keyboard,
                    label = { Text(stringResource(R.string.history_commit)) })
                if (!target.valid && repository.isNotBlank() && branch.isNotBlank() && expected.isNotBlank()) {
                    Text(stringResource(R.string.history_invalid), color = MaterialTheme.colorScheme.error)
                }
            }
        },
        confirmButton = {
            Button(onClick = { onCheck(target) }, enabled = target.valid) {
                Text(stringResource(R.string.history_check))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
        },
    )
}
