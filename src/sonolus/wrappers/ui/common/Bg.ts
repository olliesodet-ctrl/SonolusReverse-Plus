import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { NativeWidget } from "../NativeWidget";

/** `Sonolus.UI.Common.Bg` - solid colored background rectangle widget */
export class Bg extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Bg"));
    }

    static new(): Bg {
        return this._new<Bg>();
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
