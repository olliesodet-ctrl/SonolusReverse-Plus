import { AssemblyHelper } from "../../engine/AssemblyHelper";
import { Path } from "../../engine/native/Path";
import { Logger } from "../../utils/Logger";

export const SUPPORTED_VIDEO_EXTENSIONS = [".mp4", ".webm", ".mkv", ".mov", ".m4v", ".avi"] as const;

export type VideoBgFitMode = "contain" | "cover";
export type VideoBgItemKind = "level" | "playlist" | "background";
export type VideoStoreChangeKind = "inventory" | "params";
export type VideoStoreListener = (change: VideoStoreChangeKind) => void;

export interface VideoItemMetadata {
    title?: string;
    subtitle?: string;
    server?: string;
    thumbnailHash?: string;
    thumbnailUrl?: string;
    levels?: string[];
}

export interface VideoMappingEntry {
    file: string;
    offset: number;
    fit: VideoBgFitMode;
    title?: string;
    subtitle?: string;
    server?: string;
    thumbnail?: string;
    thumbnailHash?: string;
    thumbnailUrl?: string;
    levels?: string[];
}

export interface VideoMappingData {
    version: number;
    levels: Record<string, VideoMappingEntry>;
    playlists: Record<string, VideoMappingEntry>;
    backgrounds: Record<string, VideoMappingEntry>;
}

export interface ResolvedVideoBackground {
    path: string;
    offset: number;
    fit: VideoBgFitMode;
    matchedBy: VideoBgItemKind;
    key: string;
}

export interface EffectiveVideoControlState {
    path: string | null;
    fit: VideoBgFitMode;
    offset: number;
    source: "none" | "direct" | "playlist";
    ownerKind: VideoBgItemKind;
    ownerKey: string;
}

export interface VideoLibraryItem {
    kind: "playlist" | "level";
    key: string;
    title: string;
    subtitle: string;
    server: string;
    filePath: string;
    fileName: string;
    offset: number;
    fit: VideoBgFitMode;
    thumbnailPath: string | null;
    levelCount: number;
}

const MAPPING_VERSION = 2;

export function formatServerDisplay(server: string): string {
    return server
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
}

let cachedTextValueMethod: Il2Cpp.Method<Il2Cpp.String> | null = null;

/**
 * Resolves Sonolus server localized strings such as `##LOCALIZE:{"ja":"...","en":"..."}` or `#NAME`
 * using Sonolus's own `I18n.TextValue`, with a safe offline JSON fallback.
 */
export function decodeLocalizedText(raw: string): string {
    if (!raw) return "";
    if (!raw.startsWith("#")) return raw;

    try {
        cachedTextValueMethod ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.I18n").method<Il2Cpp.String>("TextValue", 1);
        const resolved = cachedTextValueMethod.invoke(Il2Cpp.string(raw)).content;
        if (resolved && resolved.length > 0 && !resolved.startsWith("##LOCALIZE:")) {
            return resolved;
        }
    } catch {
        // Fallback to manual JSON parsing below
    }

    if (raw.startsWith("##LOCALIZE:")) {
        try {
            const parsed = JSON.parse(raw.slice("##LOCALIZE:".length)) as Record<string, unknown>;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                for (const key of ["en", "ja", "vi", "zhs", "zht", "ko"]) {
                    const val = parsed[key];
                    if (typeof val === "string" && val.trim().length > 0) return val.trim();
                }
                for (const val of Object.values(parsed)) {
                    if (typeof val === "string" && val.trim().length > 0) return val.trim();
                }
            }
        } catch {
            // Keep raw value if malformed
        }
    }

    return raw;
}

export class VideoBackgroundData {
    private static readonly tag = "VideoBackgroundData";
    private static readonly CACHE_TTL_MS = 5000;
    private static readonly CACHE_RETRY_BACKOFF_MS = 1000;
    static readonly DEFAULT_MAX_HEIGHT = 1080;
    static readonly DEFAULT_FIT: VideoBgFitMode = "contain";
    static readonly MIN_OFFSET = -30;
    static readonly MAX_OFFSET = 30;

    private static _mapping: VideoMappingData = { version: MAPPING_VERSION, levels: {}, playlists: {}, backgrounds: {} };
    private static _autoLevelFiles: Map<string, string> = new Map();
    private static _autoPlaylistFiles: Map<string, string> = new Map();
    private static _autoBgFiles: Map<string, string> = new Map();
    private static _autoRootFiles: Map<string, string> = new Map();
    private static _levelToPlaylistKey: Map<string, string> = new Map();
    private static _listeners: Set<VideoStoreListener> = new Set();
    private static _saveTimer: ReturnType<typeof setTimeout> | null = null;
    private static _appDataCacheMap: Map<string, string> | null = null;
    private static _appDataCacheLoadedAt = 0;
    private static _appDataCacheFailedAt = 0;
    private static _pathExistsCache: Map<string, boolean> = new Map();

    static load(): void {
        this.invalidatePathCache();
        this.ensureDirectories();
        this.loadMapping();
        this.scanDirectories();
        this.rebuildPlaylistIndex();
        Logger.info(
            `[${this.tag}::load] Ready (playlists=${this.getCategoryCount("playlist")}, levels=${this.getCategoryCount("level")}, total=${this.totalCount})`
        );
    }

    static refresh(): number {
        this._appDataCacheMap = null;
        this._appDataCacheLoadedAt = 0;
        this._appDataCacheFailedAt = 0;
        this.load();
        this.notifyListeners("inventory");
        return this.totalCount;
    }

    static subscribe(listener: VideoStoreListener): () => void {
        this._listeners.add(listener);
        return () => {
            this._listeners.delete(listener);
        };
    }

    private static notifyListeners(change: VideoStoreChangeKind): void {
        for (const listener of Array.from(this._listeners)) {
            try {
                listener(change);
            } catch (error) {
                Logger.debug(`[${this.tag}::notifyListeners] Listener error: ${error}`);
            }
        }
    }

    private static invalidatePathCache(): void {
        this._pathExistsCache.clear();
    }

    private static pathExistsCached(fullPath: string): boolean {
        const cached = this._pathExistsCache.get(fullPath);
        if (cached !== undefined) return cached;
        const exists = Path.exists(fullPath);
        this._pathExistsCache.set(fullPath, exists);
        return exists;
    }

    private static hasPathTraversal(normalizedPath: string): boolean {
        return normalizedPath.split("/").includes("..");
    }

    static get totalCount(): number {
        const uniquePaths = new Set<string>();
        for (const table of [this._mapping.levels, this._mapping.playlists, this._mapping.backgrounds]) {
            for (const entry of Object.values(table)) {
                const p = this.resolveStoredPath(entry.file);
                if (p) uniquePaths.add(p);
            }
        }
        for (const map of [this._autoLevelFiles, this._autoPlaylistFiles, this._autoBgFiles, this._autoRootFiles]) {
            for (const p of map.values()) {
                if (this.pathExistsCached(p)) uniquePaths.add(p);
            }
        }
        return uniquePaths.size;
    }

    static getCategoryCount(kind: "playlist" | "level"): number {
        const table = this.getTable(kind);
        const dirMap = this.getAutoMap(kind);
        const seenPaths = new Set<string>();
        let count = 0;

        for (const entry of Object.values(table)) {
            const filePath = this.resolveStoredPath(entry.file);
            if (!filePath) continue;
            seenPaths.add(filePath);
            count++;
        }

        for (const filePath of dirMap.values()) {
            if (seenPaths.has(filePath) || !this.pathExistsCached(filePath)) continue;
            seenPaths.add(filePath);
            count++;
        }

        return count;
    }

    private static buildLibraryItemFromEntry(kind: "playlist" | "level", key: string, entry: VideoMappingEntry, filePath: string): VideoLibraryItem {
        const rawTitle = entry.title && entry.title.trim().length > 0 ? decodeLocalizedText(entry.title) : key;
        const rawSubtitle = entry.subtitle && entry.subtitle.trim().length > 0 ? decodeLocalizedText(entry.subtitle) : "";
        return {
            kind,
            key,
            title: rawTitle || key,
            subtitle: rawSubtitle,
            server: entry.server && entry.server.trim().length > 0 ? entry.server : "",
            filePath,
            fileName: Path.getFileNameFromPath(filePath),
            offset: this.clampOffset(entry.offset),
            fit: this.normalizeFit(entry.fit),
            thumbnailPath: this.resolveThumbnailPath(entry),
            levelCount: entry.levels?.length ?? 0
        };
    }

    static getLibraryItem(kind: "playlist" | "level", key: string): VideoLibraryItem | null {
        const entry = this.getTable(kind)[key];
        if (entry) {
            const filePath = this.resolveStoredPath(entry.file);
            if (filePath) {
                return this.buildLibraryItemFromEntry(kind, key, entry, filePath);
            }
        }

        const safeKey = Path.sanitizeFileName(key);
        const dirMap = this.getAutoMap(kind);
        const filePath = dirMap.get(key) ?? dirMap.get(safeKey);
        if (filePath && this.pathExistsCached(filePath)) {
            return {
                kind,
                key,
                title: key,
                subtitle: "",
                server: "",
                filePath,
                fileName: Path.getFileNameFromPath(filePath),
                offset: 0,
                fit: this.DEFAULT_FIT,
                thumbnailPath: null,
                levelCount: 0
            };
        }

        return null;
    }

    static getLibraryItems(kind: "playlist" | "level"): VideoLibraryItem[] {
        const table = this.getTable(kind);
        const dirMap = this.getAutoMap(kind);
        const items: VideoLibraryItem[] = [];
        const seenPaths = new Set<string>();

        for (const [key, entry] of Object.entries(table)) {
            const filePath = this.resolveStoredPath(entry.file);
            if (!filePath) continue;
            seenPaths.add(filePath);
            items.push(this.buildLibraryItemFromEntry(kind, key, entry, filePath));
        }

        // Also include manually dropped video files inside playlists/ or levels/
        for (const [stem, filePath] of dirMap.entries()) {
            if (seenPaths.has(filePath) || !this.pathExistsCached(filePath)) continue;
            seenPaths.add(filePath);
            items.push({
                kind,
                key: stem,
                title: stem,
                subtitle: "",
                server: "",
                filePath,
                fileName: Path.getFileNameFromPath(filePath),
                offset: 0,
                fit: this.DEFAULT_FIT,
                thumbnailPath: null,
                levelCount: 0
            });
        }

        items.sort((a, b) => a.title.localeCompare(b.title));
        return items;
    }

    /**
     * Resolves the effective video background control state for a details page (Level, Playlist, or Background).
     * For Levels without a dedicated video, inherits live video, Display Mode, and Offset from
     * any assigned Playlist containing this Level so UI parameters stay synced 2-way.
     */
    static resolveItemControlState(kind: VideoBgItemKind, key: string): EffectiveVideoControlState {
        const directPath = this.getAssignedVideoPath(kind, key);
        if (directPath) {
            return {
                path: directPath,
                fit: this.getVideoFit(kind, key),
                offset: this.getVideoOffset(kind, key),
                source: "direct",
                ownerKind: kind,
                ownerKey: key
            };
        }

        if (kind === "level") {
            const playlistKey = this._levelToPlaylistKey.get(key);
            if (playlistKey) {
                const playlistPath = this.getAssignedVideoPath("playlist", playlistKey);
                if (playlistPath) {
                    return {
                        path: playlistPath,
                        fit: this.getVideoFit("playlist", playlistKey),
                        offset: this.getVideoOffset("playlist", playlistKey),
                        source: "playlist",
                        ownerKind: "playlist",
                        ownerKey: playlistKey
                    };
                }
            }
        }

        return {
            path: null,
            fit: this.DEFAULT_FIT,
            offset: 0,
            source: "none",
            ownerKind: kind,
            ownerKey: key
        };
    }

    /**
     * Resolves the video background for a gameplay session (Play or Watch).
     * Priority:
     *   1. Level-specific mapping / file
     *   2. Active Playlist mapping / file (via LevelPlayRuntime._playlistItem)
     *   3. Playlist containing this Level (via stored playlist.levels index — covers Watch & single-level open)
     *   4. Background-specific mapping / file
     */
    static resolveForGameplay(levelName: string | null, playlistName: string | null, backgroundName: string | null): ResolvedVideoBackground | null {
        this.flushPendingSave();

        if (levelName) {
            const fromLevel = this.resolveKind("level", levelName);
            if (fromLevel) return fromLevel;
        }

        if (playlistName) {
            const fromPlaylist = this.resolveKind("playlist", playlistName);
            if (fromPlaylist) return fromPlaylist;
        }

        if (levelName) {
            const indexedPlaylistKey = this._levelToPlaylistKey.get(levelName);
            if (indexedPlaylistKey) {
                const fromIndexed = this.resolveKind("playlist", indexedPlaylistKey);
                if (fromIndexed) return fromIndexed;
            }
        }

        if (backgroundName) {
            const fromBg = this.resolveKind("background", backgroundName);
            if (fromBg) return fromBg;
        }

        return null;
    }

    private static resolveKind(kind: VideoBgItemKind, key: string): ResolvedVideoBackground | null {
        const fromMap = this.resolveFromMapping(this.getTable(kind), key, kind);
        if (fromMap) return fromMap;

        const safeKey = Path.sanitizeFileName(key);
        const dirMap = this.getAutoMap(kind);
        const autoPath = dirMap.get(key) ?? dirMap.get(safeKey) ?? this._autoRootFiles.get(key) ?? this._autoRootFiles.get(safeKey);
        if (autoPath && this.pathExistsCached(autoPath)) {
            return {
                path: autoPath,
                offset: 0,
                fit: this.DEFAULT_FIT,
                matchedBy: kind,
                key
            };
        }

        return null;
    }

    static getAssignedVideoPath(kind: VideoBgItemKind, key: string): string | null {
        const table = this.getTable(kind);
        const entry = table[key];
        if (entry) {
            const resolved = this.resolveStoredPath(entry.file);
            if (resolved) return resolved;
        }

        const safeKey = Path.sanitizeFileName(key);
        const dirMap = this.getAutoMap(kind);
        const autoPath = dirMap.get(key) ?? dirMap.get(safeKey) ?? this._autoRootFiles.get(key) ?? this._autoRootFiles.get(safeKey);
        return autoPath && this.pathExistsCached(autoPath) ? autoPath : null;
    }

    static clampOffset(offset: number): number {
        if (!Number.isFinite(offset)) return 0;
        const clamped = Math.min(this.MAX_OFFSET, Math.max(this.MIN_OFFSET, offset));
        const rounded = Math.round(clamped * 10) / 10;
        return Object.is(rounded, -0) ? 0 : rounded;
    }

    static normalizeFit(value: unknown): VideoBgFitMode {
        return value === "cover" ? "cover" : "contain";
    }

    static getVideoFit(kind: VideoBgItemKind, key: string): VideoBgFitMode {
        const entry = this.getTable(kind)[key];
        return entry ? this.normalizeFit(entry.fit) : this.DEFAULT_FIT;
    }

    static setVideoFit(kind: VideoBgItemKind, key: string, fit: VideoBgFitMode): void {
        const normalized = this.normalizeFit(fit);
        const entry = this.ensureMappingEntry(kind, key);
        if (!entry) return;
        if (entry.fit === normalized) return;

        entry.fit = normalized;
        this.saveMapping();
        this.notifyListeners("params");
        Logger.debug(`[${this.tag}::setVideoFit] ${kind} "${key}" -> ${normalized}`);
    }

    static getVideoOffset(kind: VideoBgItemKind, key: string): number {
        const entry = this.getTable(kind)[key];
        return entry ? this.clampOffset(entry.offset) : 0;
    }

    static setVideoOffset(kind: VideoBgItemKind, key: string, offset: number): void {
        const clamped = this.clampOffset(offset);
        const entry = this.ensureMappingEntry(kind, key);
        if (!entry) return;
        if (entry.offset === clamped) return;

        entry.offset = clamped;
        this.scheduleSaveMapping();
        this.notifyListeners("params");
    }

    /** Backfills or refreshes metadata (title, subtitle, server, thumbnail, child levels) when opening an already-assigned details page */
    static syncItemMetadata(kind: VideoBgItemKind, key: string, metadata?: VideoItemMetadata): void {
        if (!metadata) return;
        const entry = this.getTable(kind)[key];
        if (!entry) return;

        let changed = false;

        if (metadata.title && metadata.title !== entry.title) {
            entry.title = metadata.title;
            changed = true;
        }
        if (metadata.subtitle && metadata.subtitle !== entry.subtitle) {
            entry.subtitle = metadata.subtitle;
            changed = true;
        }
        if (metadata.server && metadata.server !== entry.server) {
            entry.server = metadata.server;
            changed = true;
        }
        if (metadata.thumbnailHash && metadata.thumbnailHash !== entry.thumbnailHash) {
            entry.thumbnailHash = metadata.thumbnailHash;
            changed = true;
        }
        if (metadata.thumbnailUrl && metadata.thumbnailUrl !== entry.thumbnailUrl) {
            entry.thumbnailUrl = metadata.thumbnailUrl;
            changed = true;
        }
        const effectiveHash = entry.thumbnailHash ?? (entry.thumbnailUrl ? this.lookupCacheHashByUrl(entry.thumbnailUrl) : null);
        if (effectiveHash && (!entry.thumbnail || !this.resolveThumbnailPath(entry))) {
            if (!entry.thumbnailHash) {
                entry.thumbnailHash = effectiveHash;
                changed = true;
            }
            const cached = this.cacheThumbnail(kind, key, effectiveHash);
            if (cached && cached !== entry.thumbnail) {
                entry.thumbnail = cached;
                changed = true;
            }
        }
        if (kind === "playlist" && metadata.levels && metadata.levels.length > 0) {
            const deduped = Array.from(new Set(metadata.levels.filter(l => l.length > 0)));
            const prev = entry.levels ?? [];
            if (deduped.length !== prev.length || deduped.some((lv, idx) => prev[idx] !== lv)) {
                entry.levels = deduped;
                this.rebuildPlaylistIndex();
                changed = true;
            }
        }

        if (changed) {
            this.saveMapping();
            this.notifyListeners("inventory");
        }
    }

    /** Imports a picked video file into CustomBackgrounds/{levels|playlists|backgrounds}/ and updates mapping.json */
    static setAssignedVideo(
        kind: VideoBgItemKind,
        key: string,
        pickedSourcePath: string,
        metadata?: VideoItemMetadata,
        initialDefaults?: { fit?: VideoBgFitMode; offset?: number }
    ): string | null {
        const ext = Path.getFileExtension(pickedSourcePath);
        if (!this.isSupportedExtension(ext)) {
            Logger.warn(`[${this.tag}::setAssignedVideo] Unsupported video extension: "${ext}"`);
            return null;
        }

        this.ensureDirectories();

        const table = this.getTable(kind);
        const prevEntry = table[key];
        const prevResolved = prevEntry ? this.resolveNormalizedStoredPath(prevEntry.file) : null;
        const prevThumbResolved = prevEntry?.thumbnail ? this.resolveManagedThumbnailPath(prevEntry.thumbnail) : null;

        const relativeFile = this.allocateManagedRelativeFile(kind, key, ext, prevResolved);
        const destPath = Path.customBackgroundsPath + relativeFile;
        const tmpPath = destPath + ".tmp";

        try {
            if (pickedSourcePath !== destPath) {
                Path.copy(pickedSourcePath, tmpPath, true);
                Path.renameAtomic(tmpPath, destPath);
                if (Path.isTempPickerPath(pickedSourcePath)) {
                    try {
                        Path.delete(pickedSourcePath);
                    } catch {
                        // ignore temporary picker cache cleanup failure
                    }
                }
            }
        } catch (error) {
            try {
                if (Path.exists(tmpPath)) Path.delete(tmpPath);
            } catch {
                // ignore partial temporary file cleanup failure
            }
            Logger.error(`[${this.tag}::setAssignedVideo] Failed to import video: ${error}`);
            return null;
        }

        const thumbnailUrl = metadata?.thumbnailUrl ?? prevEntry?.thumbnailUrl;
        const thumbnailHash =
            metadata?.thumbnailHash ?? prevEntry?.thumbnailHash ?? (thumbnailUrl ? (this.lookupCacheHashByUrl(thumbnailUrl) ?? undefined) : undefined);
        let thumbnail = prevEntry?.thumbnail;
        if (thumbnailHash) {
            const cached = this.cacheThumbnail(kind, key, thumbnailHash);
            if (cached) thumbnail = cached;
        }

        const levels =
            kind === "playlist"
                ? metadata?.levels && metadata.levels.length > 0
                    ? Array.from(new Set(metadata.levels.filter(l => l.length > 0)))
                    : prevEntry?.levels
                : undefined;

        table[key] = {
            file: relativeFile,
            offset: prevEntry ? this.clampOffset(prevEntry.offset) : this.clampOffset(initialDefaults?.offset ?? 0),
            fit: prevEntry ? this.normalizeFit(prevEntry.fit) : this.normalizeFit(initialDefaults?.fit ?? this.DEFAULT_FIT),
            title: metadata?.title ?? prevEntry?.title,
            subtitle: metadata?.subtitle ?? prevEntry?.subtitle,
            server: metadata?.server ?? prevEntry?.server,
            thumbnail,
            thumbnailHash,
            thumbnailUrl,
            levels
        };

        const mappingSaved = this.saveMapping();

        // Only delete previous managed video file AFTER atomic import & mapping save succeeded
        if (
            mappingSaved &&
            prevResolved &&
            prevResolved !== destPath &&
            prevResolved.startsWith(Path.customBackgroundsPath) &&
            !this.isVideoFileReferenced(prevResolved, kind, key) &&
            Path.exists(prevResolved)
        ) {
            try {
                Path.delete(prevResolved);
            } catch {
                // ignore cleanup failure
            }
        }

        const newThumbResolved = thumbnail ? this.resolveManagedThumbnailPath(thumbnail) : null;
        if (
            mappingSaved &&
            prevThumbResolved &&
            prevThumbResolved !== newThumbResolved &&
            !this.isThumbnailReferenced(prevThumbResolved, kind, key) &&
            Path.exists(prevThumbResolved)
        ) {
            try {
                Path.delete(prevThumbResolved);
            } catch {
                // ignore thumbnail cleanup failure
            }
        }

        this.invalidatePathCache();
        this.scanDirectories();
        this.rebuildPlaylistIndex();
        this.notifyListeners("inventory");
        Logger.info(`[${this.tag}::setAssignedVideo] Assigned ${kind} "${key}" -> ${relativeFile}`);
        return destPath;
    }

    /** Removes assigned video mapping and deletes managed video + cached thumbnail inside CustomBackgrounds/ */
    static removeAssignedVideo(kind: VideoBgItemKind, key: string): void {
        const table = this.getTable(kind);
        const existing = table[key];
        const existingResolved = existing ? this.resolveNormalizedStoredPath(existing.file) : null;
        const existingThumbPath = existing?.thumbnail ? this.resolveManagedThumbnailPath(existing.thumbnail) : null;

        if (existing) {
            delete table[key];
            this.saveMapping();

            if (
                existingResolved &&
                existingResolved.startsWith(Path.customBackgroundsPath) &&
                !this.isVideoFileReferenced(existingResolved) &&
                Path.exists(existingResolved)
            ) {
                try {
                    Path.delete(existingResolved);
                } catch (error) {
                    Logger.warn(`[${this.tag}::removeAssignedVideo] Failed to delete file: ${error}`);
                }
            }
            if (existingThumbPath && !this.isThumbnailReferenced(existingThumbPath) && Path.exists(existingThumbPath)) {
                try {
                    Path.delete(existingThumbPath);
                } catch {
                    // ignore thumbnail cleanup failure
                }
            }
        }

        // Also delete auto-discovered file in subdir or CustomBackgrounds root if user dropped it manually
        const safeKey = Path.sanitizeFileName(key);
        const dirMap = this.getAutoMap(kind);
        const autoCandidates = new Set<string>();
        for (const candidate of [dirMap.get(key), this._autoRootFiles.get(key)]) {
            if (candidate) autoCandidates.add(candidate);
        }
        if (!existing && safeKey) {
            for (const candidate of [dirMap.get(safeKey), this._autoRootFiles.get(safeKey)]) {
                if (candidate) autoCandidates.add(candidate);
            }
        }
        for (const autoPath of autoCandidates) {
            if (autoPath.startsWith(Path.customBackgroundsPath) && !this.isVideoFileReferenced(autoPath) && Path.exists(autoPath)) {
                try {
                    Path.delete(autoPath);
                } catch (error) {
                    Logger.warn(`[${this.tag}::removeAssignedVideo] Failed to delete auto file: ${error}`);
                }
            }
        }

        this.invalidatePathCache();
        this.scanDirectories();
        this.rebuildPlaylistIndex();
        this.notifyListeners("inventory");
        Logger.info(`[${this.tag}::removeAssignedVideo] Cleared ${kind} "${key}"`);
    }

    private static shortKeyHash(key: string): string {
        let hash = 0x811c9dc5;
        for (let i = 0; i < key.length; i++) {
            hash ^= key.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return (hash >>> 0).toString(16).padStart(8, "0");
    }

    private static resolveNormalizedStoredPath(rawFile: string): string | null {
        const normalized = rawFile.replace(/\\/g, "/").trim();
        if (!normalized || this.hasPathTraversal(normalized)) return null;
        const fullPath = normalized.startsWith("/") ? normalized : Path.customBackgroundsPath + normalized;
        if (!this.isSupportedExtension(Path.getFileExtension(fullPath))) return null;
        return fullPath;
    }

    private static resolveManagedThumbnailPath(rawThumb: string): string | null {
        const normalized = rawThumb.replace(/\\/g, "/").trim();
        if (!normalized || normalized.startsWith("/") || this.hasPathTraversal(normalized)) return null;
        const thumbPath = Path.customBackgroundsPath + normalized;
        return thumbPath.startsWith(Path.customBackgroundThumbnailsPath) ? thumbPath : null;
    }

    private static isVideoFileReferenced(targetPath: string, excludeKind?: VideoBgItemKind, excludeKey?: string): boolean {
        for (const [kKind, table] of [
            ["level", this._mapping.levels],
            ["playlist", this._mapping.playlists],
            ["background", this._mapping.backgrounds]
        ] as const) {
            for (const [kKey, entry] of Object.entries(table)) {
                if (kKind === excludeKind && kKey === excludeKey) continue;
                const resolved = this.resolveNormalizedStoredPath(entry.file);
                if (resolved === targetPath) return true;
            }
        }
        return false;
    }

    private static isThumbnailReferenced(targetPath: string, excludeKind?: VideoBgItemKind, excludeKey?: string): boolean {
        for (const [kKind, table] of [
            ["level", this._mapping.levels],
            ["playlist", this._mapping.playlists],
            ["background", this._mapping.backgrounds]
        ] as const) {
            for (const [kKey, entry] of Object.entries(table)) {
                if (kKind === excludeKind && kKey === excludeKey) continue;
                if (!entry.thumbnail) continue;
                const resolved = this.resolveManagedThumbnailPath(entry.thumbnail);
                if (resolved === targetPath) return true;
            }
        }
        return false;
    }

    private static hasStemCollisionInSubDir(kind: VideoBgItemKind, key: string, subDir: string, stem: string, prevResolved: string | null): boolean {
        const prefix = `${subDir}/`;
        for (const [kKind, table] of [
            ["level", this._mapping.levels],
            ["playlist", this._mapping.playlists],
            ["background", this._mapping.backgrounds]
        ] as const) {
            for (const [kKey, entry] of Object.entries(table)) {
                if (kKind === kind && kKey === key) continue;
                const normalized = entry.file.replace(/\\/g, "/").trim();
                if (!normalized.startsWith(prefix)) continue;
                if (Path.getFileNameWithoutExtension(normalized) === stem) return true;
            }
        }

        if (key !== stem) {
            const autoPath = this.getAutoMap(kind).get(stem);
            if (autoPath && autoPath !== prevResolved) return true;
        }
        return false;
    }

    private static allocateManagedRelativeFile(kind: VideoBgItemKind, key: string, ext: string, prevResolved: string | null): string {
        const subDir = this.getSubDir(kind);
        const baseName = Path.sanitizeFileName(key) || "video";
        if (!this.hasStemCollisionInSubDir(kind, key, subDir, baseName, prevResolved)) {
            return `${subDir}/${baseName}${ext}`;
        }

        const hashed = `${baseName}_${this.shortKeyHash(key)}`;
        if (!this.hasStemCollisionInSubDir(kind, key, subDir, hashed, prevResolved)) {
            return `${subDir}/${hashed}${ext}`;
        }

        for (let suffix = 2; suffix < 10000; suffix++) {
            const candidate = `${hashed}_${suffix}`;
            if (!this.hasStemCollisionInSubDir(kind, key, subDir, candidate, prevResolved)) {
                return `${subDir}/${candidate}${ext}`;
            }
        }

        return `${subDir}/${hashed}_${Date.now()}${ext}`;
    }

    private static allocateThumbnailRelativePath(kind: VideoBgItemKind, key: string, fallbackName: string): string {
        const safeKey = Path.sanitizeFileName(key) || fallbackName;
        const baseRel = `thumbnails/${kind}_${safeKey}.img`;
        if (!this.isThumbnailReferenced(Path.customBackgroundsPath + baseRel, kind, key)) {
            return baseRel;
        }

        const hashedRel = `thumbnails/${kind}_${safeKey}_${this.shortKeyHash(key)}.img`;
        if (!this.isThumbnailReferenced(Path.customBackgroundsPath + hashedRel, kind, key)) {
            return hashedRel;
        }

        for (let suffix = 2; suffix < 10000; suffix++) {
            const candidateRel = `thumbnails/${kind}_${safeKey}_${this.shortKeyHash(key)}_${suffix}.img`;
            if (!this.isThumbnailReferenced(Path.customBackgroundsPath + candidateRel, kind, key)) {
                return candidateRel;
            }
        }

        return `thumbnails/${kind}_${safeKey}_${Date.now()}.img`;
    }

    private static ensureMappingEntry(kind: VideoBgItemKind, key: string): VideoMappingEntry | null {
        const table = this.getTable(kind);
        if (table[key]) return table[key];

        // Materialize an entry for manually placed files in CustomBackgrounds/
        const assignedPath = this.getAssignedVideoPath(kind, key);
        if (!assignedPath) return null;

        const prefix = Path.customBackgroundsPath;
        const relativeOrFull = assignedPath.startsWith(prefix) ? assignedPath.slice(prefix.length) : assignedPath;
        table[key] = {
            file: relativeOrFull,
            offset: 0,
            fit: this.DEFAULT_FIT
        };
        return table[key];
    }

    private static cacheThumbnail(kind: VideoBgItemKind, key: string, hash: string): string | null {
        const cleanHash = Path.sanitizeFileName(hash);
        if (!cleanHash) return null;

        const repoFile = Path.repositoryPath + cleanHash;
        if (!Path.exists(repoFile)) return null;

        this.ensureDirectories();
        const relativePath = this.allocateThumbnailRelativePath(kind, key, cleanHash);
        const destPath = Path.customBackgroundsPath + relativePath;
        const tmpPath = destPath + ".tmp";

        try {
            Path.copy(repoFile, tmpPath, true);
            Path.renameAtomic(tmpPath, destPath);
            this._pathExistsCache.set(destPath, true);
            return relativePath;
        } catch (error) {
            try {
                if (Path.exists(tmpPath)) Path.delete(tmpPath);
            } catch {
                // ignore partial temporary thumbnail cleanup failure
            }
            Logger.debug(`[${this.tag}::cacheThumbnail] Could not cache thumbnail for "${key}": ${error}`);
            return null;
        }
    }

    private static lookupCacheHashByUrl(url: string): string | null {
        if (!url) return null;
        const now = Date.now();
        if (!this._appDataCacheMap || now - this._appDataCacheLoadedAt > this.CACHE_TTL_MS) {
            if (this._appDataCacheFailedAt > 0 && now - this._appDataCacheFailedAt < this.CACHE_RETRY_BACKOFF_MS) {
                return this._appDataCacheMap?.get(url) ?? null;
            }
            const map = new Map<string, string>();
            try {
                const cachePath = Path.appDataCachePath;
                if (Path.exists(cachePath)) {
                    const raw = JSON.parse(File.readAllText(cachePath)) as { value?: Array<{ key?: string; value?: { hash?: string } }> };
                    if (raw && Array.isArray(raw.value)) {
                        for (const item of raw.value) {
                            if (typeof item.key === "string" && typeof item.value?.hash === "string" && item.value.hash.length > 0) {
                                map.set(item.key, item.value.hash);
                            }
                        }
                    }
                }
                this._appDataCacheMap = map;
                this._appDataCacheLoadedAt = now;
                this._appDataCacheFailedAt = 0;
            } catch {
                // AppData/Cache may be mid-write or corrupt; back off briefly so list iteration won't re-read per item
                this._appDataCacheFailedAt = now;
                return this._appDataCacheMap?.get(url) ?? null;
            }
        }
        return this._appDataCacheMap.get(url) ?? null;
    }

    private static resolveThumbnailPath(entry: VideoMappingEntry): string | null {
        if (entry.thumbnail) {
            const normalized = entry.thumbnail.replace(/\\/g, "/").trim();
            if (normalized && !this.hasPathTraversal(normalized)) {
                const full = normalized.startsWith("/") ? normalized : Path.customBackgroundsPath + normalized;
                if (this.pathExistsCached(full)) return full;
            }
        }
        const hash = entry.thumbnailHash ?? (entry.thumbnailUrl ? this.lookupCacheHashByUrl(entry.thumbnailUrl) : null);
        if (hash) {
            const cleanHash = Path.sanitizeFileName(hash);
            if (cleanHash) {
                const repoFile = Path.repositoryPath + cleanHash;
                if (this.pathExistsCached(repoFile)) return repoFile;
            }
        }
        return null;
    }

    private static getTable(kind: VideoBgItemKind): Record<string, VideoMappingEntry> {
        switch (kind) {
            case "playlist":
                return this._mapping.playlists;
            case "background":
                return this._mapping.backgrounds;
            default:
                return this._mapping.levels;
        }
    }

    private static getAutoMap(kind: VideoBgItemKind): Map<string, string> {
        switch (kind) {
            case "playlist":
                return this._autoPlaylistFiles;
            case "background":
                return this._autoBgFiles;
            default:
                return this._autoLevelFiles;
        }
    }

    private static getSubDir(kind: VideoBgItemKind): string {
        switch (kind) {
            case "playlist":
                return "playlists";
            case "background":
                return "backgrounds";
            default:
                return "levels";
        }
    }

    private static ensureDirectories(): void {
        Path.createDirectory(Path.customBackgroundsPath);
        Path.createDirectory(Path.customBackgroundLevelsPath);
        Path.createDirectory(Path.customBackgroundPlaylistsPath);
        Path.createDirectory(Path.customBackgroundBgsPath);
        Path.createDirectory(Path.customBackgroundThumbnailsPath);
    }

    private static loadMapping(): void {
        this._mapping = { version: MAPPING_VERSION, levels: {}, playlists: {}, backgrounds: {} };
        const mapPath = Path.customBackgroundMappingPath;
        if (!Path.exists(mapPath)) return;

        try {
            const raw = JSON.parse(File.readAllText(mapPath)) as unknown;
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
            const obj = raw as Record<string, unknown>;
            this._mapping = {
                version: MAPPING_VERSION,
                levels: this.parseEntryMap(obj.levels),
                playlists: this.parseEntryMap(obj.playlists),
                backgrounds: this.parseEntryMap(obj.backgrounds)
            };
        } catch (error) {
            Logger.warn(`[${this.tag}::loadMapping] Failed to parse mapping.json, using empty mapping: ${error}`);
        }
    }

    private static parseEntryMap(raw: unknown): Record<string, VideoMappingEntry> {
        const out: Record<string, VideoMappingEntry> = {};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;

        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof v === "string" && v.length > 0) {
                out[k] = { file: v, offset: 0, fit: this.DEFAULT_FIT };
            } else if (v && typeof v === "object" && !Array.isArray(v)) {
                const entry = v as Record<string, unknown>;
                if (typeof entry.file === "string" && entry.file.length > 0) {
                    const parsedLevels = Array.isArray(entry.levels)
                        ? entry.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0)
                        : undefined;
                    out[k] = {
                        file: entry.file,
                        offset: typeof entry.offset === "number" && Number.isFinite(entry.offset) ? this.clampOffset(entry.offset) : 0,
                        fit: this.normalizeFit(entry.fit),
                        title: typeof entry.title === "string" && entry.title.length > 0 ? entry.title : undefined,
                        subtitle: typeof entry.subtitle === "string" && entry.subtitle.length > 0 ? entry.subtitle : undefined,
                        server: typeof entry.server === "string" && entry.server.length > 0 ? entry.server : undefined,
                        thumbnail: typeof entry.thumbnail === "string" && entry.thumbnail.length > 0 ? entry.thumbnail : undefined,
                        thumbnailHash: typeof entry.thumbnailHash === "string" && entry.thumbnailHash.length > 0 ? entry.thumbnailHash : undefined,
                        thumbnailUrl: typeof entry.thumbnailUrl === "string" && entry.thumbnailUrl.length > 0 ? entry.thumbnailUrl : undefined,
                        levels: parsedLevels && parsedLevels.length > 0 ? parsedLevels : undefined
                    };
                }
            }
        }
        return out;
    }

    private static rebuildPlaylistIndex(): void {
        this._levelToPlaylistKey.clear();
        for (const [playlistKey, entry] of Object.entries(this._mapping.playlists)) {
            if (!entry.levels || entry.levels.length === 0) continue;
            if (!this.resolveStoredPath(entry.file)) continue;
            for (const levelName of entry.levels) {
                if (!this._levelToPlaylistKey.has(levelName)) {
                    this._levelToPlaylistKey.set(levelName, playlistKey);
                }
            }
        }
    }

    static flushPendingSave(): void {
        if (this._saveTimer !== null) {
            this.saveMapping();
        }
    }

    private static scheduleSaveMapping(): void {
        if (this._saveTimer !== null) {
            clearTimeout(this._saveTimer);
        }
        this._saveTimer = setTimeout(() => {
            this._saveTimer = null;
            this.saveMapping();
        }, 250);
    }

    private static saveMapping(): boolean {
        if (this._saveTimer !== null) {
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
        }
        const targetPath = Path.customBackgroundMappingPath;
        const tmpPath = targetPath + ".tmp";
        let file: File | null = null;
        try {
            file = new File(tmpPath, "w");
            file.write(JSON.stringify(this._mapping, null, 4));
            file.flush();
            file.close();
            file = null;
            Path.renameAtomic(tmpPath, targetPath);
            return true;
        } catch (error) {
            if (file) {
                try {
                    file.close();
                } catch {
                    // ignore
                }
            }
            try {
                if (Path.exists(tmpPath)) Path.delete(tmpPath);
            } catch {
                // ignore
            }
            Logger.error(`[${this.tag}::saveMapping] Failed to save mapping.json: ${error}`);
            return false;
        }
    }

    private static scanDirectories(): void {
        this._autoLevelFiles.clear();
        this._autoPlaylistFiles.clear();
        this._autoBgFiles.clear();
        this._autoRootFiles.clear();

        this.scanFolder(Path.customBackgroundLevelsPath, this._autoLevelFiles);
        this.scanFolder(Path.customBackgroundPlaylistsPath, this._autoPlaylistFiles);
        this.scanFolder(Path.customBackgroundBgsPath, this._autoBgFiles);
        this.scanFolder(Path.customBackgroundsPath, this._autoRootFiles);
    }

    private static scanFolder(dirPath: string, target: Map<string, string>): void {
        try {
            const files = Path.getFiles(dirPath, "*.*");
            for (const filePath of files) {
                const ext = Path.getFileExtension(filePath);
                if (!this.isSupportedExtension(ext)) continue;
                this._pathExistsCache.set(filePath, true);
                const stem = Path.getFileNameWithoutExtension(filePath);
                if (stem && !target.has(stem)) {
                    target.set(stem, filePath);
                }
            }
        } catch {
            // Directory may be empty or unavailable
        }
    }

    private static resolveFromMapping(table: Record<string, VideoMappingEntry>, key: string, matchedBy: VideoBgItemKind): ResolvedVideoBackground | null {
        const entry = table[key];
        if (!entry) return null;

        const resolvedPath = this.resolveStoredPath(entry.file);
        if (!resolvedPath) {
            Logger.warn(`[${this.tag}::resolve] Mapped video missing for ${matchedBy} "${key}": ${entry.file}`);
            return null;
        }

        return {
            path: resolvedPath,
            offset: entry.offset,
            fit: this.normalizeFit(entry.fit),
            matchedBy,
            key
        };
    }

    private static resolveStoredPath(rawFile: string): string | null {
        const fullPath = this.resolveNormalizedStoredPath(rawFile);
        if (!fullPath) return null;
        return this.pathExistsCached(fullPath) ? fullPath : null;
    }

    static isSupportedExtension(ext: string): boolean {
        return (SUPPORTED_VIDEO_EXTENSIONS as readonly string[]).includes(ext.toLowerCase());
    }
}
