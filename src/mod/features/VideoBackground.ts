import { AssemblyHelper } from "../../engine/AssemblyHelper";
import { AndroidFfmpegDecoder } from "../../engine/video/AndroidFfmpegDecoder";
import type { IVideoDecoder } from "../../engine/video/IVideoDecoder";
import { UEObject } from "../../engine/wrappers/Object";
import { Material, Texture, Texture2D, TextureFormat, TextureWrapMode } from "../../engine/wrappers/Texture";
import { Logger } from "../../utils/Logger";
import { Config } from "../data/Config";
import { Platform } from "../../utils/Platform";
import { type ResolvedVideoBackground, VideoBackgroundData } from "../data/VideoBackgroundData";
import { VideoBackgroundLibraryRoute } from "../ui/routes/VideoBackgroundLibraryRoute";
import { VideoBackgroundDetails } from "./VideoBackgroundDetails";

const BLACK_PIXELS_BUF = (() => {
    const buf = Memory.alloc(16);
    for (let i = 0; i < 4; i++) {
        buf.add(i * 4).writeU32(0xff000000);
    }
    return buf;
})();

interface SavedBackgroundData {
    object: Il2Cpp.Object;
    aspectRatio: number;
    fit: Il2Cpp.ValueType;
    color: Il2Cpp.String;
    colorRef: Il2Cpp.GCHandle | null;
    scaleX: number;
    scaleY: number;
}

interface ModeRuntimeReaderFns {
    fnTime: NativeFunction<number, [NativePointer, NativePointer]>;
    fnPaused: NativeFunction<number, [NativePointer, NativePointer]>;
    fnPlaying: NativeFunction<number, [NativePointer, NativePointer]>;
    tMethod: NativePointer;
    pMethod: NativePointer;
    plMethod: NativePointer;
}

interface ActiveVideoSession {
    runtime: Il2Cpp.Object;
    backgroundSystem: Il2Cpp.Object;
    contextSystemKey: string | null;
    decoder: IVideoDecoder;
    resolved: ResolvedVideoBackground;
    levelSpeed: number;
    videoTexture: Texture2D | null;
    videoTextureRef: Il2Cpp.GCHandle | null;
    blackTexture: Texture2D | null;
    blackTextureRef: Il2Cpp.GCHandle | null;
    material: Material | null;
    originalTexture: Texture | null;
    originalTextureRef: Il2Cpp.GCHandle | null;
    savedBgData: SavedBackgroundData | null;
    runtimeBgSlotPtrs: NativePointer[] | null;
    theaterQuad: Float32Array | null;
    quadComputeFailed: boolean;
    boundState: "none" | "black" | "video";
    videoRevealed: boolean;
    positivePlaybackFrames: number;
    decoderAtWarmStart: boolean;
    readTime: () => number;
    readIsPaused: () => boolean;
    readIsPlaying: () => boolean;
    mode: "play" | "watch";
}

function createPlatformDecoder(): IVideoDecoder | null {
    if (Platform.isPlatformAndroid()) {
        return new AndroidFfmpegDecoder();
    }
    return null;
}

/**
 * Replaces static gameplay background image with a time-synchronized video
 * in both Level Play and Level Watch modes.
 */
export class VideoBackground {
    private static readonly tag = "VideoBackground";

    private static _sessions = new Map<string, ActiveVideoSession>();
    private static _bgSystemSessions = new Map<string, ActiveVideoSession>();
    private static _ctxSystemSessions = new Map<string, ActiveVideoSession>();
    private static _modeReaderFns: Partial<Record<"play" | "watch", ModeRuntimeReaderFns>> = {};
    private static _screenClass: Il2Cpp.Class | null = null;
    private static _backgroundFitClass: Il2Cpp.Class | null = null;
    private static _initialized = false;

    static init(): void {
        if (this._initialized) return;
        this._initialized = true;

        VideoBackgroundData.load();
        VideoBackgroundDetails.init();
        VideoBackgroundLibraryRoute.init();

        if (!Platform.isPlatformAndroid()) {
            Logger.info(`[${this.tag}::init] Video decoding backend not enabled on this platform`);
            return;
        }

        try {
            this.hookLevelPlay();
            this.hookLevelWatch();
            Logger.info(`[${this.tag}::init] Initialized (Play & Watch hooks active)`);
        } catch (error) {
            Logger.error(`[${this.tag}::init] Failed to hook gameplay runtimes: ${error}`);
        }
    }

    private static hookLevelPlay(): void {
        const PlayRuntime = AssemblyHelper.AssemblyCSharp.class("Sonolus.Runtimes.Level.Play.LevelPlayRuntime");
        const PlayContextSystem = AssemblyHelper.AssemblyCSharp.class("Sonolus.Runtimes.Level.Play.Systems.ContextSystem");

        // Start(Action<int, GameplayResult> onExit, Action preStart) -> async UniTask; runs BEFORE Prepare()!
        const startOuter = PlayRuntime.method<Il2Cpp.Object>("Start", 2);
        Interceptor.attach(startOuter.virtualAddress, {
            onEnter(args) {
                VideoBackground.tryBeginSession(new Il2Cpp.Object(args[0]), "play");
            }
        });

        // Start(float startTime) -> called AFTER Prepare() at play start & on Restart!
        const startTimeMethod = PlayRuntime.method<void>("Start", 1);
        Interceptor.attach(startTimeMethod.virtualAddress, {
            onEnter(args) {
                const runtime = new Il2Cpp.Object(args[0]);
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = runtime;
                VideoBackground.attachTextureAfterPrepare(runtime);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeStartOrSeek(runtime, false);
            }
        });

        // Pause() -> returns bool (false in non-pausable modes such as Multiplayer)
        const pauseMethod = PlayRuntime.method<boolean>("Pause", 0);
        Interceptor.attach(pauseMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave(retval) {
                if ((retval.toInt32() & 0xff) === 0) return;
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimePaused(runtime, true);
            }
        });

        // Resume(float resumeTime)
        const resumeMethod = PlayRuntime.method<void>("Resume", 1);
        Interceptor.attach(resumeMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeResumed(runtime);
            }
        });

        // Skip(float toTime)
        const skipMethod = PlayRuntime.method<void>("Skip", 1);
        Interceptor.attach(skipMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeStartOrSeek(runtime, true);
            }
        });

        // Replay() (snapshot replay in practice mode)
        const replayMethod = PlayRuntime.method<void>("Replay", 0);
        Interceptor.attach(replayMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeStartOrSeek(runtime, true);
            }
        });

        // Stop() & Dispose()
        for (const name of ["Stop", "Dispose"]) {
            const m = PlayRuntime.method<void>(name, 0);
            Interceptor.attach(m.virtualAddress, {
                onEnter(args) {
                    VideoBackground.endSession(new Il2Cpp.Object(args[0]));
                }
            });
        }

        // Per-frame tick on Unity main thread via concrete Play.Systems.ContextSystem.Update()
        const ctxUpdate = PlayContextSystem.method<void>("Update", 0);
        Interceptor.attach(ctxUpdate.virtualAddress, {
            onEnter(args) {
                if (VideoBackground._ctxSystemSessions.size === 0) return;
                const session = VideoBackground._ctxSystemSessions.get(args[0].toString());
                if (session) VideoBackground.onSessionFrameUpdate(session);
            }
        });

        // Lock RuntimeBackground quad right before Play.Systems.BackgroundSystem reads it
        const PlayBgSystem = AssemblyHelper.AssemblyCSharp.class("Sonolus.Runtimes.Level.Play.Systems.BackgroundSystem");
        const playGetBg = PlayBgSystem.method<Il2Cpp.ValueType>("get_Background", 0);
        Interceptor.attach(playGetBg.virtualAddress, {
            onEnter(args) {
                if (VideoBackground._bgSystemSessions.size === 0) return;
                const session = VideoBackground._bgSystemSessions.get(args[0].toString());
                if (session) VideoBackground.writeQuadBufferInPlace(session);
            }
        });
    }

    private static hookLevelWatch(): void {
        const WatchRuntime = AssemblyHelper.AssemblyCSharp.class("Sonolus.Runtimes.Level.Watch.LevelWatchRuntime");
        const WatchBgSystem = AssemblyHelper.AssemblyCSharp.class("Sonolus.Runtimes.Level.Watch.Systems.BackgroundSystem");
        const watchGetBg = WatchBgSystem.method<Il2Cpp.ValueType>("get_Background", 0);
        Interceptor.attach(watchGetBg.virtualAddress, {
            onEnter(args) {
                if (VideoBackground._bgSystemSessions.size === 0) return;
                const session = VideoBackground._bgSystemSessions.get(args[0].toString());
                if (session) VideoBackground.writeQuadBufferInPlace(session);
            }
        });

        const startOuter = WatchRuntime.method<void>("Start", 1).overload("System.Action");
        Interceptor.attach(startOuter.virtualAddress, {
            onEnter(args) {
                const runtime = new Il2Cpp.Object(args[0]);
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = runtime;
                VideoBackground.tryBeginSession(runtime, "watch");
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.attachTextureAfterPrepare(runtime);
            }
        });

        const startTimeMethod = WatchRuntime.method<void>("Start", 1).overload("System.Single");
        Interceptor.attach(startTimeMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeStartOrSeek(runtime, false);
            }
        });

        const pauseMethod = WatchRuntime.method<boolean>("Pause", 0);
        Interceptor.attach(pauseMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave(retval) {
                if ((retval.toInt32() & 0xff) === 0) return;
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimePaused(runtime, true);
            }
        });

        const resumeMethod = WatchRuntime.method<void>("Resume", 1);
        Interceptor.attach(resumeMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeResumed(runtime);
            }
        });

        const skipMethod = WatchRuntime.method<void>("Skip", 1);
        Interceptor.attach(skipMethod.virtualAddress, {
            onEnter(args) {
                (this as unknown as { runtime: Il2Cpp.Object }).runtime = new Il2Cpp.Object(args[0]);
            },
            onLeave() {
                const runtime = (this as unknown as { runtime?: Il2Cpp.Object }).runtime;
                if (runtime) VideoBackground.onRuntimeStartOrSeek(runtime, true);
            }
        });

        const updateMethod = WatchRuntime.method<void>("Update", 0);
        Interceptor.attach(updateMethod.virtualAddress, {
            onEnter(args) {
                if (VideoBackground._sessions.size === 0) return;
                const session = VideoBackground._sessions.get(args[0].toString());
                if (session) VideoBackground.onSessionFrameUpdate(session);
            }
        });

        for (const name of ["Stop", "Dispose"]) {
            const m = WatchRuntime.method<void>(name, 0);
            Interceptor.attach(m.virtualAddress, {
                onEnter(args) {
                    VideoBackground.endSession(new Il2Cpp.Object(args[0]));
                }
            });
        }
    }

    private static getLevelName(runtime: Il2Cpp.Object, mode: "play" | "watch"): string | null {
        try {
            const levelItem = mode === "play" ? runtime.method<Il2Cpp.Object>("get_LevelItem", 0).invoke() : runtime.field<Il2Cpp.Object>("_levelItem").value;
            if (levelItem.isNull()) return null;
            return levelItem.method<Il2Cpp.String>("get_Name", 0).invoke().content;
        } catch {
            return null;
        }
    }

    private static getPlaylistName(runtime: Il2Cpp.Object, mode: "play" | "watch"): string | null {
        if (mode !== "play") return null;
        try {
            const playlistItem = runtime.field<Il2Cpp.Object>("_playlistItem").value;
            if (playlistItem.isNull()) return null;
            return playlistItem.method<Il2Cpp.String>("get_Name", 0).invoke().content;
        } catch {
            return null;
        }
    }

    private static getBackgroundName(bgSystem: Il2Cpp.Object): string | null {
        try {
            const bgItem = bgSystem.field<Il2Cpp.Object>("_backgroundItem").value;
            if (bgItem.isNull()) return null;
            return bgItem.method<Il2Cpp.String>("get_Name", 0).invoke().content;
        } catch {
            return null;
        }
    }

    private static getLevelSpeed(runtime: Il2Cpp.Object): number {
        try {
            const audioSystem = runtime.method<Il2Cpp.Object>("get_AudioSystem", 0).invoke();
            if (!audioSystem.isNull()) {
                const speed = audioSystem.field<number>("_levelSpeed").value;
                if (Number.isFinite(speed) && speed > 0) {
                    return Math.min(10, Math.max(0.1, speed));
                }
            }
        } catch {
            // Fallback to 1.0x if AudioSystem or _levelSpeed is unavailable
        }
        return 1.0;
    }

    private static computeEffectiveTime(session: ActiveVideoSession, runtimeTime: number): number {
        return runtimeTime * session.levelSpeed + session.resolved.offset;
    }

    private static restoreAndReleaseBgData(savedBgData: SavedBackgroundData | null): void {
        if (!savedBgData) return;
        try {
            if (!savedBgData.object.isNull()) {
                const { object, aspectRatio, fit, color, scaleX, scaleY } = savedBgData;
                object.method<void>("set_AspectRatio", 1).invoke(aspectRatio);
                object.method<void>("set_Fit", 1).invoke(fit);
                object.method<void>("set_Color", 1).invoke(color);
                object.method<void>("set_ScaleX", 1).invoke(scaleX);
                object.method<void>("set_ScaleY", 1).invoke(scaleY);
            }
        } catch {
            // Ignore if BackgroundData was disposed
        } finally {
            if (savedBgData.colorRef) {
                try {
                    savedBgData.colorRef.free();
                } catch {
                    // ignore
                }
                savedBgData.colorRef = null;
            }
        }
    }

    private static tryBeginSession(runtime: Il2Cpp.Object, mode: "play" | "watch"): void {
        let decoder: IVideoDecoder | null = null;
        let savedBgData: SavedBackgroundData | null = null;
        let sessionRegistered = false;

        try {
            const key = runtime.handle.toString();
            if (this._sessions.has(key)) {
                this.endSession(runtime);
            }

            // Global switch in the SonolusReverse settings: off = keep the normal static background
            if (!Config.videoBackground) return;

            const bgSystem = runtime.method<Il2Cpp.Object>("get_BackgroundSystem", 0).invoke();
            if (bgSystem.isNull()) return;

            const levelName = this.getLevelName(runtime, mode);
            const playlistName = this.getPlaylistName(runtime, mode);
            const bgName = this.getBackgroundName(bgSystem);
            Logger.debug(`[${this.tag}] Enter ${mode} (level="${levelName ?? "-"}", playlist="${playlistName ?? "-"}", bg="${bgName ?? "-"}")`);

            const resolved = VideoBackgroundData.resolveForGameplay(levelName, playlistName, bgName);
            if (!resolved) return;

            decoder = createPlatformDecoder();
            if (!decoder) return;

            const levelSpeed = this.getLevelSpeed(runtime);
            const warmStartSec = Math.max(0, resolved.offset);
            const opened = decoder.open(resolved.path, {
                maxHeight: VideoBackgroundData.DEFAULT_MAX_HEIGHT,
                initialTime: warmStartSec,
                playbackSpeed: levelSpeed
            });
            if (!opened) {
                decoder = null;
                Logger.warn(`[${this.tag}] Could not open video "${resolved.path}", keeping static background`);
                return;
            }

            // Override BackgroundData BEFORE BackgroundSystem.Prepare() builds the mesh
            if (decoder.sourceWidth > 0 && decoder.sourceHeight > 0) {
                try {
                    const bgData = bgSystem.field<Il2Cpp.Object>("_backgroundData").value;
                    if (!bgData.isNull()) {
                        const rawColor = bgData.method<Il2Cpp.String>("get_Color", 0).invoke();
                        savedBgData = {
                            object: bgData,
                            aspectRatio: bgData.method<number>("get_AspectRatio", 0).invoke(),
                            fit: bgData.method<Il2Cpp.ValueType>("get_Fit", 0).invoke(),
                            color: rawColor,
                            colorRef: !rawColor.isNull() ? rawColor.object.ref(false) : null,
                            scaleX: bgData.method<number>("get_ScaleX", 0).invoke(),
                            scaleY: bgData.method<number>("get_ScaleY", 0).invoke()
                        };

                        const videoAspect = decoder.sourceWidth / decoder.sourceHeight;
                        const BackgroundFit = (this._backgroundFitClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Core.Background.BackgroundFit"));
                        const targetFitName = resolved.fit === "cover" ? "Cover" : "Contain";
                        const targetFit = BackgroundFit.field<Il2Cpp.ValueType>(targetFitName).value;

                        bgData.method<void>("set_AspectRatio", 1).invoke(videoAspect);
                        bgData.method<void>("set_Fit", 1).invoke(targetFit);
                        bgData.method<void>("set_Color", 1).invoke(Il2Cpp.string("#000"));
                        bgData.method<void>("set_ScaleX", 1).invoke(1);
                        bgData.method<void>("set_ScaleY", 1).invoke(1);
                    }
                } catch (error) {
                    this.restoreAndReleaseBgData(savedBgData);
                    savedBgData = null;
                    Logger.debug(`[${this.tag}] Could not override BackgroundData: ${error}`);
                }
            }

            let contextSystemKey: string | null = null;
            if (mode === "play") {
                try {
                    const ctxSys = runtime.method<Il2Cpp.Object>("get_ContextSystem", 0).invoke();
                    if (!ctxSys.isNull()) {
                        contextSystemKey = ctxSys.handle.toString();
                    }
                } catch {
                    // ignore
                }
            }

            const readers = this.createRuntimeReaders(runtime, mode);

            const session: ActiveVideoSession = {
                runtime,
                backgroundSystem: bgSystem,
                contextSystemKey,
                decoder,
                resolved,
                levelSpeed,
                videoTexture: null,
                videoTextureRef: null,
                blackTexture: null,
                blackTextureRef: null,
                material: null,
                originalTexture: null,
                originalTextureRef: null,
                savedBgData,
                runtimeBgSlotPtrs: null,
                theaterQuad: null,
                quadComputeFailed: false,
                boundState: "none",
                videoRevealed: false,
                positivePlaybackFrames: 0,
                decoderAtWarmStart: true,
                readTime: readers.readTime,
                readIsPaused: readers.readIsPaused,
                readIsPlaying: readers.readIsPlaying,
                mode
            };

            this._sessions.set(key, session);
            this._bgSystemSessions.set(bgSystem.handle.toString(), session);
            if (contextSystemKey) {
                this._ctxSystemSessions.set(contextSystemKey, session);
            }
            sessionRegistered = true;
            Logger.info(
                `[${this.tag}] Active video (${resolved.matchedBy}="${resolved.key}", fit=${resolved.fit}, offset=${resolved.offset}s, speed=${levelSpeed}x): ${resolved.path}`
            );
        } catch (error) {
            if (!sessionRegistered) {
                this.restoreAndReleaseBgData(savedBgData);
                if (decoder) {
                    try {
                        decoder.close();
                    } catch {
                        // ignore close error during failed session init
                    }
                }
            }
            Logger.error(`[${this.tag}::tryBeginSession] Error: ${error}`);
        }
    }

    private static createRuntimeReaders(
        runtime: Il2Cpp.Object,
        mode: "play" | "watch"
    ): {
        readTime: () => number;
        readIsPaused: () => boolean;
        readIsPlaying: () => boolean;
    } {
        let cached = this._modeReaderFns[mode];
        if (!cached) {
            const mTime = runtime.method<number>("get_Time", 0);
            const mPaused = runtime.method<boolean>("get_IsPaused", 0);
            const mPlaying = runtime.method<boolean>("get_IsPlaying", 0);

            cached = {
                fnTime: new NativeFunction(mTime.virtualAddress, "float", ["pointer", "pointer"]),
                fnPaused: new NativeFunction(mPaused.virtualAddress, "uint8", ["pointer", "pointer"]),
                fnPlaying: new NativeFunction(mPlaying.virtualAddress, "uint8", ["pointer", "pointer"]),
                tMethod: mTime.handle,
                pMethod: mPaused.handle,
                plMethod: mPlaying.handle
            };
            this._modeReaderFns[mode] = cached;
        }

        const fns = cached;
        const rHandle = runtime.handle;

        return {
            readTime: () => fns.fnTime(rHandle, fns.tMethod),
            readIsPaused: () => fns.fnPaused(rHandle, fns.pMethod) !== 0,
            readIsPlaying: () => fns.fnPlaying(rHandle, fns.plMethod) !== 0
        };
    }

    private static attachTextureAfterPrepare(runtime: Il2Cpp.Object): void {
        const session = this._sessions.get(runtime.handle.toString());
        if (!session) return;

        try {
            const latestSpeed = this.getLevelSpeed(runtime);
            if (Math.abs(latestSpeed - session.levelSpeed) > 0.001) {
                session.levelSpeed = latestSpeed;
                session.decoder.setPlaybackSpeed(latestSpeed);
                Logger.debug(`[${this.tag}] Updated levelSpeed to ${latestSpeed}x`);
            }
            if (this.ensureUnityResources(session)) {
                this.computeAndApplyQuad(session);
                this.bindBlackBackdrop(session);
            }
        } catch (error) {
            Logger.error(`[${this.tag}::attachTextureAfterPrepare] Error: ${error}`);
            this.endSession(runtime);
        }
    }

    private static createBlackTexture(): Texture2D {
        const tex = Texture2D.create(2, 2, TextureFormat.RGBA32, false);
        Texture.setWrapMode(tex, TextureWrapMode.Clamp);
        Texture2D.loadRawTextureData(tex, BLACK_PIXELS_BUF, 16);
        Texture2D.applyChanges(tex, false, false);
        return tex;
    }

    private static bindBlackBackdrop(session: ActiveVideoSession): void {
        if (!session.material || !session.blackTexture || session.boundState === "black") return;
        Material.setMainTexture(session.material, session.blackTexture);
        session.boundState = "black";
    }

    private static ensureUnityResources(session: ActiveVideoSession): boolean {
        if (session.material && session.videoTexture && session.blackTexture) return true;

        const allocatedMat = session.backgroundSystem.field<Il2Cpp.Object>("_imageMaterial").value;
        if (allocatedMat.isNull()) return false;

        const rawMat = allocatedMat.method<Il2Cpp.Object>("get_Value", 0).invoke();
        if (rawMat.isNull()) return false;

        const material = rawMat as Material;
        session.material = material;

        const origTex = Material.getMainTexture(material);
        session.originalTexture = origTex;
        session.originalTextureRef = !origTex.isNull() ? origTex.ref(false) : null;

        const videoTex = Texture2D.create(session.decoder.width, session.decoder.height, TextureFormat.RGBA32, false);
        session.videoTexture = videoTex;
        session.videoTextureRef = videoTex.ref(false);
        Texture.setWrapMode(videoTex, TextureWrapMode.Clamp);

        const blackTex = this.createBlackTexture();
        session.blackTexture = blackTex;
        session.blackTextureRef = blackTex.ref(false);
        return true;
    }

    /**
     * Computes the 8-float RuntimeBackground quad aligned to the full physical screen
     * (matching CameraSystem.Focus & BackgroundSystem._maskMesh) and applies it directly.
     */
    private static computeAndApplyQuad(session: ActiveVideoSession): void {
        if (session.quadComputeFailed || !session.videoTexture || session.decoder.sourceWidth <= 0 || session.decoder.sourceHeight <= 0) return;

        try {
            const SonolusScreen = (this._screenClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Screen"));
            const screenW = SonolusScreen.method<number>("get_Width", 0).invoke();
            const screenH = SonolusScreen.method<number>("get_Height", 0).invoke();

            const playArea = session.backgroundSystem.method<Il2Cpp.ValueType>("get_PlayArea", 0).invoke();
            const paX = playArea.field<number>("m_XMin").value;
            const paY = playArea.field<number>("m_YMin").value;
            const paW = playArea.field<number>("m_Width").value;
            const paH = playArea.field<number>("m_Height").value;

            if (screenW <= 0 || screenH <= 0 || paH <= 0) {
                session.quadComputeFailed = true;
                return;
            }

            const camX = (screenW - 2 * (paX + 0.5 * paW)) / paH;
            const camY = (screenH - 2 * (paY + 0.5 * paH)) / paH;
            const screenHalfW = screenW / paH;
            const screenHalfH = screenH / paH;
            const screenAspect = screenW / screenH;
            const videoAspect = session.decoder.sourceWidth / session.decoder.sourceHeight;
            const fitMode = session.resolved.fit;

            let halfW: number;
            let halfH: number;
            if (fitMode === "cover") {
                if (videoAspect <= screenAspect) {
                    halfW = screenHalfW;
                    halfH = halfW / videoAspect;
                } else {
                    halfH = screenHalfH;
                    halfW = halfH * videoAspect;
                }
            } else {
                if (videoAspect <= screenAspect) {
                    halfH = screenHalfH;
                    halfW = halfH * videoAspect;
                } else {
                    halfW = screenHalfW;
                    halfH = halfW / videoAspect;
                }
            }

            const left = camX - halfW;
            const right = camX + halfW;
            const bottom = camY - halfH;
            const top = camY + halfH;
            const quad = new Float32Array([left, bottom, left, top, right, top, right, bottom]);

            const liveNativeArray = session.backgroundSystem.method<Il2Cpp.ValueType>("get_Background", 0).invoke();
            const liveBuf = liveNativeArray.field<Il2Cpp.Pointer>("m_Buffer").value.handle;
            const liveLen = liveNativeArray.field<number>("m_Length").value;
            if (liveBuf.isNull() || liveLen < 8) {
                session.quadComputeFailed = true;
                return;
            }

            const slotPtrs: NativePointer[] = new Array<NativePointer>(8);
            for (let i = 0; i < 8; i++) {
                const slotPtr = liveBuf.add(i * 4);
                slotPtrs[i] = slotPtr;
                slotPtr.writeFloat(quad[i]);
            }

            session.runtimeBgSlotPtrs = slotPtrs;
            session.theaterQuad = quad;
            session.backgroundSystem.method<void>("Run", 0).invoke();

            Logger.debug(
                `[${this.tag}] Applied ${fitMode} quad (screen=${screenW}x${screenH}, video=${session.decoder.sourceWidth}x${session.decoder.sourceHeight})`
            );
        } catch (error) {
            session.quadComputeFailed = true;
            Logger.warn(`[${this.tag}::computeAndApplyQuad] Failed to update RuntimeBackground quad: ${error}`);
        }
    }

    /** Pure native-memory overwrite inside get_Background() hook (no IL2CPP calls, zero recursion, zero pointer allocations) */
    private static writeQuadBufferInPlace(session: ActiveVideoSession): boolean {
        const ptrs = session.runtimeBgSlotPtrs;
        const quad = session.theaterQuad;
        if (!ptrs || !quad) return false;

        let changed = false;
        for (let i = 0; i < 8; i++) {
            if (Math.abs(ptrs[i].readFloat() - quad[i]) > 1e-4) {
                changed = true;
                break;
            }
        }
        if (!changed) return false;

        for (let i = 0; i < 8; i++) {
            ptrs[i].writeFloat(quad[i]);
        }
        return true;
    }

    private static enforceQuadIfChanged(session: ActiveVideoSession): void {
        if (this.writeQuadBufferInPlace(session)) {
            session.backgroundSystem.method<void>("Run", 0).invoke();
        }
    }

    private static holdWarmStartInDark(session: ActiveVideoSession): void {
        session.videoRevealed = false;
        session.positivePlaybackFrames = 0;
        this.bindBlackBackdrop(session);
        session.decoder.setPaused(true);

        if (!session.decoderAtWarmStart) {
            const warmStartSec = Math.max(0, session.resolved.offset);
            session.decoder.seek(warmStartSec);
            session.decoderAtWarmStart = true;
            Logger.debug(`[${this.tag}] Pre-start hold (warm=${warmStartSec.toFixed(2)}s)`);
        }
    }

    private static onRuntimeStartOrSeek(runtime: Il2Cpp.Object, preservePause: boolean): void {
        const session = this._sessions.get(runtime.handle.toString());
        if (!session) return;

        try {
            this.enforceQuadIfChanged(session);
            const currentTime = session.readTime();
            const effectiveTime = this.computeEffectiveTime(session, currentTime);

            if (currentTime < 0 || effectiveTime < 0 || (!session.videoRevealed && currentTime < 0.05)) {
                this.holdWarmStartInDark(session);
                return;
            }

            session.decoderAtWarmStart = false;
            session.videoRevealed = true;
            session.positivePlaybackFrames = 2;
            session.decoder.seek(effectiveTime);
            if (!preservePause) {
                session.decoder.setPaused(false);
            }
            Logger.debug(`[${this.tag}] Seek to ${effectiveTime.toFixed(2)}s (runtime=${currentTime.toFixed(2)}s)`);
        } catch (error) {
            Logger.debug(`[${this.tag}::onRuntimeStartOrSeek] Error: ${error}`);
        }
    }

    private static onRuntimePaused(runtime: Il2Cpp.Object, paused: boolean): void {
        const session = this._sessions.get(runtime.handle.toString());
        if (!session) return;
        session.decoder.setPaused(paused);
    }

    private static onRuntimeResumed(runtime: Il2Cpp.Object): void {
        const session = this._sessions.get(runtime.handle.toString());
        if (!session) return;
        const currentTime = session.readTime();
        const effectiveTime = this.computeEffectiveTime(session, currentTime);
        if (currentTime < 0 || effectiveTime < 0) {
            this.holdWarmStartInDark(session);
            return;
        }
        session.decoder.setTargetTime(effectiveTime);
        if (!session.readIsPaused() && session.readIsPlaying()) {
            session.decoder.setPaused(false);
        }
    }

    private static onSessionFrameUpdate(session: ActiveVideoSession): void {
        try {
            if (!this.ensureUnityResources(session)) return;
            if (!session.theaterQuad) {
                this.computeAndApplyQuad(session);
            } else {
                this.enforceQuadIfChanged(session);
            }

            const time = session.readTime();
            const effectiveTime = this.computeEffectiveTime(session, time);

            if (time < 0 || effectiveTime < 0) {
                this.holdWarmStartInDark(session);
                return;
            }

            const isPaused = session.readIsPaused();
            const isPlaying = session.readIsPlaying();

            if (!session.videoRevealed) {
                if (isPlaying && !isPaused) {
                    session.positivePlaybackFrames++;
                }
                if (session.positivePlaybackFrames < 2) {
                    this.bindBlackBackdrop(session);
                    session.decoder.setPaused(true);
                    return;
                }
                session.videoRevealed = true;
                session.decoderAtWarmStart = false;
                Logger.debug(`[${this.tag}] Video revealed at ${effectiveTime.toFixed(2)}s`);
            }

            const frame = session.decoder.pollFrame(effectiveTime, isPaused || !isPlaying);
            if (!frame) return;

            try {
                Texture2D.loadRawTextureData(session.videoTexture!, frame.data, frame.byteLength);
                Texture2D.applyChanges(session.videoTexture!, false, false);

                if (session.boundState !== "video") {
                    Material.setMainTexture(session.material!, session.videoTexture!);
                    session.boundState = "video";
                }
            } finally {
                session.decoder.releaseFrame(frame.slot);
            }
        } catch (error) {
            Logger.error(`[${this.tag}::onSessionFrameUpdate] Disabling video for this session due to error: ${error}`);
            this.endSession(session.runtime);
        }
    }

    private static endSession(runtime: Il2Cpp.Object): void {
        const key = runtime.handle.toString();
        const session = this._sessions.get(key);
        if (!session) return;
        this._sessions.delete(key);
        this._bgSystemSessions.delete(session.backgroundSystem.handle.toString());
        if (session.contextSystemKey) {
            this._ctxSystemSessions.delete(session.contextSystemKey);
        }

        try {
            session.decoder.close();
        } catch {
            // ignore close error during teardown
        }

        try {
            if (
                session.boundState !== "none" &&
                session.material &&
                !session.material.isNull() &&
                session.originalTexture &&
                !session.originalTexture.isNull()
            ) {
                Material.setMainTexture(session.material, session.originalTexture);
            }
        } catch {
            // Material may already be disposed by Sonolus during teardown
        } finally {
            if (session.originalTextureRef) {
                try {
                    session.originalTextureRef.free();
                } catch {
                    // ignore
                }
                session.originalTextureRef = null;
            }
        }

        this.restoreAndReleaseBgData(session.savedBgData);
        session.savedBgData = null;

        try {
            if (session.videoTexture && !session.videoTexture.isNull()) {
                UEObject.destroy(session.videoTexture);
            }
        } catch {
            // Ignore if already destroyed
        } finally {
            if (session.videoTextureRef) {
                try {
                    session.videoTextureRef.free();
                } catch {
                    // ignore
                }
                session.videoTextureRef = null;
            }
        }

        try {
            if (session.blackTexture && !session.blackTexture.isNull()) {
                UEObject.destroy(session.blackTexture);
            }
        } catch {
            // Ignore if already destroyed
        } finally {
            if (session.blackTextureRef) {
                try {
                    session.blackTextureRef.free();
                } catch {
                    // ignore
                }
                session.blackTextureRef = null;
            }
        }

        Logger.debug(`[${this.tag}] Session ended (${session.mode}, ${session.resolved.matchedBy}="${session.resolved.key}")`);
    }
}
