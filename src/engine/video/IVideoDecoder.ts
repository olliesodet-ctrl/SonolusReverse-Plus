export interface VideoOpenOptions {
    maxHeight: number;
    initialTime?: number;
    playbackSpeed?: number;
}

export interface VideoFrameHandle {
    data: NativePointer;
    byteLength: number;
    slot: number;
}

/**
 * Platform-agnostic native video decoder interface.
 * - Android: backed by bundled FFmpeg + Frida CModule worker thread (`AndroidFfmpegDecoder`).
 * - iOS (future): can be backed by AVFoundation / AVAssetReader without changing gameplay or UI code.
 */
export interface IVideoDecoder {
    readonly width: number;
    readonly height: number;
    readonly sourceWidth: number;
    readonly sourceHeight: number;

    open(filePath: string, options: VideoOpenOptions): boolean;
    setPlaybackSpeed(speed: number): void;
    setPaused(paused: boolean): void;
    setTargetTime(timeSec: number): void;
    seek(timeSec: number): void;
    pollFrame(targetTimeSec: number, paused: boolean): VideoFrameHandle | null;
    releaseFrame(slot: number): void;
    close(): void;
}
