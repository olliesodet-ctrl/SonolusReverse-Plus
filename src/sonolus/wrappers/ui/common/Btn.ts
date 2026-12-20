import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { System } from "../../../../engine/System";
import { Dep } from "../../reactivity/Dep";
import { NativeWidget } from "../NativeWidget";
import { Widget } from "../Widget";
import { WidgetUtils } from "../WidgetUtils";
import { BtnType } from "./BtnType";

/** `Sonolus.UI.Common.Btn` - clickable themed surface container (extends NativeWidget) */
export class Btn extends NativeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Btn"));
    }

    static new(): Btn {
        return this._new<Btn>();
    }

    type(type: BtnType): this {
        this.method<void>("SetType", 1).invoke(type);
        return this;
    }

    enabled(enabled: Dep<boolean>): this {
        this.method<void>("SetEnabled", 1).invoke(enabled);
        return this;
    }

    maskable(maskable: boolean): this {
        this.method<void>("SetMaskable", 1).invoke(maskable);
        return this;
    }

    onClick(onClick: () => void): this {
        this.method<void>("SetOnClick", 1).invoke(Il2Cpp.delegate(System.Action, onClick));
        return this;
    }

    children(children: Widget[]): this {
        return WidgetUtils.children(this, children);
    }
}
