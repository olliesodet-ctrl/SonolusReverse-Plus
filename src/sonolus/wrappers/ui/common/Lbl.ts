import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { Dep } from "../../reactivity/Dep";
import { NativeWidget } from "../NativeWidget";
import { FontStyle, TextAnchor } from "../WidgetUtils";

/** `Sonolus.UI.Common.Lbl` - fixed-bounds text label widget */
export class Lbl extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Lbl"));
    }

    static new(): Lbl {
        return this._new<Lbl>();
    }

    title(title: Dep<Il2Cpp.String>): this {
        this.method<void>("SetTitle", 1).invoke(title);
        return this;
    }

    color(color: Il2Cpp.Object): this {
        this.method<void>("SetColor", 1).invoke(color);
        return this;
    }

    fontSize(size: number): this {
        this.method<void>("SetFontSize", 1).invoke(size);
        return this;
    }

    fontStyle(style: FontStyle): this {
        this.method<void>("SetFontStyle", 1).invoke(style);
        return this;
    }

    alignment(alignment: TextAnchor): this {
        this.method<void>("SetAlignment", 1).invoke(alignment);
        return this;
    }

    maskable(maskable: boolean): this {
        this.method<void>("SetMaskable", 1).invoke(maskable);
        return this;
    }
}
