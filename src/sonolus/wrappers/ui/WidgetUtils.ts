import { AssemblyHelper } from "../../../engine/AssemblyHelper";
import { Widget } from "./Widget";

/** `Sonolus.UI.Alignment` */
export enum Alignment {
    Start = 0,
    Center = 1,
    End = 2
}

/** `UnityEngine.FontStyle` */
export enum FontStyle {
    Normal = 0,
    Bold = 1,
    Italic = 2,
    BoldAndItalic = 3
}

/** `UnityEngine.TextAnchor` */
export enum TextAnchor {
    UpperLeft = 0,
    UpperCenter = 1,
    UpperRight = 2,
    MiddleLeft = 3,
    MiddleCenter = 4,
    MiddleRight = 5,
    LowerLeft = 6,
    LowerCenter = 7,
    LowerRight = 8
}

// TODO: move this to classes like how it's actually work in Sonolus src

/** `Sonolus.UI.WidgetUtils` - static helper class for `Sonolus.UI.Widget` */
export class WidgetUtils {
    private static _class: Il2Cpp.Class | null = null;

    static get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.WidgetUtils"));
    }

    static width<T extends Widget>(widget: T, width: number): T {
        widget.method<void>("set_Width", 1).invoke(width);
        return widget;
    }

    static fullWidth<T extends Widget>(widget: T): T {
        widget.method<void>("set_Width", 1).invoke(Number.POSITIVE_INFINITY);
        return widget;
    }

    static preferredWidth<T extends Widget>(widget: T): T {
        widget.method<void>("set_Width", 1).invoke(Number.NEGATIVE_INFINITY);
        return widget;
    }

    static height<T extends Widget>(widget: T, height: number): T {
        widget.method<void>("set_Height", 1).invoke(height);
        return widget;
    }

    static fullHeight<T extends Widget>(widget: T): T {
        widget.method<void>("set_Height", 1).invoke(Number.POSITIVE_INFINITY);
        return widget;
    }

    static preferredHeight<T extends Widget>(widget: T): T {
        widget.method<void>("set_Height", 1).invoke(Number.NEGATIVE_INFINITY);
        return widget;
    }

    static margin<T extends Widget>(widget: T, left: number, top: number, right: number, bottom: number): Il2Cpp.Object {
        return this.class.method<Il2Cpp.Object>("Margin", 5).inflate(Widget.class).invoke(widget, left, top, right, bottom);
    }

    static children<T extends Widget>(widget: T, children: Widget[]): T {
        const childrenArray = Il2Cpp.array<Widget>(Widget.class, children.length);
        children.forEach((c, i) => childrenArray.set(i, c));
        widget.method<void>("set_Children", 1).invoke(childrenArray);
        return widget;
    }
}
