package com.openmausbot.companion.core

import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.WebSocket
import okhttp3.WebSocketListener

class ViewerHandle internal constructor(
    val botId: String,
    val threadId: String,
    val connectionId: String,
    val controlLeaseId: String,
    internal val destination: Destination,
    private val current: () -> Boolean,
    private val request: (String) -> Call,
    private val connect: (String, WebSocketListener) -> WebSocket,
    private val cleanup: suspend () -> Unit,
    private val leaseHolds: suspend () -> Boolean = { true },
) {
    internal sealed interface Destination {
        data class External(val url: URI) : Destination
        data class Relay(val descriptor: Descriptor) : Destination
    }

    internal data class Descriptor(val id: String) {
        val basePath: String get() = "/vps-viewer/$id/"
        fun path(resource: String): String {
            require(resource == "vnc.html" || resource == "metadata" || resource == "websockify" || resource == "LICENSE.txt" ||
                Regex("(?:core|vendor)/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\\.js").matches(resource))
            return basePath + resource
        }
    }

    private val invalid = AtomicBoolean()
    private val cleaned = AtomicBoolean()
    private val cleanupComplete = CompletableDeferred<Unit>()
    private val calls = ConcurrentHashMap.newKeySet<Call>()
    private val sockets = ConcurrentHashMap.newKeySet<WebSocket>()
    private val listeners = ConcurrentHashMap.newKeySet<() -> Unit>()
    val isOpen: Boolean get() = !invalid.get() && current()
    val externalUrl: URI? get() = (destination as? Destination.External)?.url

    internal fun resource(resource: String): Call {
        check(isOpen) { "This desktop viewer closed." }
        val descriptor = (destination as? Destination.Relay)?.descriptor ?: error("External viewer has no authenticated resources.")
        require(resource != "websockify")
        val call = request(descriptor.path(resource))
        calls.add(call)
        if (!isOpen) { calls.remove(call); call.cancel(); error("This desktop viewer closed.") }
        return call
    }

    internal fun release(call: Call) { calls.remove(call); call.cancel() }

    internal fun socket(listener: WebSocketListener): WebSocket {
        check(isOpen) { "This desktop viewer closed." }
        val descriptor = (destination as? Destination.Relay)?.descriptor ?: error("External viewer has no authenticated resources.")
        val socket = connect(descriptor.path("websockify"), listener)
        sockets.add(socket)
        if (!isOpen) { sockets.remove(socket); socket.cancel(); error("This desktop viewer closed.") }
        return socket
    }

    internal fun release(socket: WebSocket) { sockets.remove(socket); socket.cancel() }

    internal fun onInvalidated(listener: () -> Unit): AutoCloseable {
        listeners.add(listener)
        if (!isOpen && listeners.remove(listener)) listener()
        return AutoCloseable { listeners.remove(listener) }
    }

    suspend fun checkLease(): Boolean {
        val owned = try { isOpen && leaseHolds() }
        catch (error: kotlinx.coroutines.CancellationException) { throw error }
        catch (_: Exception) { false }
        if (!owned) invalidate()
        return owned
    }

    internal fun invalidate() {
        if (!invalid.compareAndSet(false, true)) return
        calls.forEach(Call::cancel)
        sockets.forEach(WebSocket::cancel)
        listeners.toList().forEach { if (listeners.remove(it)) it() }
    }

    suspend fun close() = withContext(NonCancellable) {
        if (cleaned.compareAndSet(false, true)) {
            try {
                invalidate()
                cleanup()
                cleanupComplete.complete(Unit)
            } catch (error: Throwable) {
                cleanupComplete.completeExceptionally(error)
                throw error
            }
        }
        cleanupComplete.await()
    }

    override fun toString(): String = "ViewerHandle(<redacted>)"

    internal companion object {
        fun destination(body: JsonObject): Destination {
            val raw = body["joinUrl"]?.jsonPrimitive?.takeIf { it.isString }?.content
                ?: throw IllegalArgumentException("Missing desktop viewer URL.")
            if (raw.startsWith("/")) {
                val match = Regex("/vps-viewer/([A-Za-z0-9_-]{32})/vnc\\.html").matchEntire(raw)
                    ?: throw IllegalArgumentException("Invalid desktop viewer path.")
                val descriptor = Descriptor(match.groupValues[1])
                val wire = body["viewer"]?.jsonObject ?: throw IllegalArgumentException("Missing authenticated viewer descriptor.")
                fun field(name: String) = wire[name]?.jsonPrimitive?.takeIf { it.isString }?.content
                require(field("id") == descriptor.id && field("basePath") == descriptor.basePath &&
                    field("metadataPath") == descriptor.path("metadata") && field("socketPath") == descriptor.path("websockify"))
                return Destination.Relay(descriptor)
            }
            val url = URI(raw)
            require(url.scheme.equals("https", ignoreCase = true) && !url.host.isNullOrEmpty() &&
                url.rawUserInfo == null && url.port != 0 && url.port <= 65_535 &&
                raw.none { it == '\\' || it <= ' ' || it == '\u007f' })
            return Destination.External(url)
        }
    }
}
