import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { Texture2D } from "../../../../engine/wrappers/Texture";
import { Dep } from "../../reactivity/Dep";
import { NativeWidget } from "../NativeWidget";

/** `Sonolus.UI.Common.Img` - RawImage widget for displaying a Texture2D */
export class Img extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Img"));
    }

    static new(): Img {
        return this._new<Img>();
    }

    texture(texture: Dep<Texture2D>): this {
        this.method<void>("SetTexture", 1).invoke(texture);
        return this;
    }

    color(color: Il2Cpp.Object): this {
        this.method<void>("SetColor", 1).invoke(color);
        return this;
    }

    maskable(maskable: boolean): this {
        this.method<void>("SetMaskable", 1).invoke(maskable);
        return this;
    }
}
