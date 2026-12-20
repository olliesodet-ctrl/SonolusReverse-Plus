import { Path } from "../../engine/native/Path";
import { Logger } from "../../utils/Logger";

export interface CustomThemeColors {
    MainSurface: string;
    MainBackground: string;
    MainBackgroundAltFirst: string;
    MainBackgroundAltSecond: string;

    MainSuccess: string;
    MainWarning: string;

    TextNormal: string;
    TextDisabled: string;

    ButtonNormal: string;
    ButtonHighlighted: string;
    ButtonPressed: string;
    ButtonDisabled: string;
}

export interface CustomThemeData {
    Id: string;
    Title: string;
    /** HEX color codes */
    Colors: CustomThemeColors;
}

const REQUIRED_COLOR_KEYS: readonly (keyof CustomThemeColors)[] = [
    "MainSurface",
    "MainBackground",
    "MainBackgroundAltFirst",
    "MainBackgroundAltSecond",
    "MainSuccess",
    "MainWarning",
    "TextNormal",
    "TextDisabled",
    "ButtonNormal",
    "ButtonHighlighted",
    "ButtonPressed",
    "ButtonDisabled"
];

export class ThemeLoader {
    // fileName: string
    private static _loadedThemes: Map<string, CustomThemeData> = new Map();

    static readonly CUSTOM_THEME_NAME_PREFIX = "sr_custom_";

    private static parseTheme(raw: unknown): CustomThemeData {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            throw new Error("Theme JSON must be an object");
        }

        const obj = raw as Record<string, unknown>;
        if (typeof obj.Id !== "string" || obj.Id.trim().length === 0) {
            throw new Error("Theme Id must be a non-empty string");
        }
        if (typeof obj.Title !== "string" || obj.Title.trim().length === 0) {
            throw new Error("Theme Title must be a non-empty string");
        }
        if (!obj.Colors || typeof obj.Colors !== "object" || Array.isArray(obj.Colors)) {
            throw new Error("Theme Colors must be an object");
        }

        const rawColors = obj.Colors as Record<string, unknown>;
        const colors = {} as CustomThemeColors;
        for (const key of REQUIRED_COLOR_KEYS) {
            const val = rawColors[key];
            if (typeof val !== "string" || val.trim().length === 0) {
                throw new Error(`Theme Colors.${key} must be a non-empty HEX color string`);
            }
            colors[key] = val.trim();
        }

        return {
            Id: `${this.CUSTOM_THEME_NAME_PREFIX}${obj.Id.trim()}`,
            Title: obj.Title.trim(),
            Colors: colors
        };
    }

    static load(): void {
        const path = Path.customThemesPath;
        Path.createDirectory(path);

        const themeFiles = Path.getFiles(path, "*.json");

        for (const filePath of themeFiles) {
            try {
                Logger.debug(`[Themes::load] Loading custom theme ${filePath.split("/").at(-1)}`);

                const theme = this.parseTheme(JSON.parse(File.readAllText(filePath)));
                const fileName = Path.getFileNameFromPath(filePath);
                this._loadedThemes.set(fileName, theme);
            } catch (error) {
                Logger.warn(`[Themes::load] Failed to parse custom theme ${filePath}: ${error}`);
                Path.delete(filePath);
            }
        }

        Logger.info(`[Themes::load] Loaded ${this._loadedThemes.size} custom themes`);
    }

    static get loadedThemes(): Map<string, CustomThemeData> {
        return this._loadedThemes;
    }

    /**
     *
     * @returns 0 if everything good, else 1
     */
    static importTheme(filePath: string): number {
        try {
            const theme = this.parseTheme(JSON.parse(File.readAllText(filePath)));
            const fileName = Path.getFileNameFromPath(filePath);

            for (const [key, val] of this.loadedThemes) {
                if (val.Id === theme.Id) this.loadedThemes.delete(key);
            }

            this.loadedThemes.set(fileName, theme);
            return 0;
        } catch (error) {
            Logger.warn(`[Themes::importTheme] Failed to import theme ${filePath}: ${error}`);
            Path.delete(filePath);
            return 1;
        }
    }
}
