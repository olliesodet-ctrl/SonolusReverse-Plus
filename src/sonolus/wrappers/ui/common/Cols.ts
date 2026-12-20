import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { NativeWidget } from "../NativeWidget";
import { Widget } from "../Widget";
import { Alignment, WidgetUtils } from "../WidgetUtils";

/** `Sonolus.UI.Common.Cols` - horizontal stack layout (extends NativeWidget) */
export class Cols extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Cols"));
    }

    static new(): Cols {
        return this._new<Cols>();
    }

    main(alignment: Alignment): this {
        this.method<void>("SetMain", 1).invoke(alignment);
        return this;
    }

    cross(alignment: Alignment): this {
        this.method<void>("SetCross", 1).invoke(alignment);
        return this;
    }

    gap(gap: number): this {
        this.method<void>("SetGap", 1).invoke(gap);
        return this;
    }

    children(children: Widget[]): this {
        return WidgetUtils.children(this, children);
    }
}
