package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.SharedFileInspection
import com.openmausbot.companion.core.SharedFileTarget
import com.openmausbot.companion.storage.SharedFileEditJournal
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun SharedFileEditDialog(
    session: Session,
    connectionId: String,
    target: SharedFileTarget,
    journal: SharedFileEditJournal,
    onPending: (String) -> Unit,
    onCompleted: () -> Unit,
    onBack: () -> Unit,
) {
    if (!ownerReadAvailable(session, connectionId, onBack)) return
    val scope = rememberCoroutineScope()
    var inspection by remember(target) { mutableStateOf<SharedFileInspection?>(null) }
    var oldText by remember(target) { mutableStateOf("") }
    var newText by remember(target) { mutableStateOf("") }
    var reviewing by remember(target) { mutableStateOf(false) }
    var busy by remember(target) { mutableStateOf(false) }
    var error by remember(target) { mutableStateOf<Int?>(null) }
    var inspectionRevision by remember(target) { mutableStateOf(0) }

    LaunchedEffect(session, connectionId, target, inspectionRevision) {
        busy = true
        try {
            inspection = session.withOwnerActionClient(connectionId) { it.inspectSharedFile(target) }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            error = R.string.mobile_shared_edit_inspect_error
        } finally {
            busy = false
        }
    }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = { if (!busy) onBack() },
        title = { Text(stringResource(if (reviewing) R.string.mobile_shared_edit_review else R.string.mobile_shared_edit_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(target.path, style = MaterialTheme.typography.titleSmall)
                if (busy) CircularProgressIndicator()
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                inspection?.let { inspected ->
                    if (reviewing) {
                        Text(stringResource(R.string.mobile_shared_edit_confirm_warning))
                        Text(stringResource(R.string.mobile_shared_edit_original), style = MaterialTheme.typography.labelLarge)
                        Text(oldText)
                        Text(stringResource(R.string.mobile_shared_edit_replacement), style = MaterialTheme.typography.labelLarge)
                        Text(newText.ifEmpty { stringResource(R.string.mobile_shared_edit_empty) })
                    } else {
                        Text(stringResource(R.string.mobile_shared_edit_file), style = MaterialTheme.typography.labelLarge)
                        Text(inspected.content)
                        OutlinedTextField(oldText, { oldText = it.take(64 * 1024); error = null },
                            label = { Text(stringResource(R.string.mobile_shared_edit_original)) },
                            modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(newText, { newText = it.take(64 * 1024); error = null },
                            label = { Text(stringResource(R.string.mobile_shared_edit_replacement)) },
                            modifier = Modifier.fillMaxWidth())
                        Text(stringResource(R.string.mobile_shared_edit_exact_hint))
                    }
                }
            }
        },
        confirmButton = {
            if (reviewing) {
                TextButton(enabled = !busy, onClick = {
                    val inspected = inspection ?: return@TextButton
                    if (!inspected.canReplace(oldText, newText)) {
                        reviewing = false
                        error = R.string.mobile_shared_edit_exact_error
                        return@TextButton
                    }
                    busy = true
                    error = null
                    scope.launch {
                        val operationId = UUID.randomUUID().toString()
                        var recorded = false
                        try {
                            if (!journal.begin(connectionId, operationId)) {
                                error = R.string.mobile_shared_edit_pending_error
                                return@launch
                            }
                            recorded = true
                            val receipt = session.withOwnerActionClient(connectionId) {
                                it.commitSharedFileEdit(operationId, target, inspected, oldText, newText)
                            }
                            if (receipt.status == "confirmed") {
                                if (journal.clear(connectionId, operationId)) onCompleted()
                                else onPending(operationId)
                            } else onPending(operationId)
                        } catch (failure: CancellationException) {
                            throw failure
                        } catch (failure: Exception) {
                            if (!recorded) {
                                error = R.string.mobile_shared_edit_pending_error
                            } else {
                                val refusal = failure as? APIError.Status
                                val didNotStart = refusal?.code == 409 && refusal.serverCode == "never_leased" &&
                                    try {
                                        session.withOwnerActionClient(connectionId) { it.sharedFileEditStatus(operationId) }
                                        false
                                    } catch (statusFailure: CancellationException) {
                                        throw statusFailure
                                    } catch (statusFailure: APIError.Status) {
                                        statusFailure.code == 404
                                    } catch (_: Exception) {
                                        false
                                    }
                                val cleared = if (didNotStart) try {
                                    journal.clear(connectionId, operationId)
                                } catch (clearFailure: CancellationException) {
                                    throw clearFailure
                                } catch (_: Exception) {
                                    false
                                } else false
                                if (cleared) {
                                    inspection = null
                                    reviewing = false
                                    error = R.string.mobile_shared_edit_not_started
                                    inspectionRevision++
                                } else onPending(operationId)
                            }
                        } finally {
                            busy = false
                        }
                    }
                }) { Text(stringResource(R.string.mobile_shared_edit_commit)) }
            } else {
                TextButton(enabled = !busy && inspection?.canReplace(oldText, newText) == true,
                    onClick = { reviewing = true }) {
                    Text(stringResource(R.string.mobile_shared_edit_review))
                }
            }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = { if (reviewing) reviewing = false else onBack() }) {
                Text(stringResource(R.string.mobile_owner_read_back))
            }
        },
    )
}

@Composable
internal fun SharedFileEditReceiptDialog(
    session: Session,
    connectionId: String,
    operationId: String,
    journal: SharedFileEditJournal,
    onCleared: (notice: Int?) -> Unit,
    dismiss: () -> Unit,
) {
    if (!ownerReadAvailable(session, connectionId, dismiss)) return
    val scope = rememberCoroutineScope()
    var busy by remember(operationId) { mutableStateOf(false) }
    var confirmClear by remember(operationId) { mutableStateOf(false) }
    var result by remember(operationId) { mutableStateOf<Int?>(null) }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = { if (!busy) dismiss() },
        title = { Text(stringResource(R.string.mobile_shared_edit_receipt_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.mobile_shared_edit_receipt_body))
                Text(operationId, style = MaterialTheme.typography.bodySmall)
                if (busy) CircularProgressIndicator()
                result?.let { Text(stringResource(it)) }
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    result = null
                    scope.launch {
                        try {
                            val receipt = session.withOwnerActionClient(connectionId) { it.sharedFileEditStatus(operationId) }
                            when (receipt.status) {
                                "confirmed", "reviewed" -> {
                                    if (journal.clear(connectionId, operationId)) {
                                        onCleared(if (receipt.status == "reviewed") R.string.mobile_shared_edit_reviewed else null)
                                    } else result = R.string.mobile_shared_edit_pending_error
                                }
                                else -> result = R.string.mobile_shared_edit_uncertain
                            }
                        } catch (failure: CancellationException) {
                            throw failure
                        } catch (_: Exception) {
                            result = R.string.mobile_shared_edit_status_error
                        } finally {
                            busy = false
                        }
                    }
                }) { Text(stringResource(R.string.mobile_shared_edit_check)) }
                if (confirmClear) {
                    Text(stringResource(R.string.mobile_shared_edit_clear_warning))
                    TextButton(enabled = !busy, onClick = {
                        busy = true
                        scope.launch {
                            try {
                                if (journal.clear(connectionId, operationId)) onCleared(null)
                                else result = R.string.mobile_shared_edit_pending_error
                            } catch (failure: CancellationException) {
                                throw failure
                            } catch (_: Exception) {
                                result = R.string.mobile_shared_edit_pending_error
                            } finally {
                                busy = false
                            }
                        }
                    }) { Text(stringResource(R.string.mobile_shared_edit_clear_confirm)) }
                } else {
                    TextButton(enabled = !busy, onClick = { confirmClear = true }) {
                        Text(stringResource(R.string.mobile_shared_edit_clear))
                    }
                }
            }
        },
        confirmButton = { TextButton(enabled = !busy, onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
    )
}
