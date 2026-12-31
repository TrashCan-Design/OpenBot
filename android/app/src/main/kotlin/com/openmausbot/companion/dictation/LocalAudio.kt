package com.openmausbot.companion.dictation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.*
import android.os.SystemClock
import java.io.FileInputStream
import java.nio.channels.FileChannel
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*

internal class VoiceAssets(context: Context) : LocalModels.Resources {
    private val assets = context.applicationContext.assets
    override fun open(name: String) = assets.open("voice/$name")
    override fun model(name: String) = assets.openFd("voice/$name").use { descriptor ->
        FileInputStream(descriptor.fileDescriptor).channel.use {
            it.map(FileChannel.MapMode.READ_ONLY, descriptor.startOffset, descriptor.length)
        }
    }
}

internal class TinyRecognizer(private val context: Context) : SpeechEngine {
    override val isOnDevice = true
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val finishing = AtomicBoolean(false)
    override fun cancel() = scope.cancel()
    override fun destroy() = cancel()
    override fun finish() { finishing.set(true) }

    override fun start(request: RecognitionRequest, listener: SpeechEngine.Listener) {
        scope.launch {
            try {
                LocalModels(VoiceAssets(context)).use { models ->
                    models.prepareRecognition()
                    ensureActive()
                    val (answer, paused) = capture(models, listener, request.voice)
                    ensureActive()
                    withContext(Dispatchers.Main) {
                        if (answer.isBlank()) listener.onError(SpeechEngine.ErrorKind.CANCELLED)
                        else if (paused && !finishing.get()) listener.onPauseFinal(answer)
                        else listener.onFinal(answer)
                    }
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                withContext(Dispatchers.Main) {
                    listener.onError(if (error is SecurityException) SpeechEngine.ErrorKind.PERMISSION else SpeechEngine.ErrorKind.FAILED)
                }
            }
        }
    }

    private suspend fun capture(models: LocalModels, listener: SpeechEngine.Listener, voice: Boolean): Pair<String, Boolean> = coroutineScope {
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val buffer = AudioRecord.getMinBufferSize(16000, channel, format)
        check(buffer > 0)
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw SecurityException("Microphone access denied")
        }
        val mic = AudioRecord(MediaRecorder.AudioSource.MIC, 16000, channel, format, maxOf(16000, buffer))
        val gate = EnglishGate(voice)
        val segments = mutableListOf<Deferred<String>>()
        var worker: Job? = null
        val samples = ShortArray(1600)
        var last = 0L
        try {
            ensureActive()
            if (!finishing.get()) {
                mic.startRecording()
                check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                val deadline = SystemClock.elapsedRealtime() + 90000
                while (isActive && !finishing.get() && SystemClock.elapsedRealtime() < deadline) {
                    var offset = 0
                    while (offset < samples.size) {
                        ensureActive()
                        val count = mic.read(samples, offset, samples.size - offset)
                        check(count > 0)
                        offset += count
                    }
                    val warming = !gate.calibrated
                    if (gate.push(samples)) break
                    if (warming && gate.calibrated) withContext(Dispatchers.Main) { listener.onReady() }
                    val now = SystemClock.elapsedRealtime()
                    if (gate.segmentFull) {
                        val clip = gate.takeSegment()
                        val previous = worker
                        val segment = async(Dispatchers.Default) {
                            previous?.join()
                            models.recognize(clip)
                        }
                        segments.add(segment)
                        worker = segment
                    } else if (gate.partialReady && now - last >= 350 && worker?.isActive != true) {
                        last = now
                        val slice = gate.snapshot()
                        val prefix = segments.awaitAll()
                        worker = launch(Dispatchers.Default) {
                            val line = (prefix + models.recognize(slice)).joinToString(" ").trim()
                            if (line.isNotBlank()) withContext(Dispatchers.Main) { listener.onPartial(line) }
                        }
                    }
                }
            }
        } finally {
            mic.release()
        }
        worker?.join()
        val final = (segments.awaitAll() + models.recognize(gate.snapshot())).joinToString(" ").trim()
        final to gate.paused
    }
}

internal suspend fun playBella(context: Context, reply: String) = withContext(Dispatchers.IO) {
    LocalModels(VoiceAssets(context)).use { models ->
        models.preparePlayback()
        ensureActive()
        val format = AudioFormat.Builder().setSampleRate(24000).setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
        val player = AudioTrack.Builder().setAudioFormat(format)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setBufferSizeInBytes(maxOf(24000, AudioTrack.getMinBufferSize(24000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT)))
            .build()
        val focus = DictationAudioFocusGate(context.applicationContext)
        val playback = currentCoroutineContext().job
        try {
            check(focus.request { playback.cancel() })
            ensureActive()
            player.play()
            var written = 0
            for (sentence in reply.take(1200).split(Regex("[.!?\\n]+"))) {
                for (chunk in Regex(".{1,65}(?:\\s+|$)|.{1,65}").findAll(sentence.trim())) {
                    ensureActive()
                    val audio = models.speak(chunk.value)
                    var offset = 0
                    while (offset < audio.size) {
                        ensureActive()
                        val count = player.write(audio, offset, minOf(2400, audio.size - offset), AudioTrack.WRITE_BLOCKING)
                        check(count > 0)
                        offset += count
                        written += count
                    }
                }
            }
            withTimeout(3000) { while (player.playbackHeadPosition < written) delay(25) }
        } finally {
            player.release()
            focus.abandon()
        }
    }
}
