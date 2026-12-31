package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private val digest = Regex("[0-9a-f]{40}")
private val fingerprint = Regex("[0-9a-f]{64}")
private val states = mapOf(
    "pull" to setOf("open", "closed", "merged"),
    "deployment" to setOf("success", "failure", "error", "inactive", "pending", "queued", "in_progress"),
    "workflow" to setOf("success", "failure", "cancelled", "neutral", "skipped", "timed_out", "action_required",
        "stale", "pending", "queued", "in_progress", "waiting", "requested", "startup_failure"),
)
internal val supportedReceipts = setOf("application", "message", "build", "command", "install")

@Serializable
data class GitHubTarget(
    val kind: String,
    val repository: String,
    val reference: String,
    val source: String,
    val target: String,
    val expected: String,
) {
    val valid: Boolean get() = kind in states && BranchTarget(repository, source, expected).valid &&
        reference.matches(Regex("[1-9][0-9]{0,15}")) && reference.toLong() <= 9_007_199_254_740_991L &&
        target.length in 1..240 && target == target.trim() && target.all { it in ' '..'~' } &&
        (kind != "pull" || BranchTarget(repository, target, expected).valid)
}

private fun String?.label() = !isNullOrEmpty() && length <= 240 && this == trim() &&
    !contains(Regex("[\\p{C}\\p{Zl}\\p{Zp}]"))

@Serializable
data class Receipt(
    val step: String,
    val kind: String,
    val reference: String,
    val revision: String,
    val at: Long,
    val result: String,
    val account: String? = null,
    val recipient: String? = null,
    val destination: String? = null,
    val machine: String? = null,
    val directory: String? = null,
    val operation: String? = null,
    val exit: Int? = null,
    val artifacts: List<String>? = null,
    val postcondition: String? = null,
) {
    internal fun validFor(id: String) = step == id && kind in supportedReceipts && reference.label() && revision.label() &&
        result in setOf("confirmed", "failed", "unknown") && when (kind) {
            "application", "message" -> account.label() && recipient.label() && destination.label() &&
                machine == null && directory == null && operation == null && exit == null && artifacts == null && postcondition == null
            else -> machine.label() && directory.label() && operation.label() && postcondition.label() &&
                artifacts != null && artifacts.size <= 8 && artifacts.all { it.label() } && (result != "confirmed" || exit == 0) &&
                account == null && recipient == null && destination == null
        }
}

@Serializable
private data class Envelope(val evidence: Receipt, val signature: String)

fun signedEvidence(signed: String, entry: ExecutionHistoryEntry): Receipt? {
    if (signed.length !in 1..8192 || signed.toByteArray().size > 12_000) return null
    val envelope = runCatching { Json.decodeFromString<Envelope>(signed) }.getOrNull() ?: return null
    if (!envelope.signature.matches(Regex("[a-zA-Z0-9_-]{86}"))) return null
    return envelope.evidence.takeIf { it.validFor(entry.id) && it.kind in entry.receiptKinds && it.at >= (entry.started ?: return null) }
}

@Serializable
data class EffectCheck(
    val checkedAt: Long,
    val request: GitHubTarget? = null,
    val observed: String? = null,
    val state: String? = null,
    val merge: String? = null,
    val evidence: Receipt? = null,
    val issuer: String? = null,
) {
    internal fun validFor(id: String, started: Long): Boolean {
        if (checkedAt !in 1L..8_640_000_000_000_000L) return false
        if (evidence != null) return evidence.validFor(id) && evidence.at in started..checkedAt &&
            issuer != null && fingerprint.matches(issuer) && request == null && observed == null && state == null && merge == null
        if (issuer != null || request == null || !request.valid || (state == "merged") != (merge != null) ||
            (merge != null && !digest.matches(merge))) return false
        return if (observed == null) state == "unknown" else digest.matches(observed) && state in states.getValue(request.kind)
    }
}

@Serializable
internal data class EffectResponse(val effectChecks: List<EffectCheck>)
