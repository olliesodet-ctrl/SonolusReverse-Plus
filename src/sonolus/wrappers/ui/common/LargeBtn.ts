import { AssemblyHelper } from "../../../../engine/AssemblyHelper";
import { System } from "../../../../engine/System";
import { Texture2D } from "../../../../engine/wrappers/Texture";
import { Dep } from "../../reactivity/Dep";
import { CompositeWidget } from "../CompositeWidget";

/**
 * `Sonolus.UI.Common.LargeBtn` - large icon + title + optional count badge button (Home/Server style)
 *
 * @requires Icon, Title
 */
export class LargeBtn extends CompositeWidget {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.LargeBtn"));
    }

    static new(): LargeBtn {
        const obj = this._new<LargeBtn>();
        obj.setRequired(["icon", "title"]);
        return obj;
    }

    icon(icon: Texture2D): this {
        this.method<void>("SetIcon", 1).invoke(icon);
        this.setMark("icon");
        return this;
    }

    title(title: Dep<Il2Cpp.String>): this {
        this.method<void>("SetTitle", 1).invoke(title);
        this.setMark("title");
        return this;
    }

    count(count: Dep<number>): this {
        this.method<void>("SetCount", 1).invoke(count);
        return this;
    }

    onClick(onClick: () => void): this {
        this.method<void>("SetOnClick", 1).invoke(Il2Cpp.delegate(System.Action, onClick));
        return this;
    }
}
