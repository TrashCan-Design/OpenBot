package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

enum class UsageGrouping(val wire: String) {
    BOT("bot"), MODEL("model"), USER("user"), DAY("day"), ENGINE("engine"), ROUTINE("routine"),
}

@Serializable
data class UsageGroup(
    val key: String,
    val label: String,
    val turns: Int,
    val input: Long,
    val output: Long,
    val cachedInput: Long,
    val costUsd: Double?,
    val estimatedUsd: Double?,
    val unpriced: Int,
    val billableUsd: Double?,
) {
    val valid: Boolean get() = key.length in 1..256 && label.length in 1..256 &&
        turns >= 0 && input >= 0 && output >= 0 && cachedInput >= 0 && unpriced in 0..turns &&
        listOf(costUsd, estimatedUsd, billableUsd).all { it == null || (it.isFinite() && it >= 0) }
}

@Serializable
data class UsageReport(
    val from: String,
    val to: String,
    val groupBy: String,
    val groups: List<UsageGroup>,
    val total: UsageGroup,
) {
    internal fun checked(grouping: UsageGrouping): UsageReport {
        if (groupBy != grouping.wire || groups.size > 10_000 || !total.valid || groups.any { !it.valid }) {
            throw APIError.Transport("Unable to verify usage data.")
        }
        return this
    }
}
