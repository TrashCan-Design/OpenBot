package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val MAX_CURSOR = 9_007_199_254_740_991L
private val timestamp = 0L..8_640_000_000_000_000L
private val revision = Regex("[a-f0-9]{40}")
private val repositoryName = Regex("[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}")
private val branchName = Regex("[A-Za-z0-9_][A-Za-z0-9_./-]{0,239}")
private val dependency = Regex("[A-Za-z0-9_-]{1,128}")
private val finished = setOf("completed", "failed", "cancelled", "expired", "uncertain")

private fun invalidHistory(): Nothing = throw APIError.Transport("Invalid execution history.")

data class BranchTarget(val repository: String, val branch: String, val expected: String) {
    val valid: Boolean get() = repositoryName.matches(repository) && !repository.endsWith("/.") &&
        !repository.endsWith("/..") && branchName.matches(branch) && ".." !in branch &&
        branch.split('/').all { it.isNotEmpty() && !it.startsWith(".") && !it.endsWith(".") && !it.endsWith(".lock") } &&
        revision.matches(expected)
}

@Serializable
data class BranchCheck(
    val repository: String,
    val branch: String,
    val expected: String,
    val observed: String?,
    val checkedAt: Long,
) {
    val target: BranchTarget get() = BranchTarget(repository, branch, expected)
    internal val valid: Boolean get() = target.valid && (observed == null || revision.matches(observed)) && checkedAt in timestamp
}

@Serializable
data class ExecutionHandoff(
    val root: String,
    val assignment: String,
    val parent: String? = null,
    val attempt: Int,
    val activeMs: Long? = null,
) {
    internal val valid: Boolean get() = listOfNotNull(root, assignment, parent).all(dependency::matches) &&
        attempt > 0 && (activeMs == null || activeMs in 0..MAX_CURSOR)
}

@Serializable
data class ExecutionHistoryEntry(
    val id: String,
    val kind: String,
    val executor: String,
    val state: String,
    val ready: Long,
    val started: Long? = null,
    val ended: Long? = null,
    val threadId: String? = null,
    val handoff: ExecutionHandoff? = null,
    val effectChecks: List<EffectCheck>? = null,
    val receiptKinds: List<String> = emptyList(),
    val branchChecks: List<BranchCheck>? = null,
    val desktopActions: List<DesktopAction> = emptyList(),
) {
    internal val valid: Boolean get() = ExecutionStatus.stepId.matches(id) &&
        listOfNotNull(ready, started, ended).all { it in timestamp } &&
        desktopActions.validFor(kind, executor, started) &&
        (threadId == null || dependency.matches(threadId)) && (handoff == null || handoff.valid) &&
        receiptKinds.distinct() == receiptKinds && receiptKinds.all { it in supportedReceipts } &&
        (if (effectChecks == null) receiptKinds.isEmpty() else (kind == "turn" && started != null && state in finished &&
            effectChecks.size <= 5 && effectChecks.all { it.validFor(id, started) })) &&
        (branchChecks == null || (kind == "turn" && started != null && state in finished &&
            branchChecks.size <= 5 && branchChecks.all { it.valid }))
}

@Serializable
internal data class ExecutionHistoryPage(val entries: List<ExecutionHistoryEntry>, val before: Long? = null) {
    fun checked(cursor: Long?): ExecutionHistoryPage {
        if (entries.size > 50 || entries.distinctBy { it.id }.size != entries.size || entries.any { !it.valid } ||
            (before != null && (entries.isEmpty() || before !in 1..MAX_CURSOR || (cursor != null && before >= cursor)))
        ) invalidHistory()
        return this
    }
}

@Serializable
internal data class ExecutionBranchResponse(val branchChecks: List<BranchCheck>)

class ExecutionHistory internal constructor(
    private val control: ExecutionControl,
    private val page: ExecutionHistoryPage,
    private val cursors: List<Long> = emptyList(),
) {
    val entries: List<ExecutionHistoryEntry> get() = page.entries
    val hasOlder: Boolean get() = page.before != null
    val hasNewer: Boolean get() = cursors.isNotEmpty()

    suspend fun older(): ExecutionHistory {
        val before = requireNotNull(page.before)
        return ExecutionHistory(control, control.checked { executionHistory(before) }, cursors + before)
    }

    suspend fun newer(): ExecutionHistory {
        require(hasNewer)
        val previous = cursors.dropLast(1)
        return ExecutionHistory(control, control.checked { executionHistory(previous.lastOrNull()) }, previous)
    }

    suspend fun checkEffect(
        id: String, confirmed: Boolean, request: GitHubTarget? = null, signed: String? = null,
    ): ExecutionHistory {
        val entry = requireNotNull(entries.singleOrNull { it.id == id })
        require(confirmed && entry.effectChecks != null && (request == null) != (signed == null))
        val evidence = signed?.let { requireNotNull(signedEvidence(it, entry)) }
        val body = buildJsonObject {
            put("id", id)
            put("confirmed", true)
            if (request != null) {
                require(request.valid)
                put("action", "checkGitHubResult")
                put("request", Json.encodeToJsonElement(request))
            } else {
                put("action", "verifyReceipt")
                put("signed", requireNotNull(signed))
            }
        }
        val checks = control.checked { checkExecutionEffect(body) }.effectChecks
        val latest = checks.firstOrNull() ?: invalidHistory()
        val updated = entry.copy(effectChecks = checks)
        if (!updated.valid || latest.request != request || latest.evidence != evidence) invalidHistory()
        return ExecutionHistory(control, page.copy(entries = entries.map { if (it.id == id) updated else it }), cursors)
    }

    suspend fun checkBranch(id: String, target: BranchTarget, confirmed: Boolean): ExecutionHistory {
        val entry = requireNotNull(entries.singleOrNull { it.id == id })
        require(confirmed && target.valid && entry.branchChecks != null)
        val body = buildJsonObject {
            put("action", "checkGitHubBranch")
            put("id", id)
            put("confirmed", true)
            put("repository", target.repository)
            put("branch", target.branch)
            put("expected", target.expected)
        }
        val checks = control.checked { checkExecutionBranch(body) }.branchChecks
        if (checks.firstOrNull()?.target != target || checks.size > 5 || checks.any { !it.valid }) invalidHistory()
        val updated = entries.map { if (it.id == id) it.copy(branchChecks = checks) else it }
        return ExecutionHistory(control, page.copy(entries = updated), cursors)
    }
}
