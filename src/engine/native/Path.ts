import { Logger } from "../../utils/Logger";
import { AssemblyHelper } from "../AssemblyHelper";

interface NativeStdio {
    fopen: NativeFunction<NativePointer, [NativePointerValue, NativePointerValue]>;
    fread: NativeFunction<number | UInt64, [NativePointerValue, number | UInt64, number | UInt64, NativePointerValue]>;
    fwrite: NativeFunction<number | UInt64, [NativePointerValue, number | UInt64, number | UInt64, NativePointerValue]>;
    ferror: NativeFunction<number, [NativePointerValue]>;
    fclose: NativeFunction<number, [NativePointerValue]>;
    rename: NativeFunction<number, [NativePointerValue, NativePointerValue]>;
    rbMode: NativePointer;
    wbMode: NativePointer;
    chunkBuf: NativePointer;
}

const COPY_CHUNK_BYTES = 262144;

export class Path {
    private static readonly tag = "Path";

    private static readonly CONFIG_FILE = "config.json";
    private static readonly CUSTOM_THEMES_DIRECTORY: string = "CustomThemes/";
    private static readonly CUSTOM_BACKGROUNDS_DIRECTORY: string = "CustomBackgrounds/";

    private static _dataPath: string | null = null;
    private static _fileClass: Il2Cpp.Class | null = null;
    private static _dirClass: Il2Cpp.Class | null = null;
    private static _stdio: NativeStdio | null = null;

    private static get fileClass(): Il2Cpp.Class {
        return (this._fileClass ??= Il2Cpp.corlib.class("System.IO.File"));
    }

    private static get dirClass(): Il2Cpp.Class {
        return (this._dirClass ??= Il2Cpp.corlib.class("System.IO.Directory"));
    }

    private static get stdio(): NativeStdio {
        if (this._stdio) return this._stdio;

        const libc = Process.findModuleByName("libc.so") ?? Process.findModuleByName("libSystem.B.dylib");
        if (!libc) throw new Error("Could not locate native C standard library for file copy");

        this._stdio = {
            fopen: new NativeFunction(libc.getExportByName("fopen"), "pointer", ["pointer", "pointer"]),
            fread: new NativeFunction(libc.getExportByName("fread"), "size_t", ["pointer", "size_t", "size_t", "pointer"]),
            fwrite: new NativeFunction(libc.getExportByName("fwrite"), "size_t", ["pointer", "size_t", "size_t", "pointer"]),
            ferror: new NativeFunction(libc.getExportByName("ferror"), "int", ["pointer"]),
            fclose: new NativeFunction(libc.getExportByName("fclose"), "int", ["pointer"]),
            rename: new NativeFunction(libc.getExportByName("rename"), "int", ["pointer", "pointer"]),
            rbMode: Memory.allocUtf8String("rb"),
            wbMode: Memory.allocUtf8String("wb"),
            chunkBuf: Memory.alloc(COPY_CHUNK_BYTES)
        };
        return this._stdio;
    }

    /** Wrapper over `UnityEngine.Application.get_persistentDataPath` */
    static get dataPath(): string {
        if (this._dataPath !== null) return this._dataPath;

        // Il2Cpp.application.identifier returns "app_process64" on android which is not true
        const raw = AssemblyHelper.CoreModule.class("UnityEngine.Application").method<Il2Cpp.String>("get_persistentDataPath").invoke();
        if (raw.isNull()) {
            Logger.error(`[${this.tag}::getDataPath] persistentDataPath returned null`);
            return "";
        }

        const rawString = raw.content;
        if (!rawString) {
            Logger.error(`[${this.tag}::getDataPath] persistentDataPath content is null`);
            return "";
        }

        this._dataPath = rawString.endsWith("/") ? rawString : rawString + "/";
        Logger.debug(`[${this.tag}::getDataPath] ${this._dataPath}`);
        return this._dataPath;
    }

    /**
     * Creates directories recursively
     *
     * Wrapper over `System.IO.Directory.CreateDirectory(path)`
     */
    static createDirectory(path: string): void {
        Logger.debug(`[${this.tag}::createDirectory] ${path}`);
        this.dirClass.method("CreateDirectory").invoke(Il2Cpp.string(path));
    }

    /**
     * Returns the names of files that meet specified criteria
     *
     * Wrapper over `System.IO.Directory.GetFiles(path, searchPattern)`
     */
    static getFiles(path: string, searchPattern: string): string[] {
        Logger.debug(`[${this.tag}::getFiles] ${path} pattern: ${searchPattern}`);
        const il2cppArray = this.dirClass.method<Il2Cpp.Array<Il2Cpp.String>>("GetFiles", 2).invoke(Il2Cpp.string(path), Il2Cpp.string(searchPattern));

        const result: string[] = [];

        for (let i = 0; i < il2cppArray.length; i++) {
            const filePath = il2cppArray.get(i).content;
            if (filePath) result.push(filePath);
        }

        return result;
    }

    static exists(path: string): boolean {
        Logger.debug(`[${this.tag}::exists] ${path}`);
        return this.fileClass.method<boolean>("Exists", 1).invoke(Il2Cpp.string(path));
    }

    static readAllBytes(path: string): Il2Cpp.Array<number> {
        return this.fileClass.method<Il2Cpp.Array<number>>("ReadAllBytes", 1).invoke(Il2Cpp.string(path));
    }

    static delete(path: string): void {
        Logger.debug(`[${this.tag}::delete] ${path}`);
        this.fileClass.method<void>("Delete", 1).invoke(Il2Cpp.string(path));
    }

    /**
     * Chunked native libc file copy (256 KB buffer).
     * Avoids `System.IO.File.Copy` (stripped by IL2CPP in Sonolus 1.1.5) and avoids loading large videos into JS memory.
     */
    static copy(sourcePath: string, distPath: string, overwrite: boolean = true): void {
        Logger.debug(`[${this.tag}::copy] sourcePath: ${sourcePath} distPath: ${distPath}`);

        if (!Path.exists(sourcePath)) throw new Error("sourcePath not found");
        if (sourcePath === distPath) return;
        if (!overwrite && Path.exists(distPath)) throw new Error("distPath already exists");

        const io = this.stdio;
        const srcPtr = Memory.allocUtf8String(sourcePath);
        const dstPtr = Memory.allocUtf8String(distPath);

        const inFp = io.fopen(srcPtr, io.rbMode);
        if (inFp.isNull()) throw new Error(`Failed to open source file: ${sourcePath}`);

        const outFp = io.fopen(dstPtr, io.wbMode);
        if (outFp.isNull()) {
            io.fclose(inFp);
            throw new Error(`Failed to open destination file: ${distPath}`);
        }

        let failed = false;
        let closeOutFailed = false;
        try {
            while (true) {
                const readBytes = Number(io.fread(io.chunkBuf, 1, COPY_CHUNK_BYTES, inFp));
                if (readBytes === 0) {
                    if (io.ferror(inFp) !== 0) {
                        failed = true;
                        throw new Error(`Read error while copying: ${sourcePath}`);
                    }
                    break;
                }
                const writtenBytes = Number(io.fwrite(io.chunkBuf, 1, readBytes, outFp));
                if (writtenBytes !== readBytes) {
                    failed = true;
                    throw new Error(`Short write while copying to: ${distPath}`);
                }
            }
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            io.fclose(inFp);
            if (io.fclose(outFp) !== 0) {
                failed = true;
                closeOutFailed = true;
            }
            if (failed && Path.exists(distPath)) {
                try {
                    Path.delete(distPath);
                } catch {
                    // ignore partial cleanup failure
                }
            }
        }

        if (closeOutFailed) {
            throw new Error(`Failed to close destination file: ${distPath}`);
        }
    }

    /** Atomically replaces `distPath` with `sourcePath` on the same filesystem via native libc `rename(2)` */
    static renameAtomic(sourcePath: string, distPath: string): void {
        Logger.debug(`[${this.tag}::renameAtomic] sourcePath: ${sourcePath} distPath: ${distPath}`);

        const io = this.stdio;
        const srcPtr = Memory.allocUtf8String(sourcePath);
        const dstPtr = Memory.allocUtf8String(distPath);
        if (io.rename(srcPtr, dstPtr) !== 0) {
            throw new Error(`Atomic rename failed: ${sourcePath} -> ${distPath}`);
        }
    }

    static move(sourcePath: string, distPath: string): void {
        Logger.debug(`[${this.tag}::move] sourcePath: ${sourcePath} distPath: ${distPath}`);

        if (!Path.exists(sourcePath)) throw new Error("sourcePath not found");
        if (Path.exists(distPath)) Path.delete(distPath); // overwrite

        this.fileClass.method("Move", 2).invoke(Il2Cpp.string(sourcePath), Il2Cpp.string(distPath));
    }

    static isTempPickerPath(filePath: string): boolean {
        const normalized = filePath.replace(/\\/g, "/");
        if (!normalized || normalized.split("/").includes("..")) return false;
        if (normalized.includes("/NativeFilePicker/")) return true;

        const dataPath = this.dataPath.replace(/\\/g, "/");
        if (!dataPath) return false;

        // Sibling /cache/ next to persistentDataPath (e.g. .../files/ -> .../cache/)
        const trimmedDataPath = dataPath.endsWith("/") ? dataPath.slice(0, -1) : dataPath;
        const lastSlash = trimmedDataPath.lastIndexOf("/");
        if (lastSlash > 0) {
            const siblingCache = trimmedDataPath.slice(0, lastSlash) + "/cache/";
            if (normalized.startsWith(siblingCache)) return true;
        }

        // Package-scoped Android internal/external cache directories
        const pkgMatch =
            dataPath.match(/\/Android\/data\/([^/]+)\//) ?? dataPath.match(/\/data\/user\/\d+\/([^/]+)\//) ?? dataPath.match(/\/data\/data\/([^/]+)\//);
        if (pkgMatch) {
            const pkg = pkgMatch[1];
            if (normalized.startsWith(`/data/data/${pkg}/cache/`)) return true;
            if (normalized.startsWith("/data/user/")) {
                const rest = normalized.slice("/data/user/".length);
                const slash = rest.indexOf("/");
                if (slash > 0 && /^\d+$/.test(rest.slice(0, slash)) && rest.slice(slash).startsWith(`/${pkg}/cache/`)) {
                    return true;
                }
            }
            const androidDataSuffix = `/Android/data/${pkg}/cache/`;
            const androidDataIdx = normalized.indexOf(androidDataSuffix);
            if (androidDataIdx !== -1) {
                const prefix = normalized.slice(0, androidDataIdx);
                if (prefix === "" || prefix === "/sdcard" || /^\/storage\/[^/]+(?:\/[^/]+)?$/.test(prefix) || /^\/mnt\/[^/]+(?:\/[^/]+)?$/.test(prefix)) {
                    return true;
                }
            }
        }

        return false;
    }

    static getFileNameFromPath(filePath: string): string {
        const fileName = filePath.split("/").at(-1);
        return fileName ? fileName : filePath;
    }

    static getFileNameWithoutExtension(filePath: string): string {
        const fileName = this.getFileNameFromPath(filePath);
        const dotIndex = fileName.lastIndexOf(".");
        return dotIndex > 0 ? fileName.substring(0, dotIndex) : fileName;
    }

    static getFileExtension(filePath: string): string {
        const fileName = this.getFileNameFromPath(filePath);
        const dotIndex = fileName.lastIndexOf(".");
        return dotIndex > 0 ? fileName.substring(dotIndex).toLowerCase() : "";
    }

    static sanitizeFileName(name: string): string {
        let cleaned = "";
        for (const ch of name) {
            cleaned += ch.charCodeAt(0) < 32 ? "_" : ch;
        }
        return cleaned
            .replace(/[<>:"/\\|?*]/g, "_")
            .replace(/\.\.+/g, "_")
            .replace(/^[\s.]+|[\s.]+$/g, "");
    }

    static get configFilePath(): string {
        return this.dataPath + this.CONFIG_FILE;
    }

    static get customThemesPath(): string {
        return this.dataPath + this.CUSTOM_THEMES_DIRECTORY;
    }

    static get customBgmPath(): string {
        return this.dataPath + "CustomBgm/";
    }

    static get repositoryPath(): string {
        return this.dataPath + "Repository/";
    }

    static get appDataCachePath(): string {
        return this.dataPath + "AppData/Cache";
    }

    static get customBackgroundsPath(): string {
        return this.dataPath + this.CUSTOM_BACKGROUNDS_DIRECTORY;
    }

    static get customBackgroundLevelsPath(): string {
        return this.customBackgroundsPath + "levels/";
    }

    static get customBackgroundPlaylistsPath(): string {
        return this.customBackgroundsPath + "playlists/";
    }

    static get customBackgroundBgsPath(): string {
        return this.customBackgroundsPath + "backgrounds/";
    }

    static get customBackgroundThumbnailsPath(): string {
        return this.customBackgroundsPath + "thumbnails/";
    }

    static get customBackgroundMappingPath(): string {
        return this.customBackgroundsPath + "mapping.json";
    }
}
