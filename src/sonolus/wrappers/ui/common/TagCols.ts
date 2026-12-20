import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { NativeWidget } from "../NativeWidget";
import { Widget } from "../Widget";
import { Alignment, WidgetUtils } from "../WidgetUtils";

/** `Sonolus.UI.Common.TagCols` - native Sonolus tag pill row layout */
export class TagCols extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.TagCols"));
    }

    static new(): TagCols {
        return this._new<TagCols>();
    }

    main(alignment: Alignment): this {
        this.method<void>("SetMain", 1).invoke(alignment);
        return this;
    }

    children(children: Widget[]): this {
        return WidgetUtils.children(this, children);
    }
}
