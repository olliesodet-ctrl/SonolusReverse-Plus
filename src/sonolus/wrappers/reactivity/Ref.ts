import { AssemblyHelper } from "../../../engine/AssemblyHelper";
import { System } from "../../../engine/System";
import { Dep } from "./Dep";

export interface ScopedRef<T> {
    ref: Ref<T>;
    dispose: () => void;
}

/** `Sonolus.Reactivity.Ref<T>` - read-write reactive value, created via `create` */
export class Ref<T> extends Dep<T> {
    protected static override _class: Il2Cpp.Class | null = null;

    static override get class(): Il2Cpp.Class {
        return (this._class ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Reactivity.Ref`1"));
    }

    /** Use `create` instead */
    protected constructor(handle: NativePointer) {
        super(handle);
    }

    private static allocRef(initialValue: unknown): Il2Cpp.Object | null {
        switch (typeof initialValue) {
            case "boolean": {
                const obj = this.class.inflate(System.Boolean).alloc();
                obj.method<void>(".ctor", 1).invoke(initialValue);
                return obj;
            }
            case "number": {
                const obj = this.class.inflate(System.Single).alloc();
                obj.method<void>(".ctor", 1).invoke(initialValue);
                return obj;
            }
            case "string": {
                const obj = this.class.inflate(System.String).alloc();
                obj.method<void>(".ctor", 1).invoke(Il2Cpp.string(initialValue));
                return obj;
            }
            default:
                return null;
        }
    }

    /** Alloc + `.ctor(initial)` + `.ref(true)` - handles boolean/number/string */
    static create(initialValue: boolean): Ref<boolean>;
    static create(initialValue: number): Ref<number>;
    static create(initialValue: string): Ref<Il2Cpp.String>;
    static create(initialValue: unknown): Ref<unknown>;
    static create(initialValue: unknown): Ref<unknown> {
        const obj = this.allocRef(initialValue);
        obj?.ref(true);
        return Object.setPrototypeOf(obj, Ref.prototype) as Ref<unknown>;
    }

    /** Alloc + `.ctor(initial)` + non-pinned `.ref(false)` with explicit `dispose()` for transient routes */
    static createScoped(initialValue: boolean): ScopedRef<boolean>;
    static createScoped(initialValue: number): ScopedRef<number>;
    static createScoped(initialValue: string): ScopedRef<Il2Cpp.String>;
    static createScoped(initialValue: unknown): ScopedRef<unknown>;
    static createScoped(initialValue: unknown): ScopedRef<unknown> {
        const obj = this.allocRef(initialValue);
        if (!obj) throw new Error(`Ref.createScoped: unsupported type ${typeof initialValue}`);

        const gcHandle = obj.ref(false);
        let disposed = false;
        return {
            ref: Object.setPrototypeOf(obj, Ref.prototype) as Ref<unknown>,
            dispose: () => {
                if (disposed) return;
                disposed = true;
                gcHandle.free();
            }
        };
    }

    /** Creates a `Sonolus.Reactivity.Ref<int>` (`System.Int32`) */
    static createInt(initialValue: number): Ref<number> {
        const intClass = Il2Cpp.corlib.class("System.Int32");
        const obj = this.class.inflate(intClass).alloc();
        obj.method<void>(".ctor", 1).invoke(Math.trunc(initialValue));
        obj.ref(true);
        return Object.setPrototypeOf(obj, Ref.prototype) as Ref<number>;
    }

    /** Creates a scoped `Sonolus.Reactivity.Ref<int>` (`System.Int32`) backed by a releasable non-pinned GC root */
    static createIntScoped(initialValue: number): ScopedRef<number> {
        const intClass = Il2Cpp.corlib.class("System.Int32");
        const obj = this.class.inflate(intClass).alloc();
        obj.method<void>(".ctor", 1).invoke(Math.trunc(initialValue));
        const gcHandle = obj.ref(false);
        let disposed = false;
        return {
            ref: Object.setPrototypeOf(obj, Ref.prototype) as Ref<number>,
            dispose: () => {
                if (disposed) return;
                disposed = true;
                gcHandle.free();
            }
        };
    }

    /** Hooks a reactive ref and returns a GC-safe dispose callback that unhooks and releases its root */
    static hookScoped<T>(ref: Ref<T>, effect: () => void): () => void {
        const unhook = ref.hook(effect);
        const unhookHandle = !unhook.isNull() ? unhook.ref(false) : null;
        let disposed = false;
        return () => {
            if (disposed) return;
            disposed = true;
            if (!unhookHandle) return;
            try {
                const target = unhookHandle.target;
                if (target && !target.isNull()) {
                    target.method<void>("Invoke", 0).invoke();
                }
            } catch {
                // ignore
            } finally {
                unhookHandle.free();
            }
        };
    }

    override set value(value: T) {
        this.method<void>("set_Value", 1).invoke(value as never);
    }

    override get value(): T {
        return super.value;
    }
}
