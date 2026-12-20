import { AssemblyHelper } from "../AssemblyHelper";
import { Path } from "../native/Path";
import { UEObject } from "./Object";

export enum TextureWrapMode {
    Repeat = 0,
    Clamp = 1,
    Mirror = 2,
    MirrorOnce = 3
}

export enum TextureFormat {
    RGB24 = 3,
    RGBA32 = 4,
    ARGB32 = 5,
    BGRA32 = 14
}

export class Texture extends Il2Cpp.Object {
    protected static _class: Il2Cpp.Class | null = null;

    static get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.CoreModule.class("UnityEngine.Texture"));
    }

    static setWrapMode(texture: Texture, mode: TextureWrapMode): void {
        texture.method<void>("set_wrapMode", 1).invoke(mode);
    }
}

/**
 * `UnityEngine.Texture2D` wrapper.
 * Keep instance shape identical to `Il2Cpp.Object` (use static helpers)
 * so existing callers passing `Assets.getAsset(...)` remain structurally assignable.
 */
export class Texture2D extends Texture {
    protected static override _class: Il2Cpp.Class | null = null;
    private static _loadRawMethod: Il2Cpp.Method<void> | null = null;
    private static _loadRawFn: NativeFunction<void, [NativePointer, NativePointer, number, NativePointer]> | null = null;
    private static _applyMethod: Il2Cpp.Method<void> | null = null;
    private static _applyFn: NativeFunction<void, [NativePointer, number, number, NativePointer]> | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.CoreModule.class("UnityEngine.Texture2D"));
    }

    static create(width: number, height: number, format: TextureFormat = TextureFormat.RGBA32, mipChain: boolean = false): Texture2D {
        const obj = this.class.alloc();
        obj.method<void>(".ctor", 4)
            .overload("System.Int32", "System.Int32", "UnityEngine.TextureFormat", "System.Boolean")
            .invoke(width, height, format, mipChain);
        return Object.setPrototypeOf(obj, Texture2D.prototype) as Texture2D;
    }

    static loadRawTextureData(texture: Texture2D, data: NativePointer, size: number): void {
        if (!this._loadRawFn || !this._loadRawMethod) {
            this._loadRawMethod = this.class.method<void>("LoadRawTextureData", 2).overload("System.IntPtr", "System.Int32");
            this._loadRawFn = new NativeFunction(this._loadRawMethod.virtualAddress, "void", ["pointer", "pointer", "int32", "pointer"]);
        }
        this._loadRawFn(texture.handle, data, size, this._loadRawMethod.handle);
    }

    static applyChanges(texture: Texture2D, updateMipmaps: boolean = false, makeNoLongerReadable: boolean = false): void {
        if (!this._applyFn || !this._applyMethod) {
            this._applyMethod = this.class.method<void>("Apply", 2);
            this._applyFn = new NativeFunction(this._applyMethod.virtualAddress, "void", ["pointer", "uint8", "uint8", "pointer"]);
        }
        this._applyFn(texture.handle, updateMipmaps ? 1 : 0, makeNoLongerReadable ? 1 : 0, this._applyMethod.handle);
    }

    /** Loads a PNG/JPG/WebP image file into a new Unity Texture2D using UnityEngine.ImageConversion.LoadImage */
    static loadFromFile(filePath: string): Texture2D | null {
        if (!Path.exists(filePath)) return null;
        try {
            const bytes = Path.readAllBytes(filePath);
            if (bytes.isNull() || bytes.length === 0) return null;

            const tex = this.create(2, 2, TextureFormat.RGBA32, false);
            const loaded = ImageConversion.loadImage(tex, bytes, true);
            if (!loaded) {
                UEObject.destroy(tex);
                return null;
            }
            Texture.setWrapMode(tex, TextureWrapMode.Clamp);
            return tex;
        } catch {
            return null;
        }
    }
}

export class ImageConversion {
    private static _class: Il2Cpp.Class | null = null;

    static get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.ImageConversionModule.class("UnityEngine.ImageConversion"));
    }

    static loadImage(texture: Texture2D, data: Il2Cpp.Array<number>, markNonReadable: boolean = false): boolean {
        return this.class
            .method<boolean>("LoadImage", 3)
            .overload("UnityEngine.Texture2D", "System.Byte[]", "System.Boolean")
            .invoke(texture, data, markNonReadable);
    }
}

export class Material extends Il2Cpp.Object {
    protected static _class: Il2Cpp.Class | null = null;

    static get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.CoreModule.class("UnityEngine.Material"));
    }

    static getMainTexture(material: Material): Texture {
        return material.method<Il2Cpp.Object>("get_mainTexture", 0).invoke() as Texture;
    }

    static setMainTexture(material: Material, value: Texture): void {
        material.method<void>("set_mainTexture", 1).invoke(value);
    }
}
