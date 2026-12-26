//
//  SampleUploader.swift
//  Fast Chat Broadcast Extension
//
//  Encodes ReplayKit video samples as the HTTP-framed JPEG messages consumed by
//  @livekit/react-native-webrtc's LKRNScreenCapturer.
//

import CFNetwork
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ReplayKit

private enum UploaderConstants {
    static let bufferMaxLength = 10240
    static let scaleFactor = 2.0
}

final class SampleUploader {
    private static let imageContext = CIContext(options: nil)

    @Atomic private var isReady = false
    private let connection: SocketConnection

    private var dataToSend: Data?
    private var byteIndex = 0

    private let serialQueue: DispatchQueue

    init(connection: SocketConnection) {
        self.connection = connection
        serialQueue = DispatchQueue(label: "com.fastchat.broadcast.sampleUploader")
        setupConnection()
    }

    @discardableResult
    func send(sample buffer: CMSampleBuffer) -> Bool {
        guard isReady else {
            return false
        }
        isReady = false
        dataToSend = prepare(sample: buffer)
        byteIndex = 0
        serialQueue.async { [weak self] in
            self?.sendDataChunk()
        }
        return true
    }
}

private extension SampleUploader {
    func setupConnection() {
        connection.didOpen = { [weak self] in
            self?.isReady = true
        }
        connection.streamHasSpaceAvailable = { [weak self] in
            self?.serialQueue.async {
                if let success = self?.sendDataChunk() {
                    self?.isReady = !success
                }
            }
        }
    }

    @discardableResult
    func sendDataChunk() -> Bool {
        guard let dataToSend else {
            return false
        }
        var bytesLeft = dataToSend.count - byteIndex
        var length = min(bytesLeft, UploaderConstants.bufferMaxLength)

        length = dataToSend[byteIndex..<(byteIndex + length)].withUnsafeBytes {
            guard let pointer = $0.bindMemory(to: UInt8.self).baseAddress else {
                return 0
            }
            return connection.writeToStream(buffer: pointer, maxLength: length)
        }

        if length > 0 {
            byteIndex += length
            bytesLeft -= length
            if bytesLeft == 0 {
                self.dataToSend = nil
                byteIndex = 0
            }
        }
        return true
    }

    func prepare(sample buffer: CMSampleBuffer) -> Data? {
        guard let imageBuffer = CMSampleBufferGetImageBuffer(buffer) else {
            return nil
        }
        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        let scaleFactor = UploaderConstants.scaleFactor
        let width = CVPixelBufferGetWidth(imageBuffer) / Int(scaleFactor)
        let height = CVPixelBufferGetHeight(imageBuffer) / Int(scaleFactor)
        let orientation = CMGetAttachment(
            buffer,
            key: RPVideoSampleOrientationKey as CFString,
            attachmentModeOut: nil
        )?.uintValue ?? 0

        let scaleTransform = CGAffineTransform(
            scaleX: CGFloat(1.0 / scaleFactor),
            y: CGFloat(1.0 / scaleFactor)
        )
        guard let messageData = jpegData(from: imageBuffer, scale: scaleTransform) else {
            return nil
        }

        let httpResponse = CFHTTPMessageCreateResponse(
            nil,
            200,
            nil,
            kCFHTTPVersion1_1
        ).takeRetainedValue()
        CFHTTPMessageSetHeaderFieldValue(
            httpResponse,
            "Content-Length" as CFString,
            "\(messageData.count)" as CFString
        )
        CFHTTPMessageSetHeaderFieldValue(
            httpResponse,
            "Buffer-Width" as CFString,
            "\(width)" as CFString
        )
        CFHTTPMessageSetHeaderFieldValue(
            httpResponse,
            "Buffer-Height" as CFString,
            "\(height)" as CFString
        )
        CFHTTPMessageSetHeaderFieldValue(
            httpResponse,
            "Buffer-Orientation" as CFString,
            "\(orientation)" as CFString
        )
        CFHTTPMessageSetBody(httpResponse, messageData as CFData)
        return CFHTTPMessageCopySerializedMessage(httpResponse)?.takeRetainedValue() as Data?
    }

    func jpegData(from buffer: CVPixelBuffer, scale scaleTransform: CGAffineTransform) -> Data? {
        let image = CIImage(cvPixelBuffer: buffer).transformed(by: scaleTransform)
        guard let colorSpace = image.colorSpace else {
            return nil
        }
        let options: [CIImageRepresentationOption: Float] = [
            kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 1.0,
        ]
        return SampleUploader.imageContext.jpegRepresentation(
            of: image,
            colorSpace: colorSpace,
            options: options
        )
    }
}
