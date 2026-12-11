package com.androidmactransfer.app.data.tcp

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID

private const val TAG = "TcpClient"

/** Connect timeout in milliseconds. */
private const val CONNECT_TIMEOUT_MS = 5_000L

/** Maximum time waiting for HELLO_ACK after sending HELLO. */
private const val HANDSHAKE_TIMEOUT_MS = 8_000L

/**
 * Coroutine-based TCP client for a single connection to one macOS device.
 *
 * Lifecycle:
 *   1. Call [connect] — transitions Disconnected → Connecting → Connected | Failed.
 *   2. On success, spawns a background read loop that emits incoming [ControlMessage]s to [incomingMessages].
 *   3. Call [sendControlMessage] to write framed messages over the active connection.
 *   4. Call [disconnect] to send GOODBYE and close cleanly.
 *
 * Thread safety: [state] is a [StateFlow] safe to observe from any coroutine.
 * All socket I/O runs on [Dispatchers.IO].
 */
class TcpClient(
    private val host: InetAddress,
    private val port: Int,
    private val localDeviceName: String,
    private val localDeviceId: String = ""
) {

    private val _state = MutableStateFlow<ConnectionState>(ConnectionState.Disconnected)
    val state: StateFlow<ConnectionState> = _state.asStateFlow()

    private val _incomingMessages = MutableSharedFlow<ControlMessage>(extraBufferCapacity = 64)
    val incomingMessages: SharedFlow<ControlMessage> = _incomingMessages.asSharedFlow()

    private val _incomingBinaryChunks = MutableSharedFlow<com.androidmactransfer.app.core.transfer.BinaryChunk>(extraBufferCapacity = 64)
    val incomingBinaryChunks: SharedFlow<com.androidmactransfer.app.core.transfer.BinaryChunk> = _incomingBinaryChunks.asSharedFlow()

    private var socket: Socket? = null
    private var output: DataOutputStream? = null
    private var input: DataInputStream?  = null
    private var readLoopJob: Job? = null

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Opens a TCP connection to [host]:[port], sends HELLO, and waits for HELLO_ACK.
     *
     * @param scope CoroutineScope used to launch the background frame reader loop once connected.
     * @return the [ConnectedSession] on success, or null on failure (state is [ConnectionState.Failed]).
     */
    suspend fun connect(scope: CoroutineScope): ConnectedSession? = withContext(Dispatchers.IO) {
        if (_state.value !is ConnectionState.Disconnected &&
            _state.value !is ConnectionState.Failed) {
            Log.w(TAG, "connect() called while not disconnected — ignoring")
            return@withContext null
        }

        _state.value = ConnectionState.Connecting
        Log.i(TAG, "Connecting to $host:$port")

        try {
            val sock = Socket()
            sock.connect(InetSocketAddress(host, port), CONNECT_TIMEOUT_MS.toInt())
            sock.soTimeout = 0 // blocking reads; timeouts handled via coroutine cancellation
            sock.tcpNoDelay = true

            val out = DataOutputStream(sock.getOutputStream().buffered())
            val inp = DataInputStream(sock.getInputStream().buffered())

            socket = sock
            output = out
            input  = inp

            // ── Send HELLO ─────────────────────────────────────────────────
            val sessionId = UUID.randomUUID().toString()
            val hello = ControlMessage.Hello(
                sessionId  = sessionId,
                deviceId   = localDeviceId,
                deviceName = localDeviceName
            )
            val helloJson = ControlMessage.toJson(hello)
            Log.d(TAG, "Sending HELLO: $helloJson")
            FrameCodec.writeFrame(out, helloJson)
            out.flush()

            // ── Receive HELLO_ACK (with timeout) ───────────────────────────
            val ackJson = withTimeoutOrNull(HANDSHAKE_TIMEOUT_MS) {
                withContext(Dispatchers.IO) {
                    FrameCodec.readFrameAsString(inp)
                }
            } ?: run {
                fail("Handshake timed out after ${HANDSHAKE_TIMEOUT_MS}ms")
                return@withContext null
            }

            Log.d(TAG, "Received: $ackJson")

            val response = try {
                ControlMessage.fromJson(ackJson)
            } catch (e: Exception) {
                fail("Invalid HELLO_ACK: ${e.message}")
                return@withContext null
            }

            when (response) {
                is ControlMessage.HelloAck -> {
                    // Validate protocol version
                    if (response.protocolVersion != ControlMessage.PROTOCOL_VERSION) {
                        fail("Protocol version mismatch: remote=${response.protocolVersion}, local=${ControlMessage.PROTOCOL_VERSION}")
                        return@withContext null
                    }
                    // Validate echoed session ID
                    if (response.sessionId != sessionId) {
                        fail("Session ID mismatch in HELLO_ACK")
                        return@withContext null
                    }
                    val session = ConnectedSession(
                        sessionId     = sessionId,
                        remoteName    = response.deviceName,
                        remoteVersion = response.protocolVersion,
                        macDeviceId   = response.macDeviceId
                    )
                    _state.value = ConnectionState.Connected(session)
                    Log.i(TAG, "Connected to '${response.deviceName}' (session $sessionId)")

                    // Start background receive loop
                    startReceiveLoop(scope)

                    session
                }
                is ControlMessage.ErrorMsg -> {
                    fail("Remote sent ERROR: [${response.code}] ${response.message}")
                    null
                }
                else -> {
                    fail("Expected HELLO_ACK, got ${response.type}")
                    null
                }
            }
        } catch (e: Exception) {
            fail("Connection failed: ${e.message ?: e::class.simpleName}")
            null
        }
    }

    /**
     * Sends a framed [ControlMessage] over the active connection.
     */
    suspend fun sendControlMessage(message: ControlMessage): Boolean = withContext(Dispatchers.IO) {
        val out = output ?: return@withContext false
        try {
            val json = ControlMessage.toJson(message)
            Log.d(TAG, "Sending message: $json")
            synchronized(out) {
                FrameCodec.writeFrame(out, json)
                out.flush()
            }
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send message: ${e.message}")
            fail("Send failed: ${e.message}")
            false
        }
    }

    /**
     * Sends a [com.androidmactransfer.app.core.transfer.BinaryChunk] over the active connection.
     */
    suspend fun sendBinaryChunk(chunk: com.androidmactransfer.app.core.transfer.BinaryChunk): Boolean = withContext(Dispatchers.IO) {
        val out = output ?: return@withContext false
        try {
            val encoded = com.androidmactransfer.app.core.transfer.BinaryChunk.encode(chunk)
            synchronized(out) {
                FrameCodec.writeFrame(out, encoded)
                out.flush()
            }
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send binary chunk: ${e.message}")
            fail("Chunk send failed: ${e.message}")
            false
        }
    }

    /**
     * Sends GOODBYE and closes the socket.
     * Safe to call from any thread/dispatcher; no-op if already disconnected.
     */
    suspend fun disconnect() = withContext(Dispatchers.IO) {
        readLoopJob?.cancel()
        readLoopJob = null

        val out = output
        if (out != null) {
            try {
                FrameCodec.writeFrame(out, ControlMessage.toJson(ControlMessage.Goodbye))
                out.flush()
                Log.d(TAG, "GOODBYE sent")
            } catch (e: Exception) {
                Log.w(TAG, "Error sending GOODBYE: ${e.message}")
            }
        }
        closeSocket()
        _state.value = ConnectionState.Disconnected
        Log.i(TAG, "Disconnected")
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private fun startReceiveLoop(scope: CoroutineScope) {
        readLoopJob?.cancel()
        readLoopJob = scope.launch(Dispatchers.IO) {
            val inp = input ?: return@launch
            try {
                while (isActive) {
                    val rawPayload = FrameCodec.readFrame(inp)
                    if (rawPayload.isNotEmpty() && rawPayload[0] == com.androidmactransfer.app.core.transfer.BinaryChunk.FRAME_TYPE_BINARY_CHUNK) {
                        try {
                            val chunk = com.androidmactransfer.app.core.transfer.BinaryChunk.decode(rawPayload)
                            _incomingBinaryChunks.emit(chunk)
                        } catch (e: Exception) {
                            Log.e(TAG, "Error decoding binary chunk: ${e.message}")
                        }
                    } else {
                        val frameJson = rawPayload.toString(Charsets.UTF_8)
                        Log.d(TAG, "Received frame: $frameJson")
                        try {
                            val message = ControlMessage.fromJson(frameJson)
                            if (message is ControlMessage.Goodbye) {
                                Log.i(TAG, "Received remote GOODBYE")
                                _state.value = ConnectionState.Disconnected
                                closeSocket()
                                break
                            }
                            _incomingMessages.emit(message)
                        } catch (e: Exception) {
                            Log.e(TAG, "Error parsing incoming frame: ${e.message}")
                        }
                    }
                }
            } catch (e: Exception) {
                if (isActive) {
                    Log.w(TAG, "Receive loop ended: ${e.message}")
                    fail("Connection lost: ${e.message}")
                }
            }
        }
    }

    private fun fail(reason: String) {
        Log.e(TAG, reason)
        readLoopJob?.cancel()
        readLoopJob = null
        closeSocket()
        _state.value = ConnectionState.Failed(reason)
    }

    private fun closeSocket() {
        try { socket?.close() } catch (_: Exception) {}
        socket = null
        output = null
        input  = null
    }
}
