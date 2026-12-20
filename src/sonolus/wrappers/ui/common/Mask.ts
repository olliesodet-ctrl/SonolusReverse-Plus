import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { NativeWidget } from "../NativeWidget";
import { Widget } from "../Widget";
import { WidgetUtils } from "../WidgetUtils";

/** `Sonolus.UI.Common.Mask` - RectMask2D clipping wrapper widget */
export class Mask extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Mask"));
    }

    static new(): Mask {
        return this._new<Mask>();
    }

    children(children: Widget[]): this {
        return WidgetUtils.children(this, children);
    }
}
