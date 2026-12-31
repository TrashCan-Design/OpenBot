package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.EffectCheck
import com.openmausbot.companion.core.ExecutionHistoryEntry
import com.openmausbot.companion.core.GitHubTarget
import com.openmausbot.companion.core.signedEvidence

private val types = mapOf(
    "pull" to R.string.history_pull,
    "deployment" to R.string.history_deployment,
    "workflow" to R.string.history_workflow,
    "receipt" to R.string.history_receipt,
)

@Composable
internal fun EffectObservation(check: EffectCheck) {
    val style = MaterialTheme.typography.bodySmall
    check.request?.let { item ->
        val result = when (check.observed) {
            null -> R.string.history_unresolved
            item.expected -> R.string.history_matched
            else -> R.string.history_mismatch
        }
        Text("${stringResource(types.getValue(item.kind))} · ${item.reference} · ${check.state}", style = MaterialTheme.typography.titleSmall)
        Text(stringResource(result))
        Text("${item.repository} · ${item.source} → ${item.target}", style = style)
        Text(stringResource(R.string.history_expected, item.expected), style = style)
        check.observed?.let { Text(stringResource(R.string.history_observed, it), style = style) }
        check.merge?.let { Text(stringResource(R.string.history_merge, it), style = style) }
    }
    check.evidence?.let { item ->
        Text("${item.kind} · ${item.result} · ${item.reference}", style = MaterialTheme.typography.titleSmall)
        Text(historyTime(item.at) + " · " + item.revision, style = style)
        if (item.machine != null) {
            Text("${item.machine} · ${item.directory} · ${item.operation}", style = style)
            Text(stringResource(R.string.history_exit, item.exit?.toString() ?: "—"), style = style)
            item.artifacts?.forEach { Text(it, style = style) }
            Text(item.postcondition.orEmpty(), style = style)
        } else {
            Text("${item.destination} · ${item.account} → ${item.recipient}", style = style)
        }
        Text(stringResource(R.string.history_issuer, check.issuer.orEmpty()), style = style)
    }
    Text(historyTime(check.checkedAt), style = style)
}

@Composable
internal fun EffectDialog(entry: ExecutionHistoryEntry, onDismiss: () -> Unit, onCheck: (GitHubTarget?, String?) -> Unit) {
    val latest = entry.effectChecks?.firstOrNull()?.request
    var kind by remember { mutableStateOf(latest?.kind ?: "pull") }
    var expanded by remember { mutableStateOf(false) }
    var repository by remember { mutableStateOf(latest?.repository.orEmpty()) }
    var source by remember { mutableStateOf(latest?.source.orEmpty()) }
    var target by remember { mutableStateOf(latest?.target.orEmpty()) }
    var expected by remember { mutableStateOf(latest?.expected.orEmpty()) }
    var reference by remember { mutableStateOf(latest?.reference.orEmpty()) }
    var signed by remember { mutableStateOf("") }
    val receipt = kind == "receipt"
    val request = GitHubTarget(kind, repository.trim(), reference.trim(), source.trim(), target.trim(), expected.trim().lowercase())
    val keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii)
    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.history_effects)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(entry.id, style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { expanded = true }) { Text(stringResource(types.getValue(kind)) + " ▾") }
                DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
                    types.forEach { (value, label) ->
                        if (value != "receipt" || entry.receiptKinds.isNotEmpty()) {
                            DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = {
                                if (kind != value) {
                                    target = ""
                                    reference = ""
                                    signed = ""
                                    kind = value
                                }
                                expanded = false
                            })
                        }
                    }
                }
                if (receipt) {
                    Text(stringResource(R.string.history_receipt_notice, entry.receiptKinds.joinToString()))
                    OutlinedTextField(signed, { signed = it }, maxLines = 5, keyboardOptions = keyboard,
                        label = { Text(stringResource(R.string.history_receipt)) })
                } else {
                    Text(stringResource(R.string.history_evidence_notice))
                    OutlinedTextField(repository, { repository = it }, singleLine = true, keyboardOptions = keyboard,
                        label = { Text(stringResource(R.string.history_repo)) })
                    OutlinedTextField(reference, { reference = it }, singleLine = true, keyboardOptions = keyboard,
                        label = { Text(stringResource(R.string.history_reference)) })
                    OutlinedTextField(source, { source = it }, singleLine = true, keyboardOptions = keyboard,
                        label = { Text(stringResource(R.string.history_source)) })
                    val destination = when (kind) {
                        "pull" -> R.string.history_base
                        "workflow" -> R.string.history_workflow_path
                        else -> R.string.history_environment
                    }
                    OutlinedTextField(target, { target = it }, singleLine = true, keyboardOptions = keyboard,
                        label = { Text(stringResource(destination)) })
                    OutlinedTextField(expected, { expected = it }, singleLine = true, keyboardOptions = keyboard,
                        label = { Text(stringResource(R.string.history_commit)) })
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { if (receipt) onCheck(null, signed) else onCheck(request, null) },
                enabled = if (receipt) signedEvidence(signed, entry) != null else request.valid,
            ) { Text(stringResource(if (receipt) R.string.history_verify else R.string.history_check)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.mobile_cancel_77dfd213)) } },
    )
}
