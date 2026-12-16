package com.openmausbot.companion.core

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

class DesktopViewerRelay(
    private val handle: ViewerHandle,
    private val scope: CoroutineScope,
) : AutoCloseable {
    private val capability = ByteArray(24).also(SecureRandom()::nextBytes).let {
        Base64.getUrlEncoder().withoutPadding().encodeToString(it)
    }
    private val server = run {
        require(handle.destination is ViewerHandle.Destination.Relay)
        ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    }
    private val origin = "http://127.0.0.1:${server.localPort}"
    private val closed = AtomicBoolean()
    private val started = AtomicBoolean()
    private val websocket = AtomicBoolean()
    private val slots = Semaphore(8)
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val workers = Executors.newFixedThreadPool(8) { work -> Thread(work, "desktop-viewer-resource").apply { isDaemon = true } }
    private val watch = Executors.newSingleThreadScheduledExecutor { work -> Thread(work, "desktop-viewer-expiry").apply { isDaemon = true } }
    private var invalidation: AutoCloseable? = null
    private val created = System.nanoTime()
    val url: URI get() = URI("$origin/$capability/vnc.html")

    init {
        invalidation = handle.onInvalidated { close() }
    }

    fun start(): URI {
        check(!closed.get() && handle.isOpen)
        if (!started.compareAndSet(false, true)) return url
        Thread({
            while (!closed.get()) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                if (!slots.tryAcquire()) { socket.close(); continue }
                sockets.add(socket)
                if (closed.get()) { sockets.remove(socket); slots.release(); socket.close(); continue }
                try {
                    workers.execute {
                        try { socket.use(::serve) } catch (_: Exception) { }
                        finally { sockets.remove(socket); slots.release() }
                    }
                } catch (_: Exception) { sockets.remove(socket); slots.release(); socket.close() }
            }
        }, "desktop-viewer-accept").apply { isDaemon = true; start() }
        watch.scheduleAtFixedRate({
            val elapsed = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - created)
            if (!handle.isOpen || elapsed >= 1800 || !websocket.get() && elapsed >= 60) close()
        }, 3, 3, TimeUnit.SECONDS)
        return url
    }

    private fun serve(socket: Socket) {
        socket.soTimeout = 10_000
        val input = socket.getInputStream()
        val output = socket.getOutputStream()
        val first = line(input, 4096).split(' ')
        if (first.size != 3 || first[0] != "GET" || first[2] != "HTTP/1.1") return refuse(output, 400)
        val headers = linkedMapOf<String, String>()
        var bytes = 0
        while (true) {
            val line = line(input, 8192)
            bytes += line.length + 2
            if (bytes > 16_384 || headers.size >= 48) return refuse(output, 431)
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon <= 0) return refuse(output, 400)
            val name = line.substring(0, colon).lowercase()
            val value = line.substring(colon + 1).trim()
            if (!name.matches(Regex("[a-z0-9-]+")) || headers.put(name, value) != null) return refuse(output, 400)
        }
        if (headers["host"] != "127.0.0.1:${server.localPort}" ||
            headers["origin"]?.let { it != origin } == true ||
            headers.containsKey("transfer-encoding") || headers["content-length"]?.let { it != "0" } == true) {
            return refuse(output, 403)
        }
        if (!handle.isOpen) return refuse(output, 410)
        val prefix = "/$capability/"
        if (!first[1].startsWith(prefix)) return refuse(output, 404)
        val resource = first[1].removePrefix(prefix)
        val documentNavigation = resource == "vnc.html" && headers["sec-fetch-mode"] == "navigate" &&
            headers["sec-fetch-dest"] == "document" && !headers.containsKey("upgrade")
        if (headers["sec-fetch-site"] == "cross-site" && !documentNavigation) return refuse(output, 403)
        if (resource == "websockify") return upgrade(socket, input, output, headers)
        if (headers.containsKey("upgrade")) return refuse(output, 400)
        val call = try { handle.resource(resource) } catch (_: Exception) { return refuse(output, 404) }
        try {
            call.execute().use { response ->
                if (response.code != 200) {
                    if (response.code == 401 || response.code == 403) close()
                    return refuse(output, 502)
                }
                val limit = when (resource) { "metadata" -> 16_384; "vnc.html", "LICENSE.txt" -> 65_536; else -> 2 * 1024 * 1024 }
                val body = response.body ?: return refuse(output, 502)
                if (body.contentLength() > limit) return refuse(output, 502)
                val data = body.byteStream().use { readLimited(it, limit) }
                if (!handle.isOpen) return refuse(output, 410)
                val type = when (resource) { "metadata" -> "application/json"; "vnc.html" -> "text/html; charset=utf-8"; "LICENSE.txt" -> "text/plain; charset=utf-8"; else -> "text/javascript; charset=utf-8" }
                output.write(("HTTP/1.1 200 OK\r\nContent-Type: $type\r\nContent-Length: ${data.size}\r\n" +
                    "Connection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n" +
                    "Referrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:${server.localPort}; img-src data: blob:\r\n\r\n").toByteArray(Charsets.US_ASCII))
                output.write(data)
                output.flush()
            }
        } catch (_: Exception) { runCatching { refuse(output, 502) } }
        finally { handle.release(call) }
    }

    private fun upgrade(socket: Socket, input: InputStream, output: OutputStream, headers: Map<String, String>) {
        val key = headers["sec-websocket-key"]
        if (headers["origin"] != origin || headers["upgrade"]?.lowercase() != "websocket" ||
            headers["connection"]?.split(',')?.none { it.trim().equals("upgrade", true) } != false ||
            headers["sec-websocket-version"] != "13" || key == null ||
            runCatching { Base64.getDecoder().decode(key).size }.getOrNull() != 16 ||
            headers["sec-websocket-protocol"]?.let { it != "binary" } == true) return refuse(output, 403)
        if (!websocket.compareAndSet(false, true)) return refuse(output, 409)
        val outputLock = Any()
        val opened = CountDownLatch(1)
        val accepted = AtomicBoolean()
        val remote = try { handle.socket(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                try {
                    val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                        .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII)))
                    synchronized(outputLock) {
                        output.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n" +
                            (if (headers["sec-websocket-protocol"] == "binary") "Sec-WebSocket-Protocol: binary\r\n" else "") + "\r\n").toByteArray(Charsets.US_ASCII))
                        output.flush()
                    }
                    accepted.set(true)
                } catch (_: Exception) { close() }
                finally { opened.countDown() }
            }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (bytes.size > MAX_FRAME) { close(); return }
                try { synchronized(outputLock) { frame(output, 2, bytes.toByteArray()) } }
                catch (_: Exception) { close() }
            }
            override fun onMessage(webSocket: WebSocket, text: String) { close() }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { close() }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { opened.countDown(); close() }
        }) } catch (_: Exception) { close(); return }
        try {
            if (!opened.await(10, TimeUnit.SECONDS) || !accepted.get()) return
            socket.soTimeout = 0
            var fragment: ByteArrayOutputStream? = null
            while (!closed.get() && handle.isOpen) {
                val first = input.read()
                val second = input.read()
                if (first < 0 || second < 0) break
                val final = first and 128 != 0
                val opcode = first and 15
                if (first and 112 != 0 || second and 128 == 0) break
                var length = (second and 127).toLong()
                if (length == 126L) length = unsigned(input, 2)
                else if (length == 127L) length = unsigned(input, 8)
                if (length > MAX_FRAME || opcode >= 8 && (!final || length > 125)) break
                val mask = readExact(input, 4)
                val data = readExact(input, length.toInt())
                for (index in data.indices) data[index] = (data[index].toInt() xor mask[index % 4].toInt()).toByte()
                when (opcode) {
                    8 -> break
                    9 -> synchronized(outputLock) { frame(output, 10, data) }
                    10 -> Unit
                    2 -> {
                        if (fragment != null) break
                        if (final) { if (!remote.send(data.toByteString())) break }
                        else fragment = ByteArrayOutputStream().apply { write(data) }
                    }
                    0 -> {
                        val pending = fragment ?: break
                        if (pending.size().toLong() + data.size > MAX_FRAME) break
                        pending.write(data)
                        if (final) { if (!remote.send(pending.toByteArray().toByteString())) break; fragment = null }
                    }
                    else -> break
                }
                if (remote.queueSize() > MAX_FRAME) break
            }
        } finally { handle.release(remote); close() }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        runCatching { server.close() }
        sockets.forEach { runCatching { it.close() } }
        workers.shutdownNow()
        watch.shutdownNow()
        invalidation?.close()
        scope.launch { runCatching { handle.close() } }
    }

    override fun toString(): String = "DesktopViewerRelay(<redacted>)"

    private companion object {
        const val MAX_FRAME = 4 * 1024 * 1024
        fun line(input: InputStream, maximum: Int): String {
            val data = ByteArrayOutputStream()
            while (data.size() <= maximum) {
                val byte = input.read()
                require(byte >= 0)
                if (byte == 10) {
                    val bytes = data.toByteArray()
                    require(bytes.isNotEmpty() && bytes.last() == 13.toByte())
                    return String(bytes, 0, bytes.size - 1, Charsets.US_ASCII)
                }
                require(byte == 13 || byte in 32..126)
                data.write(byte)
            }
            error("Viewer request header too large.")
        }
        fun readExact(input: InputStream, length: Int): ByteArray = ByteArray(length).also {
            var offset = 0
            while (offset < length) { val read = input.read(it, offset, length - offset); require(read > 0); offset += read }
        }
        fun unsigned(input: InputStream, count: Int): Long {
            var value = 0L
            repeat(count) { val byte = input.read(); require(byte >= 0 && value <= (Long.MAX_VALUE ushr 8)); value = (value shl 8) or byte.toLong() }
            return value
        }
        fun readLimited(input: InputStream, maximum: Int): ByteArray {
            val output = ByteArrayOutputStream()
            val bytes = ByteArray(8192)
            while (true) {
                val read = input.read(bytes)
                if (read < 0) break
                require(output.size() + read <= maximum)
                output.write(bytes, 0, read)
            }
            return output.toByteArray()
        }
        fun frame(output: OutputStream, opcode: Int, data: ByteArray) {
            output.write(128 or opcode)
            when {
                data.size < 126 -> output.write(data.size)
                data.size <= 65535 -> { output.write(126); output.write(data.size ushr 8); output.write(data.size and 255) }
                else -> { output.write(127); for (shift in 56 downTo 0 step 8) output.write((data.size.toLong() ushr shift).toInt() and 255) }
            }
            output.write(data)
            output.flush()
        }
        fun refuse(output: OutputStream, status: Int) {
            output.write("HTTP/1.1 $status Refused\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n".toByteArray(Charsets.US_ASCII))
            output.flush()
        }
    }
}
