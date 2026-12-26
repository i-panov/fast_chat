//
//  SampleHandler.swift
//  Fast Chat Broadcast Extension
//
//  ReplayKit upload extension. It connects to the app's shared Unix socket
//  (<AppGroup>/rtc_SSFD) and streams the screen frames to
//  @livekit/react-native-webrtc's LKRNScreenCaptureController.
//

import CoreMedia
import Dispatch
import Foundation
import ReplayKit

private enum BroadcastConstants {
    // Replaced by plugins/withIosScreenBroadcast.js during prebuild.
    static let appGroupIdentifier = "__APP_GROUP_IDENTIFIER__"
    static let socketFileName = "rtc_SSFD"
}

final class SampleHandler: RPBroadcastSampleHandler {
    private var clientConnection: SocketConnection?
    private var uploader: SampleUploader?
    private var frameCount = 0

    private var socketFilePath: String {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: BroadcastConstants.appGroupIdentifier
        ) else {
            return ""
        }
        return container.appendingPathComponent(BroadcastConstants.socketFileName).path
    }

    override init() {
        super.init()
        if let connection = SocketConnection(filePath: socketFilePath) {
            clientConnection = connection
            setupConnection()
            uploader = SampleUploader(connection: connection)
        }
    }

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        frameCount = 0
        openConnection()
    }

    override func broadcastPaused() {}

    override func broadcastResumed() {}

    override func broadcastFinished() {
        clientConnection?.close()
    }

    override func processSampleBuffer(
        _ sampleBuffer: CMSampleBuffer,
        with sampleBufferType: RPSampleBufferType
    ) {
        guard sampleBufferType == .video else {
            return
        }
        frameCount += 1
        if frameCount % 3 == 0 {
            uploader?.send(sample: sampleBuffer)
        }
    }
}

private extension SampleHandler {
    func setupConnection() {
        clientConnection?.didClose = { [weak self] error in
            if let error {
                self?.finishBroadcastWithError(error)
            } else {
                let stopped = NSError(
                    domain: RPRecordingErrorDomain,
                    code: 10001,
                    userInfo: [NSLocalizedDescriptionKey: "Screen sharing stopped"]
                )
                self?.finishBroadcastWithError(stopped)
            }
        }
    }

    func openConnection() {
        let queue = DispatchQueue(label: "com.fastchat.broadcast.connectTimer")
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(500))
        timer.setEventHandler { [weak self] in
            guard self?.clientConnection?.open() == true else {
                return
            }
            timer.cancel()
        }
        timer.resume()
    }
}
