package com.openmausbot.companion.discovery

import android.app.Application
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotSame
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.ClassName
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow

@OptIn(ExperimentalCoroutinesApi::class)
class NsdDiscoveryTest {
    @Test
    fun synchronousRegistrationFailureRetriesOnlyItsTypeAndStopsOnlyLiveListeners() = runTest {
        val lock = FakeMulticastLock(held = true)
        val startedTypes = mutableListOf<String>()
        val stopped = mutableListOf<NsdManager.DiscoveryListener>()
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener ->
                    startedTypes += type
                    listeners += listener
                    if (startedTypes.size == 1) {
                        listener.onStartDiscoveryFailed(type, NsdManager.FAILURE_MAX_LIMIT)
                    } else {
                        listener.onDiscoveryStarted(type)
                    }
                },
                stopBrowse = { stopped += it },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "failed:$it" },
            ).collect { states += it }
        }
        runCurrent()
        assertEquals(listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE), startedTypes)
        assertTrue(assertIs<DiscoveryState.Active>(states.last()).browsing)
        assertNull(assertIs<DiscoveryState.Active>(states.last()).failure)
        assertTrue(lock.isHeld)
        assertEquals(0, lock.releaseCount)

        advanceTimeBy(DiscoveryRetry.BASE_DELAY_MILLIS - 1)
        runCurrent()
        assertEquals(2, startedTypes.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(
            listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE, NsdDiscovery.SERVICE_TYPE),
            startedTypes,
        )
        assertNotSame(listeners[0], listeners[2])
        assertTrue(assertIs<DiscoveryState.Active>(states.last()).browsing)
        assertNull(assertIs<DiscoveryState.Active>(states.last()).failure)
        assertTrue(stopped.isEmpty())

        collectJob.cancel()
        advanceUntilIdle()
        assertTrue(collectJob.isCompleted)
        assertEquals(2, stopped.size)
        assertTrue(stopped.containsAll(listOf(listeners[1], listeners[2])))
        assertFalse(stopped.contains(listeners[0]))
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
    }

    @Test
    fun startDiscoveryFailedReleasesLockClosesFlowAndIsIdempotent() = runTest {
        val lock = FakeMulticastLock(held = true)
        var captured: NsdManager.DiscoveryListener? = null
        var stopCalls = 0
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> captured = listener },
                stopBrowse = { stopCalls++ },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { code -> "failed:$code" },
            ).collect { states += it }
        }
        runCurrent()

        val listener = requireNotNull(captured)
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
        assertTrue(collectJob.isCompleted)
        // A listener whose start failed was never registered with NsdManager, so
        // stopping it would throw "listener not registered". Nothing to stop.
        assertEquals(0, stopCalls)

        val last = assertIs<DiscoveryState.Active>(states.last())
        assertFalse(last.browsing)
        assertEquals("failed:${NsdManager.FAILURE_INTERNAL_ERROR}", last.failure)
        assertTrue(last.found.isEmpty())
    }

    // GAP-02: a transient FAILURE_MAX_LIMIT is the Android shape of iOS's defunct
    // DNS-SD connection — the platform is momentarily out of discovery slots, and
    // recreating the browser is the only useful recovery.

    @Test
    fun maxLimitRetriesThreeTimesWithIncrementalBackoffThenGoesTerminal() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> listeners += listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { code -> "terminal:$code" },
            ).collect { states += it }
        }
        runCurrent()
        assertEquals(1, listeners.size)

        // Attempt 1 fails: a retry is pending, and the copy says so.
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        runCurrent()
        assertEquals(DiscoveryRetry.RETRYING, assertIs<DiscoveryState.Active>(states.last()).failure)
        assertFalse(collectJob.isCompleted)

        // 350ms, and not a millisecond sooner.
        advanceTimeBy(349)
        runCurrent()
        assertEquals(1, listeners.size, "the retry must wait out its backoff")
        advanceTimeBy(1)
        runCurrent()
        assertEquals(2, listeners.size)
        assertNotSame(listeners[0], listeners[1], "a rejected listener must not be reused")

        // Attempt 2 fails: 700ms.
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        runCurrent()
        advanceTimeBy(699)
        runCurrent()
        assertEquals(2, listeners.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(3, listeners.size)

        // Attempt 3 fails: 1050ms.
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        runCurrent()
        advanceTimeBy(1049)
        runCurrent()
        assertEquals(3, listeners.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(4, listeners.size)
        assertTrue(lock.isHeld, "the lock is held across restarts, not re-taken")
        assertEquals(0, lock.releaseCount)

        // The fourth failure is past the bound: terminal, with copy that does not
        // promise a retry that is not coming.
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        advanceUntilIdle()

        assertTrue(collectJob.isCompleted)
        assertEquals(4, listeners.size, "the bound is three retries, not four")
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
        val last = assertIs<DiscoveryState.Active>(states.last())
        assertEquals("terminal:${NsdManager.FAILURE_MAX_LIMIT}", last.failure)
        assertFalse(last.browsing)
    }

    @Test
    fun aRetryThatSucceedsClearsTheInterruptedMessage() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> listeners += listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { states += it }
        }
        runCurrent()

        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        advanceTimeBy(DiscoveryRetry.BASE_DELAY_MILLIS)
        runCurrent()
        assertEquals(2, listeners.size)

        listeners.last().onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()

        val active = assertIs<DiscoveryState.Active>(states.last())
        assertTrue(active.browsing)
        assertNull(active.failure, "a browse that came back must not still say it was interrupted")
        assertFalse(collectJob.isCompleted)

        collectJob.cancel()
        advanceUntilIdle()
        assertEquals(1, lock.releaseCount)
    }

    @Test
    fun leavingTheScreenDuringBackoffStopsRetryingAndReleasesTheLockOnce() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> listeners += listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { }
        }
        runCurrent()
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        runCurrent()

        // The user leaves mid-backoff.
        collectJob.cancel()
        advanceUntilIdle()

        assertEquals(1, listeners.size, "a retry must not outlive the collector")
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
    }

    @Test
    fun anAlternateTerminalFailurePreventsAnAlreadyQueuedRetryFromReopeningDiscovery() = runTest {
        val lock = FakeMulticastLock(held = true)
        val startedTypes = mutableListOf<String>()
        val listeners = mutableMapOf<String, NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()
        var stopResolveCalls = 0
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener -> startedTypes += type; listeners[type] = listener },
                stopBrowse = {},
                resolveService = { _, _ -> },
                stopResolves = { stopResolveCalls += 1 },
                hostAddress = { null },
                failureMessage = { "terminal:$it" },
            ).collect { states += it }
        }
        runCurrent()
        listeners.getValue(NsdDiscovery.SERVICE_TYPE).onStartDiscoveryFailed(
            NsdDiscovery.SERVICE_TYPE,
            NsdManager.FAILURE_MAX_LIMIT,
        )
        runCurrent()
        listeners.getValue(NsdDiscovery.LEGACY_SERVICE_TYPE).onStartDiscoveryFailed(
            NsdDiscovery.LEGACY_SERVICE_TYPE,
            NsdManager.FAILURE_INTERNAL_ERROR,
        )
        advanceUntilIdle()

        assertEquals(listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE), startedTypes)
        assertTrue(collectJob.isCompleted)
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
        assertEquals(1, stopResolveCalls)
        val state = assertIs<DiscoveryState.Active>(states.last())
        assertFalse(state.browsing)
        assertEquals("terminal:${NsdManager.FAILURE_INTERNAL_ERROR}", state.failure)
    }

    @Test
    fun callbacksFromARejectedAttemptCannotReplaceOrStopItsRetry() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val stopped = mutableListOf<NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listeners += it },
                stopBrowse = { stopped += it },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { states += it }
        }
        runCurrent()
        val rejected = listeners.single()
        rejected.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        rejected.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        advanceTimeBy(DiscoveryRetry.BASE_DELAY_MILLIS)
        runCurrent()
        assertEquals(2, listeners.size)
        val retry = listeners.last()
        retry.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        val active = states.last()

        rejected.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        rejected.onDiscoveryStopped(NsdDiscovery.SERVICE_TYPE)
        rejected.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        rejected.onStopDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertEquals(active, states.last())
        assertFalse(collectJob.isCompleted)
        assertEquals(2, listeners.size)
        collectJob.cancel()
        advanceUntilIdle()
        assertEquals(listOf(retry), stopped)
        assertEquals(1, lock.releaseCount)
    }

    @Test
    fun callbacksAfterCancellationCannotRestartDiscovery() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        var resolvesStopped = 0
        val states = mutableListOf<DiscoveryState>()
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listeners += it },
                stopBrowse = { listener ->
                    listener.onDiscoveryStopped(NsdDiscovery.SERVICE_TYPE)
                    listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
                },
                resolveService = { _, _ -> error("a canceled browse cannot resolve") },
                stopResolves = { resolvesStopped++ },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { states += it }
        }
        runCurrent()
        val listener = listeners.single()
        collectJob.cancel()
        advanceUntilIdle()
        val last = states.last()

        listener.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        advanceUntilIdle()

        assertEquals(1, listeners.size)
        assertEquals(last, states.last())
        assertEquals(1, resolvesStopped)
        assertEquals(1, lock.releaseCount)
        assertTrue(collectJob.isCompleted)
    }

    @Test
    fun synchronousTerminalFailureDoesNotStartAnotherServiceType() = runTest {
        val lock = FakeMulticastLock(held = true)
        val types = mutableListOf<String>()
        var resolvesStopped = 0
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener ->
                    types += type
                    listener.onStartDiscoveryFailed(type, NsdManager.FAILURE_INTERNAL_ERROR)
                },
                stopBrowse = { error("a rejected listener was not registered") },
                resolveService = { _, _ -> },
                stopResolves = { resolvesStopped++ },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { }
        }
        advanceUntilIdle()

        assertEquals(listOf(NsdDiscovery.SERVICE_TYPE), types)
        assertEquals(1, resolvesStopped)
        assertEquals(1, lock.releaseCount)
        assertTrue(collectJob.isCompleted)
    }

    @Test
    fun permissionFailureOfAnotherTypeClosesTheActiveBrowseAndReportsItStopped() = runTest {
        val lock = FakeMulticastLock(held = true)
        val stopped = mutableListOf<NsdManager.DiscoveryListener>()
        var primary: NsdManager.DiscoveryListener? = null
        var stoppedResolves = 0
        val states = mutableListOf<DiscoveryState>()
        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener ->
                    if (type == NsdDiscovery.SERVICE_TYPE) {
                        primary = listener
                        listener.onDiscoveryStarted(type)
                    } else {
                        throw SecurityException("denied")
                    }
                },
                stopBrowse = { listener ->
                    stopped += listener
                    listener.onDiscoveryStopped(NsdDiscovery.SERVICE_TYPE)
                },
                resolveService = { _, _ -> },
                stopResolves = { stoppedResolves++ },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { states += it }
        }
        advanceUntilIdle()

        val last = assertIs<DiscoveryState.Active>(states.last())
        assertFalse(last.browsing)
        assertTrue(last.failure!!.contains("Local Network"))
        assertEquals(listOf(primary), stopped)
        assertEquals(1, stoppedResolves)
        assertEquals(1, lock.releaseCount)
        assertTrue(collectJob.isCompleted)
    }

    @Test
    fun internalErrorIsTerminalWithoutRetrying() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> listeners += listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { }
        }
        runCurrent()
        listeners.last().onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertTrue(collectJob.isCompleted)
        assertEquals(1, listeners.size, "an internal error is not worth starting again")
    }

    @Test
    fun securityExceptionOnStartReleasesLockAndClosesFlow() = runTest {
        val lock = FakeMulticastLock(held = true)
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { throw SecurityException("denied") },
                stopBrowse = { error("stop should not run when browse never started") },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { states += it }
        }
        advanceUntilIdle()

        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
        assertTrue(collectJob.isCompleted)
        val last = assertIs<DiscoveryState.Active>(states.last())
        assertFalse(last.browsing)
        assertTrue(last.failure!!.contains("Local Network"))
    }

    @Test
    fun successfulBrowseKeepsLockUntilCollectorCancels() = runTest {
        val lock = FakeMulticastLock(held = true)
        var captured: NsdManager.DiscoveryListener? = null
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> captured = listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { states += it }
        }
        runCurrent()
        captured!!.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()

        assertTrue(lock.isHeld)
        assertEquals(0, lock.releaseCount)
        val active = assertIs<DiscoveryState.Active>(states.last())
        assertTrue(active.browsing)
        assertNull(active.failure)

        collectJob.cancel()
        advanceUntilIdle()
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
    }

    /**
     * A browse that ends — the screen closes, or a start failure goes terminal —
     * has to hand back the resolves it started. On API 34 a resolve is a
     * registration that is otherwise released only when the service is updated,
     * so one left behind outlives the screen by the life of the process.
     */
    @Test
    fun closingTheBrowseStopsTheResolvesStillListening() = runTest {
        val lock = FakeMulticastLock(held = true)
        var captured: NsdManager.DiscoveryListener? = null
        var stopResolveCalls = 0

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> captured = listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                stopResolves = { stopResolveCalls += 1 },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { }
        }
        runCurrent()
        captured!!.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        assertEquals(0, stopResolveCalls, "a live browse keeps its resolves")

        collectJob.cancel()
        advanceUntilIdle()

        assertEquals(1, stopResolveCalls, "leaving the screen must release every resolve")
    }

    @Test
    fun aTerminalStartFailureAlsoStopsTheResolves() = runTest {
        val lock = FakeMulticastLock(held = true)
        var captured: NsdManager.DiscoveryListener? = null
        var stopResolveCalls = 0

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener -> captured = listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                stopResolves = { stopResolveCalls += 1 },
                hostAddress = { null },
                failureMessage = { "terminal" },
            ).collect { }
        }
        runCurrent()
        captured!!.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertTrue(collectJob.isCompleted)
        assertEquals(1, stopResolveCalls)
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)

        captured!!.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        collectJob.cancel()
        advanceUntilIdle()
        assertEquals(1, stopResolveCalls)
        assertFalse(lock.isHeld)
        assertEquals(1, lock.releaseCount)
    }

    @Test
    fun productionFactoryPathAcquiresPerCollectionOnly() = runTest {
        // Mirrors discover()'s acquireMulticastLock factory: create+hold only when
        // invoked from inside the cold Flow's collection block.
        val locks = mutableListOf<FakeMulticastLock>()
        var acquireCalls = 0
        val acquireMulticastLock: () -> MulticastLockHandle? = {
            acquireCalls++
            FakeMulticastLock(held = true).also { locks += it }
        }

        var captured: NsdManager.DiscoveryListener? = null
        var browseStarts = 0

        val flow = browseDiscoveryFlow(
            serviceType = NsdDiscovery.SERVICE_TYPE,
            acquireMulticastLock = acquireMulticastLock,
            startBrowse = { listener ->
                browseStarts++
                captured = listener
            },
            stopBrowse = { },
            resolveService = { _, _ -> },
            hostAddress = { null },
            failureMessage = { "unused" },
        )

        // (a) Creating the cold Flow without collecting acquires nothing.
        assertEquals(0, acquireCalls)
        assertTrue(locks.isEmpty())
        assertEquals(0, browseStarts)

        // (b) First collection acquires; terminal close releases exactly once.
        val firstStates = mutableListOf<DiscoveryState>()
        val firstJob = launch { flow.collect { firstStates += it } }
        runCurrent()

        assertEquals(1, acquireCalls)
        assertEquals(1, locks.size)
        assertEquals(1, browseStarts)
        assertTrue(locks[0].isHeld)
        assertEquals(0, locks[0].releaseCount)

        captured!!.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        assertTrue(assertIs<DiscoveryState.Active>(firstStates.last()).browsing)
        assertTrue(locks[0].isHeld)

        firstJob.cancel()
        advanceUntilIdle()
        assertFalse(locks[0].isHeld)
        assertEquals(1, locks[0].releaseCount)

        // (c) Second collection after the first completes gets a fresh held
        // handle; browse runs locked again (screen close → reopen).
        captured = null
        val secondStates = mutableListOf<DiscoveryState>()
        val secondJob = launch { flow.collect { secondStates += it } }
        runCurrent()

        assertEquals(2, acquireCalls)
        assertEquals(2, locks.size)
        assertEquals(2, browseStarts)
        assertNotSame(locks[0], locks[1])
        assertTrue(locks[1].isHeld)
        assertEquals(0, locks[1].releaseCount)
        // Prior collection's lock stays released — no reuse of a dead handle.
        assertFalse(locks[0].isHeld)

        captured!!.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        assertTrue(assertIs<DiscoveryState.Active>(secondStates.last()).browsing)
        assertTrue(locks[1].isHeld)

        secondJob.cancel()
        advanceUntilIdle()
        assertFalse(locks[1].isHeld)
        assertEquals(1, locks[1].releaseCount)
    }

    @Test
    fun dualServiceDiscoveryStartsBrowsingBothAndCleansUpBothOnCancel() = runTest {
        val lock = FakeMulticastLock(held = true)
        val startedTypes = mutableListOf<String>()
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val stopped = mutableListOf<NsdManager.DiscoveryListener>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener ->
                    startedTypes += type
                    listeners += listener
                },
                stopBrowse = { stopped += it },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "unused" },
            ).collect { }
        }
        runCurrent()

        assertEquals(2, startedTypes.size)
        assertEquals(listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE), startedTypes)
        assertEquals(2, listeners.size)

        collectJob.cancel()
        advanceUntilIdle()

        assertEquals(2, stopped.size)
        assertTrue(stopped.containsAll(listeners))
        assertFalse(lock.isHeld)
    }

    @Test
    fun oneServiceTypeFailingDoesNotInterruptActiveBrowsingOfAnother() = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableMapOf<String, NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()

        val collectJob = launch {
            browseDiscoveryFlow(
                serviceTypes = listOf(NsdDiscovery.SERVICE_TYPE, NsdDiscovery.LEGACY_SERVICE_TYPE),
                acquireMulticastLock = { lock },
                startBrowse = { type, listener -> listeners[type] = listener },
                stopBrowse = { },
                resolveService = { _, _ -> },
                hostAddress = { null },
                failureMessage = { "failed:$it" },
            ).collect { states += it }
        }
        runCurrent()

        listeners[NsdDiscovery.SERVICE_TYPE]!!.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        assertTrue(assertIs<DiscoveryState.Active>(states.last()).browsing)
        assertNull(assertIs<DiscoveryState.Active>(states.last()).failure)

        listeners[NsdDiscovery.LEGACY_SERVICE_TYPE]!!.onStartDiscoveryFailed(
            NsdDiscovery.LEGACY_SERVICE_TYPE,
            NsdManager.FAILURE_MAX_LIMIT,
        )
        runCurrent()

        val stateAfterFailure = assertIs<DiscoveryState.Active>(states.last())
        assertTrue(stateAfterFailure.browsing, "browsing must stay active through the primary service type")
        assertNull(stateAfterFailure.failure, "failure must not be reported when an alternate service type is active")
        assertFalse(collectJob.isCompleted)

        collectJob.cancel()
        advanceUntilIdle()
    }
}

class DiscoveryRetryTest {
    @Test
    fun onlyAMomentaryShortageIsWorthStartingAgain() {
        assertTrue(DiscoveryRetry.isRecoverable(NsdManager.FAILURE_MAX_LIMIT))
        assertFalse(DiscoveryRetry.isRecoverable(NsdManager.FAILURE_INTERNAL_ERROR))
        assertFalse(DiscoveryRetry.isRecoverable(NsdManager.FAILURE_ALREADY_ACTIVE))
    }

    @Test
    fun retriesAreBoundedToThree() {
        val code = NsdManager.FAILURE_MAX_LIMIT
        assertTrue(DiscoveryRetry.canRetry(0, code))
        assertTrue(DiscoveryRetry.canRetry(2, code))
        assertFalse(DiscoveryRetry.canRetry(3, code))
        assertFalse(DiscoveryRetry.canRetry(0, NsdManager.FAILURE_INTERNAL_ERROR))
    }

    @Test
    fun theBackoffIsIncremental() {
        // iOS: retryCount * 350ms.
        assertEquals(350L, DiscoveryRetry.delayFor(1))
        assertEquals(700L, DiscoveryRetry.delayFor(2))
        assertEquals(1050L, DiscoveryRetry.delayFor(3))
    }
}

private class FakeMulticastLock(held: Boolean) : MulticastLockHandle {
    private var held = held
    var releaseCount = 0
        private set

    override val isHeld: Boolean
        get() = held

    override fun releaseIfHeld() {
        if (!held) return
        held = false
        releaseCount++
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33, 34], application = Application::class, shadows = [DiscoveryNsdManagerShadow::class])
@OptIn(ExperimentalCoroutinesApi::class)
class NsdDiscoveryLifecycleTest {
    @Test
    fun serviceFoundAfterTerminalDoesNotStartAPlatformResolve() = runTest {
        val context = RuntimeEnvironment.getApplication()
        val manager = context.getSystemService(NsdManager::class.java)
        val platform = Shadow.extract<DiscoveryNsdManagerShadow>(manager)
        val states = mutableListOf<DiscoveryState>()
        val job = launch {
            NsdDiscovery(context, NsdDiscovery.SERVICE_TYPE).discover().collect { states += it }
        }
        runCurrent()
        val listener = platform.browses.single()
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()
        assertTrue(job.isCompleted)
        val terminalStates = states.toList()
        assertTrue(assertIs<DiscoveryState.Active>(terminalStates.last()).failure != null)

        listener.onServiceFound(service())
        listener.onServiceLost(service())
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        listener.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        listener.onDiscoveryStopped(NsdDiscovery.SERVICE_TYPE)
        listener.onStopDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertEquals(0, platform.resolveCalls)
        assertTrue(platform.registrations.isEmpty())
        assertEquals(1, platform.browses.size)
        assertEquals(terminalStates, states)
    }

    @Test
    fun serviceFoundAfterCancellationDoesNotStartAPlatformResolve() = runTest {
        val context = RuntimeEnvironment.getApplication()
        val manager = context.getSystemService(NsdManager::class.java)
        val platform = Shadow.extract<DiscoveryNsdManagerShadow>(manager)
        val states = mutableListOf<DiscoveryState>()
        val job = launch {
            NsdDiscovery(context, NsdDiscovery.SERVICE_TYPE).discover().collect { states += it }
        }
        runCurrent()
        val listener = platform.browses.single()
        listener.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        runCurrent()
        job.cancel()
        advanceUntilIdle()
        assertTrue(job.isCompleted)
        assertEquals(listOf(listener), platform.stopped)
        val cancelledStates = states.toList()

        listener.onServiceFound(service())
        listener.onServiceLost(service())
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        listener.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
        listener.onDiscoveryStopped(NsdDiscovery.SERVICE_TYPE)
        listener.onStopDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        advanceUntilIdle()

        assertEquals(0, platform.resolveCalls)
        assertTrue(platform.registrations.isEmpty())
        assertEquals(1, platform.browses.size)
        assertEquals(listOf(listener), platform.stopped)
        assertEquals(cancelledStates, states)
    }

    @Test
    fun terminalPlatformTeardownRejectsReentrantSuccess() = verifyPlatformCleanup(terminal = true, success = true)

    @Test
    fun terminalPlatformTeardownRejectsReentrantRefusal() = verifyPlatformCleanup(terminal = true, success = false)

    @Test
    fun cancellationPlatformTeardownRejectsReentrantSuccess() = verifyPlatformCleanup(terminal = false, success = true)

    @Test
    fun cancellationPlatformTeardownRejectsReentrantRefusal() = verifyPlatformCleanup(terminal = false, success = false)

    private fun verifyPlatformCleanup(terminal: Boolean, success: Boolean) = runTest {
        val context = RuntimeEnvironment.getApplication()
        val platform = Shadow.extract<DiscoveryNsdManagerShadow>(context.getSystemService(NsdManager::class.java))
        val info = service()
        val states = mutableListOf<DiscoveryState>()
        platform.onDiscover = { _, listener ->
            if (platform.browses.size == 1) {
                listener.onDiscoveryStarted(NsdDiscovery.SERVICE_TYPE)
                listener.onServiceFound(info)
            } else {
                throw SecurityException("fixture denied second service type")
            }
        }
        platform.onStop = { listener ->
            if (Build.VERSION.SDK_INT < 34) {
                val resolve = platform.legacyResolves.single()
                if (success) resolve.onServiceResolved(info) else resolve.onResolveFailed(info, NsdManager.FAILURE_INTERNAL_ERROR)
                listener.onServiceFound(info)
            }
        }
        platform.onUnregister = { callback ->
            val resolve = callback as NsdManager.ServiceInfoCallback
            if (success) resolve.onServiceUpdated(info) else resolve.onServiceLost()
            platform.browses.first().onServiceFound(info)
        }
        val types = if (terminal) NsdDiscovery.SERVICE_TYPES else listOf(NsdDiscovery.SERVICE_TYPE)
        val job = launch { NsdDiscovery(context, types).discover().collect { states += it } }
        runCurrent()
        if (!terminal) {
            assertEquals(1, platform.resolveCalls)
            job.cancel()
        }
        advanceUntilIdle()
        assertTrue(job.isCompleted)
        assertEquals(1, platform.resolveCalls)
        assertEquals(listOf(platform.browses.first()), platform.stopped)
        assertTrue(platform.registrations.isEmpty())
        assertEquals(if (Build.VERSION.SDK_INT >= 34) 1 else 0, platform.unregistered.size)
        assertTrue(states.all { assertIs<DiscoveryState.Active>(it).found.isEmpty() })
        if (terminal) assertTrue(assertIs<DiscoveryState.Active>(states.last()).failure != null)
    }

    @Test
    fun terminalCleanupRejectsReentrantSuccessfulResolution() = verifyReentrantCleanup(terminal = true, success = true)

    @Test
    fun terminalCleanupRejectsReentrantRefusedResolution() = verifyReentrantCleanup(terminal = true, success = false)

    @Test
    fun cancellationCleanupRejectsReentrantSuccessfulResolution() = verifyReentrantCleanup(terminal = false, success = true)

    @Test
    fun cancellationCleanupRejectsReentrantRefusedResolution() = verifyReentrantCleanup(terminal = false, success = false)

    @Test
    fun terminalCleanupRejectsConcurrentResolutionAndFoundCallbacks() =
        verifyReentrantCleanup(terminal = true, success = true, concurrent = true)

    @Test
    fun cancellationCleanupRejectsConcurrentResolutionAndFoundCallbacks() =
        verifyReentrantCleanup(terminal = false, success = true, concurrent = true)

    @Test
    fun terminalCleanupAllowsPlatformToWaitForConcurrentCallbacks() =
        verifyReentrantCleanup(terminal = true, success = true, concurrent = true, waitDuringCleanup = true)

    @Test
    fun cancellationCleanupAllowsPlatformToWaitForConcurrentCallbacks() =
        verifyReentrantCleanup(terminal = false, success = true, concurrent = true, waitDuringCleanup = true)

    @Test
    fun cancellationDuringAPlatformResolveDefersCleanupUntilRegistrationReturns() = runTest {
        val lock = FakeMulticastLock(held = true)
        val info = service()
        val executor = Executors.newSingleThreadExecutor()
        lateinit var job: Job
        lateinit var listener: NsdManager.DiscoveryListener
        var resolves = 0
        var stopResolves = 0
        var stopped = 0
        var hostReads = 0
        val states = mutableListOf<DiscoveryState>()
        job = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listener = it },
                stopBrowse = { stopped += 1 },
                resolveService = { _, onResolved ->
                    resolves += 1
                    job.cancel()
                    runCurrent()
                    assertEquals(0, stopResolves)
                    assertEquals(0, stopped)
                    assertTrue(lock.isHeld)
                    executor.submit {
                        onResolved(info)
                        listener.onServiceFound(info)
                    }.get(5, TimeUnit.SECONDS)
                },
                stopResolves = { stopResolves += 1 },
                hostAddress = { hostReads += 1; "192.0.2.1" },
                failureMessage = { "unused:$it" },
            ).collect { states += it }
        }
        runCurrent()
        try {
            listener.onServiceFound(info)
            advanceUntilIdle()
        } finally {
            executor.shutdownNow()
            job.cancel()
        }
        assertTrue(job.isCompleted)
        assertEquals(1, resolves)
        assertEquals(0, hostReads)
        assertEquals(1, stopped)
        assertEquals(1, stopResolves)
        assertEquals(1, lock.releaseCount)
        assertFalse(lock.isHeld)
        assertTrue(states.all { assertIs<DiscoveryState.Active>(it).found.isEmpty() })
    }

    @Test
    fun delayedCleanupOfOneCollectionCannotUnregisterTheNextCollection() = runTest {
        val context = RuntimeEnvironment.getApplication()
        val platform = Shadow.extract<DiscoveryNsdManagerShadow>(context.getSystemService(NsdManager::class.java))
        val infoA = service().apply { serviceName = "openbot-A" }
        val infoB = service().apply { serviceName = "openbot-B" }
        val entered = CountDownLatch(1)
        val registrationMayReturn = CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor()
        platform.onDiscover = { type, listener -> listener.onDiscoveryStarted(type) }
        platform.onResolve = { info ->
            if (info.serviceName == infoA.serviceName) {
                entered.countDown()
                assertTrue(registrationMayReturn.await(5, TimeUnit.SECONDS))
            }
        }
        val flow = NsdDiscovery(context, NsdDiscovery.SERVICE_TYPE).discover()
        val statesA = mutableListOf<DiscoveryState>()
        val statesB = mutableListOf<DiscoveryState>()
        val jobA = launch { flow.collect { statesA += it } }
        var jobB: Job? = null
        runCurrent()
        val listenerA = platform.browses.single()
        val workA = executor.submit { listenerA.onServiceFound(infoA) }
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            jobA.cancel()
            runCurrent()
            assertTrue(jobA.isCompleted)
            assertTrue(platform.stopped.isEmpty())
            assertTrue(platform.unregistered.isEmpty())
            val cancelledA = statesA.toList()

            jobB = launch { flow.collect { statesB += it } }
            runCurrent()
            val listenerB = platform.browses.last()
            assertNotSame(listenerA, listenerB)
            listenerB.onServiceFound(infoB)
            runCurrent()
            assertEquals(2, platform.resolveCalls)
            val registered = platform.registrations.toList()
            if (Build.VERSION.SDK_INT >= 34) assertEquals(2, registered.size)
            val activeB = statesB.toList()
            assertTrue(assertIs<DiscoveryState.Active>(statesB.last()).browsing)

            registrationMayReturn.countDown()
            workA.get(5, TimeUnit.SECONDS)
            runCurrent()
            assertEquals(listOf(listenerA), platform.stopped)
            if (Build.VERSION.SDK_INT >= 34) {
                assertEquals(listOf(registered[0]), platform.unregistered)
                assertEquals(listOf(registered[1]), platform.registrations)
                (registered[0] as NsdManager.ServiceInfoCallback).onServiceUpdated(infoA)
            } else {
                platform.legacyResolves[0].onServiceResolved(infoA)
            }
            listenerA.onServiceFound(infoA)
            runCurrent()
            assertEquals(2, platform.resolveCalls)
            assertEquals(cancelledA, statesA)
            assertEquals(activeB, statesB)

            jobB.cancel()
            advanceUntilIdle()
            assertTrue(jobB.isCompleted)
            assertEquals(listOf(listenerA, listenerB), platform.stopped)
            if (Build.VERSION.SDK_INT >= 34) {
                assertEquals(registered, platform.unregistered)
                assertTrue(platform.registrations.isEmpty())
                (registered[1] as NsdManager.ServiceInfoCallback).onServiceUpdated(infoB)
            } else {
                assertTrue(platform.unregistered.isEmpty())
                platform.legacyResolves[1].onServiceResolved(infoB)
            }
            listenerB.onServiceFound(infoB)
            advanceUntilIdle()
            assertEquals(2, platform.resolveCalls)
            assertEquals(cancelledA, statesA)
            assertEquals(activeB, statesB)
        } finally {
            registrationMayReturn.countDown()
            workA.get(5, TimeUnit.SECONDS)
            executor.shutdownNow()
            jobA.cancel()
            jobB?.cancel()
            advanceUntilIdle()
        }
    }

    private fun verifyReentrantCleanup(
        terminal: Boolean,
        success: Boolean,
        concurrent: Boolean = false,
        waitDuringCleanup: Boolean = false,
    ) = runTest {
        val lock = FakeMulticastLock(held = true)
        val listeners = mutableListOf<NsdManager.DiscoveryListener>()
        val stopped = mutableListOf<NsdManager.DiscoveryListener>()
        val states = mutableListOf<DiscoveryState>()
        val callbacks = mutableListOf<NsdManager.ServiceInfoCallback>()
        val unregistered = mutableListOf<NsdManager.ServiceInfoCallback>()
        val answers = mutableListOf<(NsdServiceInfo?) -> Unit>()
        var stopResolveCalls = 0
        var resolveCalls = 0
        var hostReads = 0
        var completedWhilePlatformWaited = 0
        val info = service()
        val executor = Executors.newSingleThreadExecutor()
        val pendingWork = mutableListOf<Future<*>>()
        fun completePending() {
            if (Build.VERSION.SDK_INT >= 34) {
                if (success) callbacks.first().onServiceUpdated(info) else callbacks.first().onServiceLost()
            } else {
                answers.first()(if (success) info else null)
            }
        }
        fun completeDuringCleanup() {
            if (concurrent) {
                val entered = CountDownLatch(1)
                pendingWork += executor.submit {
                    entered.countDown()
                    completePending()
                    listeners.last().onServiceFound(info)
                }
                assertTrue(entered.await(5, TimeUnit.SECONDS))
                if (waitDuringCleanup) {
                    pendingWork.last().get(5, TimeUnit.SECONDS)
                    completedWhilePlatformWaited += 1
                }
            } else {
                completePending()
                listeners.last().onServiceFound(info)
            }
        }
        val resolver = if (Build.VERSION.SDK_INT >= 34) {
            ServiceInfoResolver(unregister = { callback ->
                unregistered += callback
                completeDuringCleanup()
            })
        } else {
            null
        }
        val job = launch {
            browseDiscoveryFlow(
                serviceType = NsdDiscovery.SERVICE_TYPE,
                acquireMulticastLock = { lock },
                startBrowse = { listeners += it },
                stopBrowse = {
                    stopped += it
                    if (!concurrent) {
                        completePending()
                        it.onServiceFound(info)
                    }
                },
                resolveService = { _, onResolved ->
                    resolveCalls += 1
                    if (Build.VERSION.SDK_INT >= 34) {
                        requireNotNull(resolver).resolve(
                            register = { callbacks += it },
                            onResolved = onResolved,
                        )
                    } else {
                        answers += onResolved
                    }
                },
                stopResolves = {
                    stopResolveCalls += 1
                    if (Build.VERSION.SDK_INT >= 34) {
                        requireNotNull(resolver).stopAll()
                    } else {
                        completeDuringCleanup()
                    }
                },
                hostAddress = { hostReads += 1; "192.0.2.1" },
                failureMessage = { "terminal:$it" },
            ).collect { states += it }
        }
        runCurrent()
        val listener = listeners.single()
        listener.onServiceFound(info)
        runCurrent()
        assertEquals(1, resolveCalls)
        assertEquals(0, hostReads)
        if (Build.VERSION.SDK_INT >= 34) assertEquals(1, resolver?.outstanding)

        if (terminal) {
            listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_INTERNAL_ERROR)
        } else {
            job.cancel()
        }
        advanceUntilIdle()
        try {
            pendingWork.forEach { it.get(5, TimeUnit.SECONDS) }
        } finally {
            executor.shutdownNow()
        }
        assertTrue(job.isCompleted)
        assertEquals(1, resolveCalls)
        assertEquals(0, hostReads)
        assertEquals(1, stopResolveCalls)
        assertEquals(if (waitDuringCleanup) 1 else 0, completedWhilePlatformWaited)
        assertEquals(1, lock.releaseCount)
        assertFalse(lock.isHeld)
        assertEquals(if (terminal) emptyList() else listOf(listener), stopped)
        if (Build.VERSION.SDK_INT >= 34) {
            assertEquals(0, resolver?.outstanding)
            assertEquals(callbacks, unregistered)
        }
        val finalStates = states.toList()
        assertTrue(finalStates.all { assertIs<DiscoveryState.Active>(it).found.isEmpty() })
        if (terminal) assertEquals("terminal:${NsdManager.FAILURE_INTERNAL_ERROR}", assertIs<DiscoveryState.Active>(states.last()).failure)

        completePending()
        listener.onServiceFound(info)
        listener.onStartDiscoveryFailed(NsdDiscovery.SERVICE_TYPE, NsdManager.FAILURE_MAX_LIMIT)
        advanceUntilIdle()
        assertEquals(1, resolveCalls)
        assertEquals(0, hostReads)
        assertEquals(1, listeners.size)
        assertEquals(1, stopResolveCalls)
        assertEquals(1, lock.releaseCount)
        assertEquals(finalStates, states)
        if (Build.VERSION.SDK_INT >= 34) assertEquals(callbacks, unregistered)
    }

    private fun service() = NsdServiceInfo().apply {
        serviceName = "openbot-lifecycle"
        serviceType = NsdDiscovery.SERVICE_TYPE
        port = 8810
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NsdResolverReleaseRaceTest {
    @Test
    fun callbackBetweenCleanupSnapshotAndRemovalCannotUnregisterTwice() {
        val backing = ConcurrentHashMap.newKeySet<NsdManager.ServiceInfoCallback>()
        val armed = AtomicBoolean()
        val completedInSnapshot = AtomicBoolean()
        val executor = Executors.newSingleThreadExecutor()
        val callbacks = mutableListOf<NsdManager.ServiceInfoCallback>()
        val unregistered = CopyOnWriteArrayList<NsdManager.ServiceInfoCallback>()
        val answers = CopyOnWriteArrayList<NsdServiceInfo>()
        val info = NsdServiceInfo().apply {
            serviceName = "openbot-snapshot-race"
            serviceType = NsdDiscovery.SERVICE_TYPE
            port = 8810
        }
        val registered = object : AbstractMutableSet<NsdManager.ServiceInfoCallback>() {
            override val size: Int get() = backing.size
            override fun add(element: NsdManager.ServiceInfoCallback): Boolean = backing.add(element)
            override fun remove(element: NsdManager.ServiceInfoCallback): Boolean = backing.remove(element)
            override fun iterator(): MutableIterator<NsdManager.ServiceInfoCallback> {
                val iterator = backing.iterator()
                return object : MutableIterator<NsdManager.ServiceInfoCallback> {
                    override fun next(): NsdManager.ServiceInfoCallback = iterator.next()
                    override fun remove() = iterator.remove()
                    override fun hasNext(): Boolean {
                        val hasNext = iterator.hasNext()
                        if (!hasNext && armed.compareAndSet(true, false)) {
                            executor.submit { callbacks.first().onServiceUpdated(info) }.get(5, TimeUnit.SECONDS)
                            completedInSnapshot.set(true)
                        }
                        return hasNext
                    }
                }
            }
        }
        val resolver = ServiceInfoResolver(unregister = { unregistered += it }, registered = registered)
        repeat(2) {
            resolver.resolve(register = { callbacks += it }, onResolved = { answer ->
                if (answer != null) answers += answer
            })
        }
        try {
            armed.set(true)
            resolver.stopAll()
            assertTrue(completedInSnapshot.get())
            assertEquals(1, answers.size)
            assertEquals(0, resolver.outstanding)
            assertEquals(2, unregistered.size)
            callbacks.forEach { callback -> assertEquals(1, unregistered.count { it === callback }) }
            resolver.stopAll()
            callbacks.forEach { it.onServiceUpdated(info) }
            assertEquals(2, unregistered.size)
            callbacks.forEach { callback -> assertEquals(1, unregistered.count { it === callback }) }
        } finally {
            executor.shutdownNow()
        }
    }
}

@Implements(NsdManager::class)
class DiscoveryNsdManagerShadow {
    val browses = mutableListOf<NsdManager.DiscoveryListener>()
    val stopped = mutableListOf<NsdManager.DiscoveryListener>()
    val registrations = mutableListOf<Any>()
    val unregistered = mutableListOf<Any>()
    val legacyResolves = mutableListOf<NsdManager.ResolveListener>()
    var onDiscover: (String, NsdManager.DiscoveryListener) -> Unit = { _, _ -> }
    var onStop: (NsdManager.DiscoveryListener) -> Unit = {}
    var onUnregister: (Any) -> Unit = {}
    var onResolve: (NsdServiceInfo) -> Unit = {}
    var resolveCalls = 0
        private set

    @Implementation
    fun discoverServices(serviceType: String, protocolType: Int, listener: NsdManager.DiscoveryListener) {
        browses += listener
        onDiscover(serviceType, listener)
    }

    @Implementation
    fun stopServiceDiscovery(listener: NsdManager.DiscoveryListener) {
        stopped += listener
        onStop(listener)
    }

    @Implementation
    fun resolveService(service: NsdServiceInfo, listener: NsdManager.ResolveListener) {
        resolveCalls += 1
        legacyResolves += listener
        onResolve(service)
    }

    @Implementation(minSdk = 34)
    fun registerServiceInfoCallback(
        service: NsdServiceInfo,
        executor: Executor,
        @ClassName("android.net.nsd.NsdManager\$ServiceInfoCallback") callback: Any,
    ) {
        resolveCalls += 1
        registrations += callback
        onResolve(service)
    }

    @Implementation(minSdk = 34)
    fun unregisterServiceInfoCallback(
        @ClassName("android.net.nsd.NsdManager\$ServiceInfoCallback") callback: Any,
    ) {
        unregistered += callback
        assertTrue(registrations.remove(callback))
        onUnregister(callback)
    }
}
