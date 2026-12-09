import { Api, apiEnsureMediaAccess, apiMediaHeartbeat, apiRefreshMediaTicket, apiReleaseMediaAccess, apiResumeMediaAccess, apiWebRTCConfiguration, apiWebRTCOffer, MediaAccess, managedStreaming, mediaAccessActive, terminateMediaAccess, terminalMediaAccessError, resumableMediaAccessError } from "../api"
import { Component } from "../component/index"
import { Settings, TransportType } from "../component/settings_menu"
import { ControlPacket, ControlPacket_Tags, TerminationReason_Tags, VideoFormats } from "../uniffi/moonlight_common_bindings"
import { wait } from "../util"
import { AudioPlayer, AudioPlayerSetup } from "./audio/index"
import { defaultStreamInputConfig, StreamInput } from "./input"
import { Logger, LogMessageInfo } from "./log"
import { gatherPipeInfo, Pipe, Pipeline, pipelineToString, pipeName } from "./pipeline/index"
import { StreamStats } from "./stats"
import { Transport, TransportAudioType, TransportConnectData, TransportOptions, TransportShutdown, TransportVideoType } from "./transport/index"
import { WebSocketTransport } from "./transport/web_socket"
import { WebRTCTransport } from "./transport/webrtc"
import { allVideoCodecs, andVideoCodecs, emptyVideoCodecs, hasAnyCodec } from "./video"
import { VideoRenderer, VideoRendererSetup } from "./video/index"
import { querySupportedDataVideoCodecs, selectVideoPipeline, VideoPipelineOptions } from "./video/pipeline"
import { StreamPermissions } from "../api_bindings"
import { selectAudioPipeline } from "./audio/pipeline"
import { MicrophonePipe, MicrophoneSource } from "./audio/microphone_pipe"
import { showNotification } from "../component/notification"
import { mediaAuthorityFresh, stopRemoteApplication, transientMediaAccessError } from "./media_access"

export type ExecutionEnvironment = {
    main: boolean
    worker: boolean
}

export type StreamCapabilities = {
    touch: boolean
}

export type InfoEvent = CustomEvent<
    { type: "authority", authority: ViewerAuthority } |
    { type: "app", appName: string } |
    { type: "connectionComplete", capabilities: StreamCapabilities } |
    { type: "videoReady" } |
    { type: "streamEnded", graceful: boolean, message: string | null } |
    { type: "addDebugLine", line: string, additional?: LogMessageInfo }
>
export type ViewerAuthority = { managed: boolean; control: boolean; microphone: boolean; canStopRemote: boolean; verified: boolean; ended: boolean }
type RemoteStopAuthority = { sessionId: string; connectionId: string; epoch: number }
export type InfoEventListener = (event: InfoEvent) => void

export function getStreamerSize(settings: Settings, viewerScreenSize: [number, number]): [number, number] {
    let width, height
    if (settings.videoSize == "720p") {
        width = 1280
        height = 720
    } else if (settings.videoSize == "1080p") {
        width = 1920
        height = 1080
    } else if (settings.videoSize == "1440p") {
        width = 2560
        height = 1440
    } else if (settings.videoSize == "4k") {
        width = 3840
        height = 2160
    } else if (settings.videoSize == "custom") {
        width = settings.videoSizeCustom.width
        height = settings.videoSizeCustom.height
    } else { // native
        width = viewerScreenSize[0]
        height = viewerScreenSize[1]
    }
    return [width, height]
}

function getVideoCodecHint(settings: Settings): VideoFormats {
    let videoCodecHint = emptyVideoCodecs()
    if (settings.videoCodec == "h264") {
        // H.264 is the shared Web/Android compatibility choice. Advertising
        // High 4:4:4 here lets the first Chrome viewer select an upstream that
        // later Android decoders cannot join. Keep that optional profile in
        // the explicit experimental auto mode, not the default H.264 choice.
        videoCodecHint.h264 = true
    } else if (settings.videoCodec == "h265") {
        videoCodecHint.h265 = true
        videoCodecHint.h265Main10 = true
        videoCodecHint.h265Rext8444 = true
        videoCodecHint.h265Rext10444 = true
    } else if (settings.videoCodec == "av1") {
        videoCodecHint.av1Main8 = true
        videoCodecHint.av1Main10 = true
        videoCodecHint.av1High8444 = true
        videoCodecHint.av1High10444 = true
    } else if (settings.videoCodec == "auto") {
        videoCodecHint = allVideoCodecs()
    }

    if (isFirefox()) {
        videoCodecHint.av1Main8 = false
        videoCodecHint.av1Main10 = false
    }

    return videoCodecHint
}

function isFirefox(): boolean {
    return navigator.userAgent.includes("Firefox/")
}

const WEBRTC_CONNECT_TIMEOUT_MS = 15000
const FALLBACK_RECONNECT_DELAY_MS = 500

export class Stream implements Component {
    private logger: Logger = new Logger()

    private api: Api

    private hostId: number
    private appId: number

    private permissions: StreamPermissions
    private settings: Settings

    private divElement = document.createElement("div")
    private eventTarget = new EventTarget()

    private transportOverride: TransportType | null = null
    private stopped = false
    private stopPromise: Promise<boolean> | null = null
    private authorityRecoveryRevision = 0
    private finishReconnectDelay: (() => void) | null = null
    private pipelineGeneration = 0

    private videoRenderer: VideoRenderer | null = null
    private audioPlayer: AudioPlayer | null = null
    private microphoneListener: MicrophoneSource | null = null
    private microphoneResumeKey: string | null = null
    private microphoneSourceKey: string | null = null

    private input: StreamInput
    private stats: StreamStats

    private streamerSize: [number, number]
    private mediaAccess: MediaAccess | null = null
    private mediaHeartbeatTimer: number | null = null
    private authorityExpiryTimer: number | null = null
    private heartbeatOwner: MediaAccess | null = null
    private pendingHeartbeat?: { access: MediaAccess; promise: Promise<boolean> }
    private peerDisconnected = false
    private authorityVerified = true
    private publishedAuthority = ""

    constructor(api: Api, hostId: number, appId: number, settings: Settings, viewerScreenSize: [number, number], permissions: StreamPermissions) {
        this.logger.addInfoListener((info, type) => {
            this.debugLog(info, { type: type ?? undefined })
        })

        this.api = api

        this.hostId = hostId
        this.appId = appId

        this.permissions = permissions
        this.settings = settings
        this.mediaAccess = api.mediaAccess ?? null

        this.streamerSize = getStreamerSize(settings, viewerScreenSize)

        // Stream Input
        const streamInputConfig = defaultStreamInputConfig()
        Object.assign(streamInputConfig, {
            mouseMode: this.settings.mouseMode,
            mouseScrollMode: this.settings.mouseScrollMode,
            touchMode: this.settings.touchMode,
            localCursorSensitivity: this.settings.localCursorSensitivity,
            controllerConfig: this.settings.controllerConfig
        })
        this.input = new StreamInput(streamInputConfig)
        this.publishAuthority()

        // Stream Stats
        this.stats = new StreamStats(this.logger)

        this.startMediaHeartbeat()
        this.startConnection()
    }

    private debugLog(message: string, additional?: LogMessageInfo) {
        for (const line of message.split("\n")) {
            const event: InfoEvent = new CustomEvent("stream-info", {
                detail: { type: "addDebugLine", line, additional }
            })

            this.eventTarget.dispatchEvent(event)
        }
    }

    async startConnection() {
        this.debugLog(`Permissions: ${JSON.stringify(this.permissions)}`)
        let retryDelay = 1000
        while (!this.stopped) {
            const recoveryBeforeAttempt = this.authorityRecoveryRevision
            const desiredTransport = this.transportOverride ?? this.settings.dataTransport
            this.debugLog(`Using transport: ${desiredTransport}`)

            let shutdownReason: TransportShutdown | null = null
            try {
                if (desiredTransport == "auto") {
                    shutdownReason = await this.tryWebRTCTransport()
                    if (shutdownReason == "failednoconnect" && !this.stopped) {
                        this.debugLog("Failed to establish WebRTC connection. Falling back to Web Socket transport.", { type: "ifErrorDescription" })
                        shutdownReason = await this.tryWebSocketTransport()
                    }
                } else if (desiredTransport == "webrtc") {
                    shutdownReason = await this.tryWebRTCTransport()
                } else if (desiredTransport == "websocket") {
                    shutdownReason = await this.tryWebSocketTransport()
                }
            } catch (error) {
                this.debugLog(`Stream transport failed: ${error}`)
                await this.transport?.close()
                this.transport = null
                shutdownReason = "failednoconnect"
            } finally {
                this.cleanupPipelines()
            }

            if (this.stopped || shutdownReason == "disconnect") {
                // The close owner waits for WHEP cleanup before revoking the
                // connection credential. onclose alone may precede that DELETE.
                await this.stop()
                return
            }
            this.debugLog("Stream disconnected; reconnecting", { type: "ifErrorDescription" })
            if (!this.stopped && this.authorityRecoveryRevision === recoveryBeforeAttempt) {
                await this.waitForReconnect(retryDelay)
            }
            retryDelay = this.authorityRecoveryRevision === recoveryBeforeAttempt
                ? Math.min(retryDelay * 2, 30000)
                : 1000
        }
    }

    private waitForReconnect(delay: number): Promise<void> {
        return new Promise(resolve => {
            const finish = () => {
                window.clearTimeout(timer)
                this.finishReconnectDelay = null
                resolve()
            }
            const timer = window.setTimeout(finish, delay)
            this.finishReconnectDelay = finish
        })
    }

    private transport: Transport | null = null

    private setTransport(transport: Transport) {
        this.cleanupPipelines()
        if (this.transport) {
            this.debugLog("Closing old transport")
            this.transport.close()
        }
        this.debugLog("Setting new transport")

        this.transport = transport

        this.input.setControlStream(this.transport.controlStream)
        this.stats.setTransport(this.transport)
    }

    private async createTransportOptions(): Promise<TransportOptions | null> {
        const codecHint = getVideoCodecHint(this.settings)

        const dataCodecs = await this.queryDataVideoCodecs()

        if (!hasAnyCodec(codecHint)) {
            this.debugLog("Couldn't find any supported video format. Change the codec option to H264 in the settings if you're unsure which codecs are supported.", { type: "fatalDescription" })
            return null
        }

        return {
            hostId: this.hostId,
            appId: this.appId,
            width: this.streamerSize[0],
            height: this.streamerSize[1],
            fps: this.settings.fps,
            bitrate: this.settings.bitrate,
            hdr: this.settings.hdr,
            localAudioPlayMode: this.settings.playAudioLocal,
            microphone: this.settings.microphone,
            supportedCodecs: dataCodecs,
            preferredCodecs: codecHint,
        }
    }

    private async tryWebRTCTransport(): Promise<TransportShutdown> {
        if (!this.permissions.allow_transport_webrtc) {
            this.debugLog("Not trying WebRTC transport because permissions disallow it")
            return "failednoconnect"
        }

        this.debugLog("Trying WebRTC transport")

        let mediaAccess: MediaAccess | null = null
        const previousAccess = this.mediaAccess
        const previousApiAccess = this.api.mediaAccess
        try {
            mediaAccess = previousAccess
            if (mediaAccess) await apiRefreshMediaTicket(mediaAccess)
            else mediaAccess = await apiEnsureMediaAccess(this.api, this.hostId, this.appId)
            if (this.stopped || this.mediaAccess !== previousAccess || this.api.mediaAccess !== previousApiAccess) {
                // Only a fresh, unpublished admission belongs to this canceled
                // attempt; the normal stop owner releases any previous access.
                if (mediaAccess && mediaAccess !== previousAccess) await apiReleaseMediaAccess(mediaAccess).catch(() => {})
                return "disconnect"
            }
            this.mediaAccess = mediaAccess
            if (mediaAccess) this.api.mediaAccess = mediaAccess
            // A ticket renews transport admission only. A heartbeat can have invalidated
            // input authority while that request was in flight.
            if (!previousAccess) this.authorityVerified = true
            this.publishAuthority()
            this.startMediaHeartbeat()
            if (this.stopped) {
                this.cleanupMicrophone()
                return "disconnect"
            }
        } catch (error) {
            this.debugLog(`Media control admission failed: ${error}`)
            if (mediaAccess && (!mediaAccessActive(mediaAccess) || terminalMediaAccessError(error))) {
                terminateMediaAccess(mediaAccess)
                if (this.mediaAccess === mediaAccess) await this.stop()
                return "disconnect"
            }
            // The heartbeat owns expired-lease recovery. A ticket request can
            // race that recovery and must not tear down its connection state.
            if (this.mediaAccess) {
                return "failednoconnect"
            }
            return "disconnect"
        }

        // Keep all negotiation requests on this admission, including requests
        // that finish after the shared API has been given a newer connection.
        const streamApi = mediaAccess ? { ...this.api, mediaAccess } : this.api
        // Get configuration
        let config: Awaited<ReturnType<typeof apiWebRTCConfiguration>>
        try {
            config = await apiWebRTCConfiguration(streamApi)
        } catch (error) {
            this.debugLog(`WebRTC configuration failed: ${error}`)
            if (mediaAccess && (!mediaAccessActive(mediaAccess) || terminalMediaAccessError(error))) {
                terminateMediaAccess(mediaAccess)
                if (this.mediaAccess === mediaAccess) await this.stop()
                return "disconnect"
            }
            this.cleanupMicrophone()
            return "failednoconnect"
        }

        if (this.stopped) {
            this.cleanupMicrophone()
            return "disconnect"
        }
        this.debugLog("Received WebRTC Config, Creating Transport")

        // Create transport
        let transport: WebRTCTransport
        try {
            transport = new WebRTCTransport(streamApi, { iceServers: config.iceServers }, this.logger)
        } catch (error) {
            this.debugLog(`WebRTC initialization failed: ${error}`)
            this.cleanupMicrophone()
            return "failednoconnect"
        }
        transport.onConnectivity = connected => {
            if (this.transport !== transport || this.stopped || this.peerDisconnected === !connected) return
            this.peerDisconnected = !connected
            this.publishAuthority()
            this.updateMicrophoneAuthority(this.microphoneAllowed())
        }
        transport.controlStream.onreceive = this.boundReceivePacket

        const onConnect = new Promise<TransportConnectData>(resolve => {
            transport.onconnect = resolve
        })
        const onClose = new Promise<TransportShutdown>(resolve => {
            transport.onclose = resolve
        })

        // Own the peer throughout negotiation so stop/revocation can close it
        // even while capability probing or the offer request is awaiting I/O.
        this.setTransport(transport)

        const options = await this.createTransportOptions()
        if (!options || this.stopped) {
            await transport.close()
            this.cleanupMicrophone()
            return this.stopped ? "disconnect" : "failednoconnect"
        }

        try {
            // Create offer
            const offer = await transport.createOffer(options)
            if (this.stopped) {
                await transport.close()
                return "disconnect"
            }

            // Send Request
            this.debugLog("Sending Offer and waiting for Answer")
            const answer = await apiWebRTCOffer(streamApi, offer)
            this.debugLog("Got Response")

            // Apply answer
            await transport.setAnswer(answer)
        } catch (error) {
            this.debugLog(`failed to connect using webrtc because ${error}`)
            if (mediaAccess && (!mediaAccessActive(mediaAccess) || terminalMediaAccessError(error))) {
                terminateMediaAccess(mediaAccess)
                if (this.mediaAccess === mediaAccess) await this.stop()
                return "disconnect"
            }

            await transport.close()
            this.cleanupMicrophone()
            return "failednoconnect"
        }

        if (this.stopped) {
            await transport.close()
            this.cleanupMicrophone()
            return "disconnect"
        }
        // Wait for negotiation, but don't let a stuck ICE check block fallback forever.
        const onTimeout: Promise<TransportShutdown> =
            wait(WEBRTC_CONNECT_TIMEOUT_MS)
                .then(() => "failednoconnect")

        const connectData: TransportShutdown | TransportConnectData = await Promise.race([
            onConnect,
            onClose,
            onTimeout,
        ])
        if (typeof connectData == "string") {
            this.debugLog(`webrtc connection failed: ${connectData}`)
            await transport.close()
            this.cleanupMicrophone()
            // connection failed
            return connectData
        }

        // -- Connection successful
        await Promise.race([this.onConnect(connectData), onClose])
        this.startMediaHeartbeat()

        const shutdown = await onClose
        this.cleanupMicrophone()
        return shutdown
    }

    private heartbeat(access: MediaAccess): Promise<boolean> {
        if (this.pendingHeartbeat?.access === access) return this.pendingHeartbeat.promise
        const key = this.microphoneAuthorityKey()
        const live = this.mediaAccess === access && key !== null && this.microphoneSourceKey === key &&
            this.microphoneAllowed() && (this.microphoneListener?.isLive() ?? false)
        const promise = apiMediaHeartbeat(access, this.settings.microphone, live)
            .finally(() => {
                if (this.pendingHeartbeat?.promise === promise) this.pendingHeartbeat = undefined
            })
        this.pendingHeartbeat = { access, promise }
        return promise
    }

    private pauseMediaAuthority(retainMicrophoneConsent: boolean) {
        this.authorityVerified = false
        this.publishAuthority()
        this.updateMicrophoneAuthority(false, retainMicrophoneConsent)
    }

    private scheduleAuthorityExpiry(access: MediaAccess) {
        if (this.mediaAccess !== access || this.stopped) return
        if (this.authorityExpiryTimer != null) window.clearTimeout(this.authorityExpiryTimer)
        this.authorityExpiryTimer = null
        if (!this.authorityVerified) return
        if (!mediaAuthorityFresh(access)) {
            this.pauseMediaAuthority(true)
            return
        }
        this.authorityExpiryTimer = window.setTimeout(() => this.scheduleAuthorityExpiry(access),
            Math.max(1, Math.ceil(access.authorityExpiresAt - performance.now())))
    }

    private startMediaHeartbeat() {
        if (!this.mediaAccess || !mediaAccessActive(this.mediaAccess) || this.stopped || this.heartbeatOwner != null) return
        const access = this.heartbeatOwner = this.mediaAccess
        this.scheduleAuthorityExpiry(access)
        let retryDelay = 500
        const send = async () => {
            if (this.heartbeatOwner !== access || this.mediaAccess !== access || this.stopped) return
            if (!mediaAccessActive(access)) { await this.stop(); return }
            const sentAt = performance.now()
            const previousDeadline = access.authorityExpiresAt
            let retry = false
            try {
                let accepted: boolean
                try {
                    accepted = await this.heartbeat(access)
                } catch (error) {
                    if (this.mediaAccess !== access || this.stopped) return
                    if (!resumableMediaAccessError(error)) throw error
                    this.pauseMediaAuthority(true)
                    accepted = await apiResumeMediaAccess(access)
                    // Only actual WebRTC negotiation needs a media ticket. A
                    // late control reply also cannot race stop's WHEP DELETE.
                    if (this.mediaAccess !== access || this.stopped) {
                        if (!this.stopped) await apiReleaseMediaAccess(access).catch(() => {})
                        return
                    }
                }
                if (this.mediaAccess !== access || this.stopped) return
                if (!accepted || !mediaAuthorityFresh(access)) {
                    retry = true
                    this.scheduleAuthorityExpiry(access)
                    return
                }
                if (this.authorityVerified && performance.now() >= previousDeadline) this.pauseMediaAuthority(true)
                const authorityRecovered = !this.authorityVerified
                this.authorityVerified = true
                retryDelay = 500
                this.scheduleAuthorityExpiry(access)
                if (authorityRecovered) {
                    // A verified control request can recover after the browser
                    // refreshes its LAN route. A prior failure's backoff is stale.
                    this.authorityRecoveryRevision++
                    this.finishReconnectDelay?.()
                }
                this.publishAuthority()
                this.updateMicrophoneAuthority(this.microphoneAllowed())
                if (this.microphoneAllowed() && this.microphoneResumeKey &&
                    this.microphoneResumeKey === this.microphoneSourceKey && this.microphoneListener) {
                    this.microphoneResumeKey = null
                    void this.microphoneListener.resumeCapture().catch(() => {})
                }
            } catch (error) {
                if (this.mediaAccess !== access || this.stopped) {
                    if (!this.stopped && mediaAccessActive(access)) await apiReleaseMediaAccess(access).catch(() => {})
                    return
                }
                this.debugLog(`Media heartbeat failed: ${error}`)
                if (!mediaAccessActive(access) || terminalMediaAccessError(error)) {
                    terminateMediaAccess(access)
                    await this.stop()
                } else {
                    retry = true
                    const transient = transientMediaAccessError(error)
                    if (!transient || !mediaAuthorityFresh(access)) this.pauseMediaAuthority(transient)
                }
            } finally {
                if (this.heartbeatOwner === access && this.mediaAccess === access && !this.stopped) {
                    const delay = retry ? retryDelay : Math.max(0, 5000 - (performance.now() - sentAt))
                    if (retry) retryDelay = Math.min(5000, 2 * retryDelay)
                    this.mediaHeartbeatTimer = window.setTimeout(send, delay)
                }
            }
        }
        void send()
    }

    private async releaseMediaAccess() {
        this.cleanupMicrophone()
        this.microphoneResumeKey = null
        this.clearMediaHeartbeat()
        if (!this.mediaAccess) return
        const access = this.mediaAccess
        this.mediaAccess = null
        if (this.api.mediaAccess === access) this.api.mediaAccess = null
        try { await apiReleaseMediaAccess(access) } catch (error) { this.debugLog(`Media disconnect failed: ${error}`) }
    }

    private clearMediaHeartbeat() {
        this.heartbeatOwner = null
        if (this.authorityExpiryTimer != null) window.clearTimeout(this.authorityExpiryTimer)
        this.authorityExpiryTimer = null
        if (this.mediaHeartbeatTimer == null) return
        window.clearTimeout(this.mediaHeartbeatTimer)
        this.mediaHeartbeatTimer = null
    }

    private cleanupMicrophone() {
        const microphone = this.microphoneListener
        const key = this.microphoneAuthorityKey()
        if (this.stopped || !key) this.microphoneResumeKey = null
        else if (microphone?.isLive?.() && this.microphoneSourceKey === key) this.microphoneResumeKey = key
        this.microphoneSourceKey = null
        this.microphoneListener = null
        try { microphone?.cleanup() }
        catch (error) { this.debugLog(`Failed to release microphone: ${error}`) }
    }

    private cleanupPipelines() {
        // Invalidate pending selection/builds before releasing their published outputs.
        this.pipelineGeneration++
        const outputs = [this.videoRenderer, this.audioPlayer]
        this.videoRenderer = null
        this.audioPlayer = null
        this.stats.setVideoPipeline("", null)
        this.stats.setAudioPipeline("", null)
        this.cleanupMicrophone()
        for (const output of outputs) {
            if (!output) continue
            try { output.unmount(this.divElement) }
            catch (error) { this.debugLog(`Failed to unmount media output: ${error}`) }
            try { output.cleanup() }
            catch (error) { this.debugLog(`Failed to release media output: ${error}`) }
        }
    }

    private isCurrentPipeline(transport: Transport, generation: number): boolean {
        return !this.stopped && this.transport === transport && this.pipelineGeneration === generation
    }
    private microphoneAllowed(): boolean {
        return this.settings.microphone && this.getAuthority().microphone
    }
    getAuthority(): ViewerAuthority {
        const managed = managedStreaming()
        const verified = !this.stopped && !this.peerDisconnected && this.authorityVerified && (!managed || (this.mediaAccess != null && mediaAuthorityFresh(this.mediaAccess)))
        const control = verified && (!managed || this.mediaAccess?.role === "controller")
        return { managed, verified, control, microphone: control && (!managed || this.mediaAccess?.microphoneEnabled === true),
            canStopRemote: managed && control && this.mediaAccess?.canStopRemote === true, ended: this.stopped }
    }

    remoteStopAuthority(): RemoteStopAuthority | null {
        const access = this.mediaAccess
        if (!this.getAuthority().canStopRemote || access == null || access.controlEpoch == null) return null
        return { sessionId: access.sessionId, connectionId: access.connectionId, epoch: access.controlEpoch }
    }

    hasRemoteStopAuthority(confirmed: RemoteStopAuthority): boolean {
        const current = this.remoteStopAuthority()
        return current != null && current.sessionId === confirmed.sessionId &&
            current.connectionId === confirmed.connectionId && current.epoch === confirmed.epoch
    }

    async stopRemote(confirmed: RemoteStopAuthority): Promise<"stopped" | "stopping"> {
        const access = this.mediaAccess
        if (!access || !this.hasRemoteStopAuthority(confirmed)) {
            throw new Error("Control authority changed")
        }
        const outcome = await stopRemoteApplication(access, confirmed.epoch)
        if (this.mediaAccess === access) await this.stop().catch(() => {})
        return outcome
    }
    private publishAuthority() {
        const authority = this.getAuthority()
        const key = authority.control ? JSON.stringify([this.mediaAccess?.sessionId ?? "legacy", this.mediaAccess?.connectionId, this.mediaAccess?.controlEpoch]) : null
        this.input.setAuthority(key, authority.managed ? this.mediaAccess?.authorityExpiresAt ?? 0 : undefined)
        const serialized = JSON.stringify(authority)
        if (serialized === this.publishedAuthority) return
        this.publishedAuthority = serialized
        this.eventTarget.dispatchEvent(new CustomEvent("stream-info", { detail: { type: "authority", authority } }))
    }
    private microphoneAuthorityKey(): string | null {
        const access = this.mediaAccess
        if (this.stopped || !this.settings.microphone || !access || !mediaAccessActive(access) || access.role !== "controller" || !access.microphoneEnabled ||
            !Number.isSafeInteger(access.controlEpoch) || access.controlEpoch <= 0) return null
        return JSON.stringify([access.sessionId, access.connectionId, access.controlEpoch])
    }
    private updateMicrophoneAuthority(allowed: boolean, retainConsent = false): void {
        if (!allowed) {
            const key = retainConsent ? this.microphoneAuthorityKey() : null
            if (!key) this.microphoneResumeKey = null
            else if (this.microphoneSourceKey === key && this.microphoneListener?.isLive()) this.microphoneResumeKey = key
            this.microphoneSourceKey = null
            this.microphoneListener?.setAllowed(false)
            return
        }
        const key = this.microphoneAuthorityKey()
        if (this.microphoneSourceKey && key !== this.microphoneSourceKey) {
            this.microphoneResumeKey = null
            this.microphoneListener?.setAllowed(false)
        }
        if (this.microphoneResumeKey && this.microphoneResumeKey !== key) this.microphoneResumeKey = null
        this.microphoneSourceKey = key
        this.microphoneListener?.setAllowed(allowed)
    }
    private async tryWebSocketTransport(): Promise<TransportShutdown | null> {
        // A signed media ticket is an explicit authorization for the WebRTC
        // gateway. Do not silently downgrade to the legacy WebSocket path,
        // which cannot carry the ticket header and would bypass admission.
        const mediaQuery = new URLSearchParams(window.location.search)
        if (managedStreaming() || mediaQuery.has("mediaTicket") || mediaQuery.has("mediaControlUrl")) {
            this.debugLog("Not trying WebSocket transport because a media ticket requires WebRTC admission")
            return "failednoconnect"
        }
        if (!this.permissions.allow_transport_websockets) {
            this.debugLog("Not trying WebSocket transport becaues permissions disallow it")
            return null
        }

        this.debugLog("Trying Web Socket transport")

        const options = await this.createTransportOptions()
        if (!options || this.stopped) {
            return null
        }

        const transport = new WebSocketTransport(this.api, this.logger)

        // Add listeners
        transport.controlStream.onreceive = this.boundReceivePacket

        const onConnect = new Promise<TransportConnectData>(resolve => {
            transport.onconnect = resolve
        })
        const onClose = new Promise<TransportShutdown>(resolve => {
            transport.onclose = resolve
        })

        // Own the socket while it is still opening so stop can cancel the handshake.
        this.setTransport(transport)
        // Start stream
        await transport.startStream(options)

        if (this.stopped) {
            await transport.close()
            return "disconnect"
        }

        const connectData = await Promise.race([
            onConnect,
            onClose,
        ])

        if (typeof connectData == "string") {
            this.debugLog(`web socket connection failed: ${connectData}`)
            await transport.close()
            // connection failed
            return connectData
        }

        // An unmanaged WebSocket fallback now has a connected transport of its own.
        if (this.peerDisconnected && !this.stopped) {
            this.peerDisconnected = false
            this.publishAuthority()
        }
        await Promise.race([this.onConnect(connectData), onClose])

        return await onClose
    }

    private async onConnect(connectData: TransportConnectData) {
        if (this.stopped || !this.transport) return
        const transport = this.transport
        const generation = this.pipelineGeneration
        this.logger.debug("connected successfully, creating video and audio pipelines")

        // Dispatch app event
        let event: InfoEvent = new CustomEvent("stream-info", {
            detail: {
                type: "app", appName: connectData.appName
            }
        })
        this.eventTarget.dispatchEvent(event)

        // Set input
        this.input.onStreamStart(connectData.capabilities, [connectData.videoSetup.width, connectData.videoSetup.height])

        if (this.settings.microphone && !connectData.microphoneType) {
            const micUnsupportedMessage = "Microphone is not supported by the host or the data transport option"
            this.logger.debug(micUnsupportedMessage)
            showNotification(micUnsupportedMessage)
        }

        // Create pipelines
        await this.createPipelines(connectData)
        if (!this.isCurrentPipeline(transport, generation)) return

        event = new CustomEvent("stream-info", {
            detail: {
                type: "connectionComplete", capabilities: connectData.capabilities
            }
        })
        this.eventTarget.dispatchEvent(event)
    }

    private async createPipelines(connectData: TransportConnectData): Promise<void> {
        const transport = this.transport
        const generation = this.pipelineGeneration
        if (!transport || this.stopped) return
        // Print supported pipes
        const pipesInfo = await gatherPipeInfo()
        if (!this.isCurrentPipeline(transport, generation)) return

        this.logger.debug(`Supported Pipes: {`)
        let isFirst = true
        for (const [pipe, info] of pipesInfo) {
            this.logger.debug(`${isFirst ? "" : ","}"${pipeName(pipe)}": ${JSON.stringify(info)}`)
            isFirst = false
        }
        this.logger.debug(`}`)

        const codecSupport = emptyVideoCodecs()
        codecSupport[connectData.videoSetup.codec] = true

        // Create pipelines
        const [gotVideoRenderer, _gotAudioPlayer, _gotMicrophone] = await Promise.all([
            this.createVideoRenderer(connectData.videoType, connectData.videoSetup),
            this.createAudioPlayer(connectData.audioType, connectData.audioSetup),
            this.configureMicrophone(connectData.microphoneType),
        ])
        if (!this.isCurrentPipeline(transport, generation)) return

        const videoPipelineName = `${connectData.videoType} (transport) -> ${this.videoRenderer?.implementationName} (renderer)`
        this.debugLog(`Using video pipeline: ${videoPipelineName}`)

        const audioPipelineName = `${connectData.audioType} (transport) -> ${this.audioPlayer?.implementationName} (player)`
        this.debugLog(`Using audio pipeline: ${audioPipelineName}`)

        if (!gotVideoRenderer) {
            this.logger.debug("Failed to start stream because no compatible video renderer was found", { type: "fatalDescription" })
            // TODO: make this error cleaner
            throw "error"
        }

        this.stats.setVideoPipeline(videoPipelineName, this.videoRenderer)
        this.stats.setAudioPipeline(audioPipelineName, this.audioPlayer)
    }

    private async queryDataVideoCodecs(): Promise<VideoFormats> {
        const codecHint = getVideoCodecHint(this.settings)

        const videoSettings: VideoPipelineOptions = {
            supportedVideoCodecs: codecHint,
            canvasRenderer: this.settings.canvasRenderer,
            forceVideoElementRenderer: this.settings.forceVideoElementRenderer,
            canvasVsync: this.settings.canvasVsync
        }

        const codecs = await querySupportedDataVideoCodecs(videoSettings, this.logger)
        if (!codecs) {
            this.logger.debug("failed to query video pipelines for information! Disabling high codecs. This could lead to no video being visible!")
            const baseCodecs = {
                h264: true,
                h264High8444: true,
                h265: true,
                h265Main10: true,
                h265Rext8444: true,
                h265Rext10444: true,
                av1Main8: true,
                av1Main10: true,
                av1High8444: true,
                av1High10444: true
            }

            videoSettings.supportedVideoCodecs = andVideoCodecs(codecHint, baseCodecs)
        }

        return codecs
    }
    private async createVideoRenderer(videoType: TransportVideoType, videoSetup: VideoRendererSetup): Promise<boolean> {
        if (this.videoRenderer) {
            this.debugLog("Found an old video renderer -> cleaning it up")

            this.videoRenderer.unmount(this.divElement)
            this.videoRenderer.cleanup()
            this.videoRenderer = null
        }
        const transport = this.transport
        const generation = this.pipelineGeneration
        if (!transport || this.stopped) {
            this.debugLog("Failed to setup video without transport")
            return false
        }

        const supportedVideoCodecs = emptyVideoCodecs()
        supportedVideoCodecs[videoSetup.codec] = true

        const videoSettings: VideoPipelineOptions = {
            supportedVideoCodecs,
            canvasRenderer: this.settings.canvasRenderer,
            forceVideoElementRenderer: this.settings.forceVideoElementRenderer,
            canvasVsync: this.settings.canvasVsync
        }

        const pipeline = await selectVideoPipeline(videoType, videoSettings, this.logger)
        if (!pipeline || !this.isCurrentPipeline(transport, generation)) {
            return false
        }
        this.logger.debug(`Trying to build video pipeline ${pipelineToString(pipeline)}`)

        const renderer = await transport.connectVideoPipeline(pipeline) as VideoRenderer
        if (!this.isCurrentPipeline(transport, generation)) {
            renderer.cleanup()
            return false
        }
        this.videoRenderer = renderer
        renderer.mount(this.divElement)
        await renderer.setup(videoSetup)
        return this.isCurrentPipeline(transport, generation) && this.videoRenderer === renderer
    }
    private async createAudioPlayer(audioType: TransportAudioType, audioSetup: AudioPlayerSetup): Promise<boolean> {
        if (this.audioPlayer) {
            this.debugLog("Found an old audio player -> cleaning it up")

            this.audioPlayer.unmount(this.divElement)
            this.audioPlayer.cleanup()
            this.audioPlayer = null
        }
        const transport = this.transport
        const generation = this.pipelineGeneration
        if (!transport || this.stopped) {
            this.debugLog("Failed to setup audio without transport")
            return false
        }

        const pipeline = await selectAudioPipeline(audioType, {}, this.logger)
        if (!pipeline || !this.isCurrentPipeline(transport, generation)) {
            return false
        }
        this.logger.debug(`Trying to build audio pipeline ${pipelineToString(pipeline)}`)

        const player = await transport.connectAudioPipeline(pipeline) as AudioPlayer
        if (!this.isCurrentPipeline(transport, generation)) {
            player.cleanup()
            return false
        }
        this.audioPlayer = player
        player.mount(this.divElement)
        await player.setup(audioSetup)
        return this.isCurrentPipeline(transport, generation) && this.audioPlayer === player
    }
    private async configureMicrophone(type: string | null) {
        if (!type) {
            return
        }

        if (!this.transport) {
            this.debugLog("Failed to setup microphone without transport")
            return
        }

        // TODO: make this more dynamic
        let pipeline: Pipeline | null = null
        if (type == "audiotrack") {
            pipeline = { pipes: [MicrophonePipe] }
        }
        if (!pipeline) {
            this.debugLog("Failed to setup microphone because no pipeline exists")
            return
        }

        const transport = this.transport
        const generation = this.pipelineGeneration
        const source = await transport.connectMicrophonePipeline(pipeline) as MicrophoneSource | null
        if (!this.isCurrentPipeline(transport, generation)) { source?.cleanup(); return }
        source?.configure(this.settings.microphoneInput)
        source?.setAllowed(this.microphoneAllowed())
        this.microphoneListener?.cleanup()
        this.microphoneListener = source
        this.microphoneSourceKey = this.microphoneAuthorityKey()
        if (source && this.microphoneResumeKey && this.microphoneResumeKey === this.microphoneSourceKey && this.mediaAccess) {
            const access = this.mediaAccess
            try {
                if (!await this.heartbeat(access)) return
                if (!this.isCurrentPipeline(transport, generation) || this.microphoneListener !== source || this.mediaAccess !== access) return
                this.updateMicrophoneAuthority(this.microphoneAllowed())
                if (this.microphoneResumeKey && this.microphoneResumeKey === this.microphoneSourceKey) {
                    this.microphoneResumeKey = null
                    await source.resumeCapture()
                }
            } catch (error) {
                if (this.microphoneListener === source) this.updateMicrophoneAuthority(false)
                this.debugLog(`Microphone resume authorization failed: ${error}`)
                if (this.mediaAccess === access && (!mediaAccessActive(access) || terminalMediaAccessError(error))) {
                    terminateMediaAccess(access)
                    await this.stop()
                }
            }
        }
    }

    mount(parent: HTMLElement): void {
        parent.appendChild(this.divElement)
    }
    unmount(parent: HTMLElement): void {
        parent.removeChild(this.divElement)
    }

    getVideoRenderer(): VideoRenderer | null {
        return this.videoRenderer
    }
    getAudioPlayer(): AudioPlayer | null {
        return this.audioPlayer
    }
    getMicrophoneListener(): Pipe | null {
        return this.microphoneAllowed() ? this.microphoneListener : null
    }

    stop(): Promise<boolean> {
        if (this.stopPromise) return this.stopPromise
        const transport = this.transport
        this.transport = null
        // Publish the owner promise before synchronous authority listeners run.
        // Local permission/resource cleanup still completes before remote I/O.
        this.stopPromise = Promise.resolve().then(async () => {
            try { await transport?.close() }
            finally { await this.releaseMediaAccess() }
            return true
        })
        this.stopped = true
        this.finishReconnectDelay?.()
        this.authorityVerified = false
        this.clearMediaHeartbeat()
        this.publishAuthority()
        this.input.setControlStream(null)
        this.stats.setEnabled(false)
        this.stats.setTransport(null)
        this.cleanupPipelines()
        return this.stopPromise
    }

    private boundReceivePacket = this.onReceivePacket.bind(this)
    private async onReceivePacket(packet: ControlPacket) {
        switch (packet.tag) {
            case ControlPacket_Tags.ServerTermination: {
                const reason = packet.inner.reason
                const graceful = reason.tag == TerminationReason_Tags.Long && reason.inner[0] == 0x80030023

                // close the transport
                this.stop()

                let message = null
                if (graceful) {
                    message = "The host ended the stream gracefully."
                } else {
                    message = `The host ended the stream (code 0x${reason.inner[0].toString(16)})`
                }

                const event: InfoEvent = new CustomEvent("stream-info", {
                    detail: { type: "streamEnded", graceful, message }
                })

                this.eventTarget.dispatchEvent(event)
                return
            }
            case ControlPacket_Tags.HdrMode:
                if (this.videoRenderer && this.videoRenderer.setHdrMode) {
                    this.videoRenderer?.setHdrMode(packet.inner.enabled, packet.inner.sunshine)
                }
                break
        }

        this.input.onReceivePacket(packet)
    }

    // -- Class Api
    addInfoListener(listener: InfoEventListener) {
        this.eventTarget.addEventListener("stream-info", listener as EventListenerOrEventListenerObject)
    }
    removeInfoListener(listener: InfoEventListener) {
        this.eventTarget.removeEventListener("stream-info", listener as EventListenerOrEventListenerObject)
    }

    getInput(): StreamInput {
        return this.input
    }
    getStats(): StreamStats {
        return this.stats
    }

    getStreamerSize(): [number, number] {
        return this.streamerSize
    }
}
