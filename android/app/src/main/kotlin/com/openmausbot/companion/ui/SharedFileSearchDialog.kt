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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.SharedFileTarget
import com.openmausbot.companion.core.SharedTextComputer
import com.openmausbot.companion.core.SharedTextSearchResult
import com.openmausbot.companion.storage.SharedFileEditJournal
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun SharedFileSearchDialog(session: Session, connectionId: String, dismiss: () -> Unit) {
    if (!ownerReadAvailable(session, connectionId, dismiss)) return
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val journal = remember(context) { SharedFileEditJournal(context) }
    var journalReady by remember(connectionId) { mutableStateOf(false) }
    var journalFailed by remember(connectionId) { mutableStateOf(false) }
    var pendingOperation by remember(connectionId) { mutableStateOf<String?>(null) }
    var editNotice by remember(connectionId) { mutableStateOf<Int?>(null) }
    var editTarget by remember(connectionId) { mutableStateOf<SharedFileTarget?>(null) }
    var computers by remember(connectionId) { mutableStateOf<List<SharedTextComputer>?>(null) }
    var computerId by remember(connectionId) { mutableStateOf<String?>(null) }
    var folderId by remember(connectionId) { mutableStateOf<String?>(null) }
    var pattern by remember(connectionId) { mutableStateOf("") }
    var result by remember(connectionId) { mutableStateOf<SharedTextSearchResult?>(null) }
    var loading by remember(connectionId) { mutableStateOf(true) }
    var error by remember(connectionId) { mutableStateOf<Int?>(null) }
    var revision by remember(connectionId) { mutableStateOf(0) }
    val selected = computers.orEmpty().firstNotNullOfOrNull { computer ->
        computer.scopes.folders.firstOrNull { computer.id == computerId && it.id == folderId }
            ?.let { computer to it }
    }

    LaunchedEffect(journal, connectionId) {
        try {
            pendingOperation = journal.pending(connectionId)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            journalFailed = true
        } finally {
            journalReady = true
        }
    }

    LaunchedEffect(session, connectionId, revision, journalReady, journalFailed, pendingOperation) {
        if (!journalReady || journalFailed || pendingOperation != null) return@LaunchedEffect
        loading = true
        error = null
        result = null
        try {
            val listed = session.withShareClient(connectionId) { it.sharedTextFolders() }
            computers = listed
            if (listed.none { computer -> computer.id == computerId &&
                    computer.scopes.folders.any { it.id == folderId }
                }
            ) {
                computerId = null
                folderId = null
            }
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
            else error = R.string.mobile_shared_search_error
        } catch (_: Exception) {
            error = R.string.mobile_shared_search_error
        } finally {
            loading = false
        }
    }

    if (!journalReady) {
        AlertDialog(properties = privateDialog, modifier = privateDialogBounds, onDismissRequest = dismiss,
            title = { Text(stringResource(R.string.mobile_shared_search_title)) },
            text = { CircularProgressIndicator() },
            confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } })
        return
    }
    if (journalFailed) {
        AlertDialog(properties = privateDialog, modifier = privateDialogBounds, onDismissRequest = dismiss,
            title = { Text(stringResource(R.string.mobile_shared_edit_receipt_title)) },
            text = { Text(stringResource(R.string.mobile_shared_edit_pending_error)) },
            confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } })
        return
    }
    pendingOperation?.let { operationId ->
        SharedFileEditReceiptDialog(session, connectionId, operationId, journal,
            onCleared = { notice ->
                editNotice = notice
                result = null
                pendingOperation = null
            }, dismiss = dismiss)
        return
    }
    editTarget?.let { target ->
        SharedFileEditDialog(session, connectionId, target, journal,
            onPending = { pendingOperation = it; editTarget = null },
            onCompleted = { editTarget = null; revision++ },
            onBack = { editTarget = null })
        return
    }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_shared_search_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                editNotice?.let { Text(stringResource(it)) }
                TextButton(onClick = { revision++ }, enabled = !loading) {
                    Text(stringResource(R.string.mobile_shared_search_refresh))
                }
                if (loading) CircularProgressIndicator()
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                val choice = selected
                if (choice == null) {
                    if (computers?.isEmpty() == true) Text(stringResource(R.string.mobile_shared_search_empty_folders))
                    computers.orEmpty().forEach { computer ->
                        computer.scopes.folders.forEach { folder ->
                            TextButton(onClick = {
                                computerId = computer.id
                                folderId = folder.id
                                pattern = ""
                                result = null
                                error = null
                            }, modifier = Modifier.fillMaxWidth()) {
                                Text(stringResource(R.string.mobile_shared_search_folder, computer.name, folder.name))
                            }
                        }
                    }
                } else {
                    TextButton(onClick = { computerId = null; folderId = null; result = null; error = null }) {
                        Text(stringResource(R.string.mobile_owner_read_back))
                    }
                    Text(stringResource(R.string.mobile_shared_search_folder, choice.first.name, choice.second.name),
                        style = MaterialTheme.typography.titleSmall)
                    OutlinedTextField(
                        value = pattern,
                        onValueChange = { pattern = it.take(256); result = null; error = null },
                        label = { Text(stringResource(R.string.mobile_shared_search_pattern)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    TextButton(
                        enabled = !loading && pattern.isNotBlank() && pattern.none { it == '\r' || it == '\n' || it == '\u0000' },
                        onClick = {
                            val requestedComputer = choice.first.id
                            val requestedFolder = choice.second.id
                            val requestedPattern = pattern
                            editNotice = null
                            loading = true
                            result = null
                            error = null
                            scope.launch {
                                try {
                                    val found = session.withShareClient(connectionId) {
                                        it.searchSharedText(requestedComputer, requestedFolder, requestedPattern)
                                    }
                                    if (computerId == requestedComputer && folderId == requestedFolder && pattern == requestedPattern) {
                                        result = found
                                    }
                                } catch (failure: CancellationException) {
                                    throw failure
                                } catch (failure: APIError) {
                                    if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
                                    else error = R.string.mobile_shared_search_unavailable
                                } catch (_: Exception) {
                                    error = R.string.mobile_shared_search_unavailable
                                } finally {
                                    loading = false
                                }
                            }
                        },
                    ) { Text(stringResource(R.string.mobile_shared_search_action)) }
                    result?.let { answer ->
                        if (answer.matches.isEmpty()) Text(stringResource(R.string.mobile_shared_search_no_matches))
                        if (choice.second.write && !choice.first.atomicFileReplace && answer.matches.isNotEmpty()) {
                            Text(stringResource(R.string.mobile_shared_edit_desktop_required))
                        }
                        if (answer.matches.any { !it.editable }) {
                            Text(stringResource(R.string.mobile_shared_edit_file_type))
                        }
                        answer.matches.forEach { match ->
                            TextButton(onClick = {
                                if (choice.first.canEdit(choice.second, match)) {
                                    editTarget = SharedFileTarget(choice.first.id, choice.second.id, match.path)
                                }
                            }, enabled = choice.first.canEdit(choice.second, match)) {
                                Text(stringResource(R.string.mobile_shared_search_match, match.path, match.line),
                                    style = MaterialTheme.typography.titleSmall)
                            }
                            Text(match.excerpt, style = MaterialTheme.typography.bodySmall)
                        }
                        if (answer.truncated) Text(stringResource(R.string.mobile_shared_search_truncated))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
    )
}
