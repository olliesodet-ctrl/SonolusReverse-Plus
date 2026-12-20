import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { NativeWidget } from "../NativeWidget";
import { Widget } from "../Widget";
import { WidgetUtils } from "../WidgetUtils";

/** `Sonolus.UI.Common.Container` - auto-sizing wrapper over children (used for tag pills & layered widgets) */
export class Container extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Container"));
    }

    static new(): Container {
        return this._new<Container>();
    }

    children(children: Widget[]): this {
        return WidgetUtils.children(this, children);
    }
}
