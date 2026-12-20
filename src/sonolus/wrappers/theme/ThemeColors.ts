import { AssemblyHelper } from "../../../engine/AssemblyHelper";

/** Reactive theme color dependencies from `Sonolus.Theme.Text` and `Sonolus.Theme.Button` */
export class ThemeColors {
    private static _textClass: Il2Cpp.Class | null = null;
    private static _buttonClass: Il2Cpp.Class | null = null;

    private static get textClass(): Il2Cpp.Class {
        return (this._textClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Theme.Text"));
    }

    private static get buttonClass(): Il2Cpp.Class {
        return (this._buttonClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Theme.Button"));
    }

    static get textNormal(): Il2Cpp.Object {
        return this.textClass.method<Il2Cpp.Object>("get_Normal", 0).invoke();
    }

    static get textSoften(): Il2Cpp.Object {
        return this.textClass.method<Il2Cpp.Object>("get_Soften", 0).invoke();
    }

    /** Subtle elevated pill background used by Sonolus's native `CreateTag` */
    static get buttonDisabled(): Il2Cpp.Object {
        return this.buttonClass.method<Il2Cpp.Object>("get_Disabled", 0).invoke();
    }
}
