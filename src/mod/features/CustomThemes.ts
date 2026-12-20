import { AssemblyHelper } from "../../engine/AssemblyHelper";
import { System } from "../../engine/System";
import { ContentSystem } from "../../sonolus/wrappers/content/ContentSystem";
import { ContentTheme } from "../../sonolus/wrappers/core/content/ContentTheme";
import { Srl } from "../../sonolus/wrappers/core/Srl";
import { Dep } from "../../sonolus/wrappers/reactivity/Dep";
import { Ref } from "../../sonolus/wrappers/reactivity/Ref";
import { Logger } from "../../utils/Logger";
import { CustomThemeData, ThemeLoader } from "../data/ThemeLoader";

export class CustomThemes {
    private static _userStateClass: Il2Cpp.Class | null = null;
    private static _userThemesRef: Ref<Il2Cpp.Object> | null = null;

    private static get userStateClass(): Il2Cpp.Class {
        return (this._userStateClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.AppData.UserState"));
    }

    static init(): void {
        // @ts-ignore
        // void SetData(Sonolus.Content.ContentSystem.ContentCache data);
        ContentSystem.class.method<void>("SetData", 1).implementation = this.setDataHook;

        const userState = this.userStateClass;
        // @ts-ignore
        // static void Initialize();
        userState.method<void>("Initialize", 0).implementation = this.userStateInitializeHook;
        // @ts-ignore
        // static void SetData(Sonolus.AppData.UserState.Data data);
        userState.method<void>("SetData", 1).implementation = this.userStateSetDataHook;

        // If UserState was already initialized before hooks attached, sync local custom theme IDs now
        const existingThemes = userState.method<Il2Cpp.Object>("get_Themes", 0).invoke();
        if (!existingThemes.isNull()) {
            this.syncUserThemes();
        }

        Logger.info("[CustomThemes::init] Initialized");
    }

    static refreshThemes(): void {
        Logger.debug(`[CustomThemes::refreshThemes] refreshing`);
        // Dep<ContentTheme[]>
        const oldThemesRaw = ContentSystem.class.method<Il2Cpp.Object>("get_Themes", 0).invoke();
        if (!oldThemesRaw.isNull()) {
            const oldThemesDep = Object.setPrototypeOf(oldThemesRaw, Dep.prototype) as Dep<Il2Cpp.Array>;
            const oldThemes = oldThemesDep.value as Il2Cpp.Array<Il2Cpp.Object>;

            if (oldThemes && !oldThemes.isNull()) {
                const newThemes = CustomThemes.buildMergedThemes(oldThemes);
                const newThemesDep = Dep.opImplicit(newThemes.object, oldThemes.object.class);
                ContentSystem.class.method<void>("set_Themes", 1).invoke(newThemesDep);
            }
        }

        CustomThemes.syncUserThemes();
    }

    private static setDataHook(this: Il2Cpp.Object, data: Il2Cpp.Object): void {
        Logger.hook("SetData called");
        // Sonolus.Core.Content.ContentInfo
        const info = data.method<Il2Cpp.Object>("get_Info", 0).invoke();
        if (info.isNull()) return this.method<void>("SetData", 1).invoke(data);

        const oldThemes = info.method<Il2Cpp.Array<Il2Cpp.Object>>("get_Themes", 0).invoke();
        const newThemes = CustomThemes.buildMergedThemes(oldThemes);

        info.method<void>("set_Themes", 1).invoke(newThemes);
        this.method<void>("SetData", 1).invoke(data);
    }

    private static userStateInitializeHook(this: Il2Cpp.Class): void {
        this.method<void>("Initialize", 0).invoke();
        CustomThemes.syncUserThemes();
    }

    private static userStateSetDataHook(this: Il2Cpp.Class, data: Il2Cpp.Object): void {
        this.method<void>("SetData", 1).invoke(data);
        CustomThemes.syncUserThemes();
    }

    /**
     * Exposes locally loaded custom theme IDs (`sr_custom_*`) in `UserState.Themes`
     * so `SelectThemeRoute` lists them without modifying VIP status or unlocking
     * any official themes the account does not genuinely own.
     */
    private static syncUserThemes(): void {
        try {
            const userState = CustomThemes.userStateClass;
            const ownedThemeIds: string[] = [];
            const seen = new Set<string>();

            const infoDepRaw = userState.method<Il2Cpp.Object>("get_Info", 0).invoke();
            if (!infoDepRaw.isNull()) {
                const infoDep = Object.setPrototypeOf(infoDepRaw, Dep.prototype) as Dep<Il2Cpp.Object>;
                const info = infoDep.value;
                if (info && !info.isNull()) {
                    const rawThemes = info.method<Il2Cpp.Array<Il2Cpp.String>>("get_Themes", 0).invoke();
                    if (rawThemes && !rawThemes.isNull()) {
                        // Match Sonolus's UserState ordering (reversed from ServiceUserInfo.Themes)
                        for (let i = rawThemes.length - 1; i >= 0; i--) {
                            const entry = rawThemes.get(i);
                            const id = entry && !entry.isNull() ? entry.content : null;
                            if (id && !id.startsWith(ThemeLoader.CUSTOM_THEME_NAME_PREFIX) && !seen.has(id)) {
                                seen.add(id);
                                ownedThemeIds.push(id);
                            }
                        }
                    }
                }
            }

            for (const theme of ThemeLoader.loadedThemes.values()) {
                if (theme.Id.startsWith(ThemeLoader.CUSTOM_THEME_NAME_PREFIX) && !seen.has(theme.Id)) {
                    seen.add(theme.Id);
                    ownedThemeIds.push(theme.Id);
                }
            }

            const merged = Il2Cpp.array<Il2Cpp.String>(System.String, ownedThemeIds.length);
            for (let i = 0; i < ownedThemeIds.length; i++) {
                merged.set(i, Il2Cpp.string(ownedThemeIds[i]));
            }

            const stringArrayClass = merged.object.class;
            try {
                if (!CustomThemes._userThemesRef) {
                    const refClass = Ref.class.inflate(stringArrayClass);
                    const refObj = refClass.alloc();
                    refObj.method<void>(".ctor", 1).invoke(merged.object);
                    refObj.ref(false);
                    CustomThemes._userThemesRef = Object.setPrototypeOf(refObj, Ref.prototype) as Ref<Il2Cpp.Object>;
                } else {
                    CustomThemes._userThemesRef.value = merged.object;
                }
                userState.method<void>("set_Themes", 1).invoke(CustomThemes._userThemesRef);
            } catch {
                const dep = Dep.opImplicit(merged.object, stringArrayClass);
                userState.method<void>("set_Themes", 1).invoke(dep);
            }
        } catch (error) {
            Logger.error(`[CustomThemes::syncUserThemes] Failed to sync custom theme IDs: ${error}`);
        }
    }

    private static buildMergedThemes(oldThemes: Il2Cpp.Array<Il2Cpp.Object>): Il2Cpp.Array<ContentTheme> {
        const keptThemes: ContentTheme[] = [];

        // Drop all old custom themes from cache
        for (let i = 0; i < oldThemes.length; i++) {
            const theme = Object.setPrototypeOf(oldThemes.get(i), ContentTheme.prototype) as ContentTheme;
            if (!theme.name.startsWith(ThemeLoader.CUSTOM_THEME_NAME_PREFIX)) {
                keptThemes.push(theme);
            }
        }

        const customThemes = ThemeLoader.loadedThemes;
        const newThemes = Il2Cpp.array<ContentTheme>(ContentTheme.class, keptThemes.length + customThemes.size);
        keptThemes.forEach((theme, index) => newThemes.set(index, theme));

        let i = 0;
        customThemes.forEach(theme => {
            newThemes.set(keptThemes.length + i, CustomThemes.buildCustomTheme(theme));
            i++;
        });

        return newThemes;
    }

    private static buildCustomTheme(themeData: CustomThemeData): ContentTheme {
        const c = themeData.Colors;
        const emptySrl = Srl.create("", "");

        return ContentTheme.create(
            themeData.Id,
            themeData.Title,
            0, // SingleStartAt
            0, // SingleGemPrice
            0, // BundleStartAt
            0, // BundleEndAt
            0, // BundleVipDayCount
            0, // BundleGemPrice
            c.MainSurface,
            c.MainBackground,
            c.MainBackgroundAltFirst,
            c.MainBackgroundAltSecond,
            c.MainSuccess,
            c.MainWarning,
            c.TextNormal,
            c.TextDisabled,
            c.ButtonNormal,
            c.ButtonHighlighted,
            c.ButtonPressed,
            c.ButtonDisabled,
            emptySrl,
            emptySrl,
            emptySrl,
            emptySrl,
            emptySrl,
            emptySrl
        );
    }
}
