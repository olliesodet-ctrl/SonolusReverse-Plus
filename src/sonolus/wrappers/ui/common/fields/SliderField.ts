import { AssemblyHelper } from "../../../../../engine/AssemblyHelper";
import { Dep } from "../../../reactivity/Dep";
import { Ref } from "../../../reactivity/Ref";
import { Field } from "./Field";

/**
 * `Sonolus.UI.Common.Fields.SliderField` - numeric range slider (extends Field)
 *
 * @requires Title, Value, DefaultValue, Min, Max, Step
 */
export class SliderField extends Field {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.UI.Common.Fields.SliderField"));
    }

    static new(): SliderField {
        const obj = this._new<SliderField>();
        obj.setRequired(["title", "value", "defaultValue", "min", "max", "step"]);
        return obj;
    }

    value(value: Ref<number>): this {
        this.method<Il2Cpp.Object>("Value", 1).invoke(value);
        this.setMark("value");
        return this;
    }

    defaultValue(defaultValue: Dep<number>): this {
        this.method<Il2Cpp.Object>("DefaultValue", 1).invoke(defaultValue);
        this.setMark("defaultValue");
        return this;
    }

    min(min: number): this {
        this.method<Il2Cpp.Object>("Min", 1).invoke(min);
        this.setMark("min");
        return this;
    }

    max(max: number): this {
        this.method<Il2Cpp.Object>("Max", 1).invoke(max);
        this.setMark("max");
        return this;
    }

    step(step: number): this {
        this.method<Il2Cpp.Object>("Step", 1).invoke(step);
        this.setMark("step");
        return this;
    }

    second(): this {
        this.method<Il2Cpp.Object>("Second", 0).invoke();
        return this;
    }

    millisecond(): this {
        this.method<Il2Cpp.Object>("Millisecond", 0).invoke();
        return this;
    }

    percentage(): this {
        this.method<Il2Cpp.Object>("Percentage", 0).invoke();
        return this;
    }

    unit(unit: string): this {
        this.method<Il2Cpp.Object>("Unit", 1).invoke(Il2Cpp.string(unit));
        return this;
    }

    enabled(enabled: Dep<boolean>): this {
        this.method<Il2Cpp.Object>("Enabled", 1).invoke(enabled);
        return this;
    }
}
