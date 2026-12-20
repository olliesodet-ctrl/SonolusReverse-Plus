import { AssemblyHelper } from "../../../engine/AssemblyHelper";
import { FilePicker } from "../../../engine/native/FilePicker";
import { Path } from "../../../engine/native/Path";
import { System } from "../../../engine/System";
import { UEObject } from "../../../engine/wrappers/Object";
import { Texture2D } from "../../../engine/wrappers/Texture";
import { Assets } from "../../../sonolus/wrappers/Assets";
import { Dep } from "../../../sonolus/wrappers/reactivity/Dep";
import { Ref } from "../../../sonolus/wrappers/reactivity/Ref";
import { Route } from "../../../sonolus/wrappers/routing/Route";
import { ThemeColors } from "../../../sonolus/wrappers/theme/ThemeColors";
import { Bg } from "../../../sonolus/wrappers/ui/common/Bg";
import { Btn } from "../../../sonolus/wrappers/ui/common/Btn";
import { BtnType } from "../../../sonolus/wrappers/ui/common/BtnType";
import { Cols } from "../../../sonolus/wrappers/ui/common/Cols";
import { Container } from "../../../sonolus/wrappers/ui/common/Container";
import { BtnField } from "../../../sonolus/wrappers/ui/common/fields/BtnField";
import { Img } from "../../../sonolus/wrappers/ui/common/Img";
import { ImgLblBtn } from "../../../sonolus/wrappers/ui/common/ImgLblBtn";
import { LargeBtn } from "../../../sonolus/wrappers/ui/common/LargeBtn";
import { Lbl } from "../../../sonolus/wrappers/ui/common/Lbl";
import { Mask } from "../../../sonolus/wrappers/ui/common/Mask";
import { Rows } from "../../../sonolus/wrappers/ui/common/Rows";
import { TagCols } from "../../../sonolus/wrappers/ui/common/TagCols";
import { TxtH } from "../../../sonolus/wrappers/ui/common/TxtH";
import { TxtV } from "../../../sonolus/wrappers/ui/common/TxtV";
import { PopupExtensions } from "../../../sonolus/wrappers/ui/popup/PopupExtensions";
import { Widget } from "../../../sonolus/wrappers/ui/Widget";
import { Alignment, FontStyle, TextAnchor, WidgetUtils } from "../../../sonolus/wrappers/ui/WidgetUtils";
import { Logger } from "../../../utils/Logger";
import { formatServerDisplay, VideoBackgroundData, type VideoBgFitMode, type VideoLibraryItem } from "../../data/VideoBackgroundData";
import { I18n } from "../../i18n/I18n";
import { createOkBtn } from "../../utils/BtnHelpers";
import { createFitSelectField, createOffsetSliderField } from "../fields/VideoBackgroundField";

interface CustomRouteBuildContext {
    route: Il2Cpp.Object;
    trackTexture: (tex: Texture2D) => void;
    addCleanup: (fn: () => void) => void;
    setOnReactivated: (fn: () => void) => void;
}

interface CustomRouteSpec {
    icon: Texture2D;
    title: Dep<Il2Cpp.String>;
    titleRef: Il2Cpp.GCHandle | null;
    buildWidgets: (ctx: CustomRouteBuildContext) => Widget[];
    textureRefs: Il2Cpp.GCHandle[];
    cleanups: Array<() => void>;
    onReactivated: (() => void) | null;
    unmountBound: boolean;
    reactivatedBound: boolean;
}

function truncateText(value: string, maxLength: number): string {
    const chars = Array.from(value);
    if (chars.length <= maxLength) return value;
    return chars.slice(0, Math.max(1, maxLength - 1)).join("") + "…";
}

function formatOffset(offset: number): string {
    const sign = offset > 0 ? "+" : "";
    return `${sign}${offset.toFixed(1)}s`;
}

function formatFitLabel(fit: VideoBgFitMode): string {
    return fit === "cover" ? I18n.t("ui.video_bg.item.fit_options.cover") : I18n.t("ui.video_bg.item.fit_options.contain");
}

function formatServerLabel(server: string): string {
    const cleaned = server ? formatServerDisplay(server) : "";
    return cleaned.length > 0 ? cleaned : I18n.t("ui.video_bg.library.server_local");
}

let cachedCanvasSystemClass: Il2Cpp.Class | null = null;

function getCanvasHeight(): number {
    try {
        const CanvasSystem = (cachedCanvasSystemClass ??= AssemblyHelper.AssemblyCSharp.class("Sonolus.Canvas.CanvasSystem"));
        const sizeDep = CanvasSystem.method<Il2Cpp.Object>("get_Size", 0).invoke();
        if (!sizeDep.isNull()) {
            const vec2 = sizeDep.method<Il2Cpp.ValueType>("get_Value", 0).invoke();
            const y = vec2.field<number>("y").value;
            if (Number.isFinite(y) && y > 200) return y;
        }
    } catch {
        // Fallback to standard Sonolus canvas height
    }
    return 800;
}

function refreshRouteLayout(route: Il2Cpp.Object): void {
    try {
        const layout = route.method<Il2Cpp.Object>("get_Layout", 0).invoke();
        if (!layout.isNull()) {
            layout.method<void>("Refresh", 0).invoke();
        }
    } catch (error) {
        Logger.debug(`[VideoBackgroundLibraryRoute] Layout.Refresh failed: ${error}`);
    }
}

/**
 * Native full-screen Sonolus screens for "Video Background":
 *   1. Home screen: two centered LargeBtn buttons ("Playlists" & "Levels")
 *   2. Category list screen: official Sonolus ItemCard-styled list with cover, #id, server, title, subtitle & tag pills
 *   3. Quick item editor screen: opens when tapping a card to edit video, Display Mode, Offset, or Delete
 */
export class VideoBackgroundLibraryRoute {
    private static readonly tag = "VideoBackgroundLibraryRoute";

    private static _initialized = false;
    private static _diagnosticLogsRouteClass: Il2Cpp.Class;
    private static _customRoutes = new Map<string, CustomRouteSpec>();
    private static _activeSetupRoute: Il2Cpp.Object | null = null;
    private static _inWidgetsHook = false;

    static init(): void {
        if (this._initialized) return;
        this._initialized = true;

        try {
            const RouteClass = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routing.Route");
            const DiagClass = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routes.DiagnosticLogsRoute");
            this._diagnosticLogsRouteClass = DiagClass;

            // @ts-ignore
            DiagClass.method<Texture2D>("get_MenuIcon", 0).implementation = function (this: Il2Cpp.Object): Texture2D {
                const spec = VideoBackgroundLibraryRoute._customRoutes.get(this.handle.toString());
                if (spec) return spec.icon;
                return this.method<Texture2D>("get_MenuIcon", 0).invoke();
            };

            // @ts-ignore
            DiagClass.method<Il2Cpp.Object>("get_MenuTitle", 0).implementation = function (this: Il2Cpp.Object): Il2Cpp.Object {
                const spec = VideoBackgroundLibraryRoute._customRoutes.get(this.handle.toString());
                if (spec) return spec.title;
                return this.method<Il2Cpp.Object>("get_MenuTitle", 0).invoke();
            };

            // Track which custom DiagnosticLogsRoute instance is currently executing Setup()
            // without marshalling UniTask<RouteContent> structs across JS/ARM64 ABI.
            const setupMethod = DiagClass.method<Il2Cpp.ValueType>("Setup", 0);
            Interceptor.attach(setupMethod.virtualAddress, {
                onEnter(args) {
                    const candidate = new Il2Cpp.Object(args[0]);
                    if (VideoBackgroundLibraryRoute._customRoutes.has(candidate.handle.toString())) {
                        VideoBackgroundLibraryRoute._activeSetupRoute = candidate;
                    }
                },
                onLeave() {
                    VideoBackgroundLibraryRoute._activeSetupRoute = null;
                }
            });

            // @ts-ignore
            RouteClass.method<Il2Cpp.Object>("Widgets", 1).implementation = function (widgets: Il2Cpp.Array<Widget>): Il2Cpp.Object {
                if (VideoBackgroundLibraryRoute._inWidgetsHook) {
                    return RouteClass.method<Il2Cpp.Object>("Widgets", 1).invoke(widgets);
                }

                const activeRoute = VideoBackgroundLibraryRoute._activeSetupRoute;
                if (activeRoute) {
                    const routeKey = activeRoute.handle.toString();
                    const spec = VideoBackgroundLibraryRoute._customRoutes.get(routeKey);
                    if (spec) {
                        VideoBackgroundLibraryRoute._inWidgetsHook = true;
                        try {
                            VideoBackgroundLibraryRoute.disposeSpecResources(spec);
                            spec.onReactivated = null;
                            VideoBackgroundLibraryRoute.bindUnmountCleanup(activeRoute, routeKey, spec);

                            const customWidgets = spec.buildWidgets({
                                route: activeRoute,
                                trackTexture: tex => {
                                    if (!tex.isNull()) {
                                        spec.textureRefs.push(tex.ref(false));
                                    }
                                },
                                addCleanup: fn => spec.cleanups.push(fn),
                                setOnReactivated: fn => {
                                    spec.onReactivated = fn;
                                    VideoBackgroundLibraryRoute.bindReactivatedHandler(activeRoute, spec);
                                }
                            });
                            const arr = Il2Cpp.array<Widget>(Widget.class, customWidgets.length);
                            customWidgets.forEach((w, i) => arr.set(i, w));
                            return RouteClass.method<Il2Cpp.Object>("Widgets", 1).invoke(arr);
                        } catch (error) {
                            Logger.error(`[${VideoBackgroundLibraryRoute.tag}] Failed to build custom route widgets: ${error}`);
                        } finally {
                            VideoBackgroundLibraryRoute._inWidgetsHook = false;
                        }
                    }
                }

                return RouteClass.method<Il2Cpp.Object>("Widgets", 1).invoke(widgets);
            };

            Logger.debug(`[${this.tag}::init] Custom route host ready`);
        } catch (error) {
            Logger.error(`[${this.tag}::init] Failed to initialize custom route host: ${error}`);
        }
    }

    private static bindReactivatedHandler(route: Il2Cpp.Object, spec: CustomRouteSpec): void {
        if (spec.reactivatedBound) return;
        spec.reactivatedBound = true;
        try {
            const onReactivated = Il2Cpp.delegate(System.Action, () => {
                spec.onReactivated?.();
            });
            route.method<void>("OnReactivated", 1).overload("System.Action").invoke(onReactivated);
        } catch {
            // Route reactivated hook is best-effort
        }
    }

    private static bindUnmountCleanup(route: Il2Cpp.Object, routeKey: string, spec: CustomRouteSpec): void {
        if (spec.unmountBound) return;
        spec.unmountBound = true;
        try {
            const onUnmount = Il2Cpp.delegate(System.Action, () => {
                spec.onReactivated = null;
                VideoBackgroundLibraryRoute.disposeSpecFinal(spec);
                VideoBackgroundLibraryRoute._customRoutes.delete(routeKey);
            });
            route.method<void>("OnUnmount", 1).overload("System.Action").invoke(onUnmount);
        } catch {
            // Route unmount hook is best-effort
        }
    }

    private static disposeSpecResources(spec: CustomRouteSpec): void {
        while (spec.cleanups.length > 0) {
            const fn = spec.cleanups.pop();
            try {
                fn?.();
            } catch {
                // ignore
            }
        }
        while (spec.textureRefs.length > 0) {
            const gcHandle = spec.textureRefs.pop();
            if (!gcHandle) continue;
            try {
                const target = gcHandle.target;
                if (target && !target.isNull()) {
                    UEObject.destroy(target);
                }
            } catch {
                // ignore
            } finally {
                try {
                    gcHandle.free();
                } catch {
                    // ignore
                }
            }
        }
    }

    private static disposeSpecFinal(spec: CustomRouteSpec): void {
        this.disposeSpecResources(spec);
        if (spec.titleRef) {
            try {
                spec.titleRef.free();
            } catch {
                // ignore
            }
            spec.titleRef = null;
        }
    }

    private static pushCustomRoute(router: Il2Cpp.Object, icon: Texture2D, title: Dep<Il2Cpp.String>, buildWidgets: CustomRouteSpec["buildWidgets"]): void {
        if (!this._initialized) this.init();
        if (!router || router.isNull()) return;

        const titleRef = !title.isNull() ? title.ref(false) : null;
        let transferred = false;

        const factory = Il2Cpp.delegate(System.Func1.inflate(Route.class), () => {
            const route = this._diagnosticLogsRouteClass.new();
            const key = route.handle.toString();
            if (this._customRoutes.size >= 32) {
                const oldestKey = this._customRoutes.keys().next().value;
                if (oldestKey !== undefined) {
                    const oldestSpec = this._customRoutes.get(oldestKey);
                    if (oldestSpec) {
                        oldestSpec.onReactivated = null;
                        this.disposeSpecFinal(oldestSpec);
                    }
                    this._customRoutes.delete(oldestKey);
                }
            }
            const spec: CustomRouteSpec = {
                icon,
                title,
                titleRef,
                buildWidgets,
                textureRefs: [],
                cleanups: [],
                onReactivated: null,
                unmountBound: false,
                reactivatedBound: false
            };
            transferred = true;
            this._customRoutes.set(key, spec);
            this.bindUnmountCleanup(route, key, spec);
            return route;
        });

        try {
            router.method<Il2Cpp.Object>("Push", 1).invoke(factory);
        } finally {
            if (!transferred && titleRef) {
                try {
                    titleRef.free();
                } catch {
                    // ignore
                }
            }
        }
    }

    /** Screen 1: Library Home with two centered LargeBtn controls ("Playlists" & "Levels") */
    static pushHome(router: Il2Cpp.Object): void {
        Logger.debug(`[${this.tag}] Opening Video Background home screen`);
        this.pushCustomRoute(router, Assets.getAsset("Watch"), I18n.tRef("ui.video_bg.library.title"), ({ addCleanup }) => {
            const playlistsCountScoped = Ref.createIntScoped(VideoBackgroundData.getCategoryCount("playlist"));
            const levelsCountScoped = Ref.createIntScoped(VideoBackgroundData.getCategoryCount("level"));
            const playlistsCountRef = playlistsCountScoped.ref;
            const levelsCountRef = levelsCountScoped.ref;
            let disposed = false;

            const unsubscribe = VideoBackgroundData.subscribe(change => {
                if (disposed || change !== "inventory") return;
                playlistsCountRef.value = VideoBackgroundData.getCategoryCount("playlist");
                levelsCountRef.value = VideoBackgroundData.getCategoryCount("level");
            });
            addCleanup(() => {
                disposed = true;
                unsubscribe();
                playlistsCountScoped.dispose();
                levelsCountScoped.dispose();
            });

            const playlistsBtn = WidgetUtils.height(
                WidgetUtils.width(
                    LargeBtn.new()
                        .icon(Assets.getAsset("Playlist"))
                        .title(I18n.tRef("ui.video_bg.library.playlists"))
                        .count(playlistsCountRef)
                        .onClick(() => VideoBackgroundLibraryRoute.pushCategory(router, "playlist"))
                        .validate(),
                    240
                ),
                220
            );

            const levelsBtn = WidgetUtils.height(
                WidgetUtils.width(
                    LargeBtn.new()
                        .icon(Assets.getAsset("Level"))
                        .title(I18n.tRef("ui.video_bg.library.levels"))
                        .count(levelsCountRef)
                        .onClick(() => VideoBackgroundLibraryRoute.pushCategory(router, "level"))
                        .validate(),
                    240
                ),
                220
            );

            // Explicit height required because Sonolus Cols does not implement GetPreferredHeight
            const buttonCols = WidgetUtils.height(
                WidgetUtils.fullWidth(Cols.new().main(Alignment.Center).cross(Alignment.Center).gap(60).children([playlistsBtn, levelsBtn])),
                220
            );

            const centerHeight = Math.max(300, getCanvasHeight() - 220);
            const centerRows = WidgetUtils.height(
                WidgetUtils.fullWidth(Rows.new().main(Alignment.Center).cross(Alignment.Center).children([buttonCols])),
                centerHeight
            );

            return [centerRows];
        });
    }

    /** Screen 2: Official Sonolus server-list style cards for assigned Playlists or Levels */
    static pushCategory(router: Il2Cpp.Object, kind: "playlist" | "level"): void {
        const iconName = kind === "playlist" ? "Playlist" : "Level";
        const titleKey = kind === "playlist" ? "ui.video_bg.library.playlists_title" : "ui.video_bg.library.levels_title";
        Logger.debug(`[${this.tag}] Opening category list: ${kind}`);

        this.pushCustomRoute(router, Assets.getAsset(iconName), I18n.tRef(titleKey), ({ route, trackTexture, addCleanup, setOnReactivated }) => {
            let needsRefresh = false;
            const unsubscribe = VideoBackgroundData.subscribe(() => {
                needsRefresh = true;
            });
            addCleanup(unsubscribe);

            setOnReactivated(() => {
                if (needsRefresh) {
                    needsRefresh = false;
                    refreshRouteLayout(route);
                }
            });

            const items = VideoBackgroundData.getLibraryItems(kind);
            if (items.length === 0) {
                const emptyText = WidgetUtils.preferredHeight(
                    WidgetUtils.fullWidth(
                        TxtV.new()
                            .text(I18n.tRef(kind === "playlist" ? "ui.video_bg.library.empty_playlists" : "ui.video_bg.library.empty_levels"))
                            .color(ThemeColors.textSoften)
                            .fontSize(26)
                            .alignment(TextAnchor.MiddleCenter)
                    )
                );
                const emptyContainer = WidgetUtils.height(
                    WidgetUtils.fullWidth(Rows.new().main(Alignment.Center).cross(Alignment.Center).children([emptyText])),
                    Math.max(300, getCanvasHeight() - 240)
                );
                return [emptyContainer];
            }

            const cards: Widget[] = items.map(item => VideoBackgroundLibraryRoute.buildSonolusItemCard(router, item, trackTexture));

            const listRows = WidgetUtils.preferredHeight(WidgetUtils.fullWidth(Rows.new().gap(20).children(cards)));
            WidgetUtils.margin(listRows, 0, 20, 0, 20);
            return [listRows];
        });
    }

    /** Builds a clean native Sonolus ItemCard matching PlaylistItemCard / LevelItemCard scale and layout */
    private static buildSonolusItemCard(router: Il2Cpp.Object, item: VideoLibraryItem, trackTexture: (tex: Texture2D) => void): Widget {
        const thumbWidget = this.buildThumbnailWidget(item, 220, trackTexture, true);

        const idLabel = WidgetUtils.fullHeight(
            WidgetUtils.fullWidth(
                Lbl.new()
                    .title(Dep.opImplicit(`#${truncateText(item.key, 36)}`))
                    .color(ThemeColors.textSoften)
                    .fontSize(24)
                    .alignment(TextAnchor.MiddleLeft)
                    .maskable(true)
            )
        );

        const serverLabel = WidgetUtils.fullHeight(
            WidgetUtils.preferredWidth(
                TxtH.new()
                    .text(Dep.opImplicit(truncateText(formatServerLabel(item.server), 38)))
                    .color(ThemeColors.textSoften)
                    .fontSize(24)
                    .alignment(TextAnchor.MiddleRight)
                    .maskable(true)
            )
        );

        const topBar = WidgetUtils.height(
            WidgetUtils.fullWidth(Cols.new().main(Alignment.Start).cross(Alignment.Center).gap(16).children([idLabel, serverLabel])),
            32
        );

        const titleLbl = WidgetUtils.height(
            WidgetUtils.fullWidth(
                Lbl.new()
                    .title(Dep.opImplicit(truncateText(item.title, 34)))
                    .color(ThemeColors.textNormal)
                    .fontSize(46)
                    .fontStyle(FontStyle.Bold)
                    .alignment(TextAnchor.MiddleCenter)
                    .maskable(true)
            ),
            58
        );

        const subtitleText = item.subtitle || item.fileName;
        const subtitleLbl = WidgetUtils.height(
            WidgetUtils.fullWidth(
                Lbl.new()
                    .title(Dep.opImplicit(truncateText(subtitleText, 42)))
                    .color(ThemeColors.textNormal)
                    .fontSize(30)
                    .alignment(TextAnchor.MiddleCenter)
                    .maskable(true)
            ),
            38
        );

        const centerRows = WidgetUtils.fullHeight(
            WidgetUtils.fullWidth(Rows.new().main(Alignment.Center).cross(Alignment.Center).gap(6).children([titleLbl, subtitleLbl]))
        );

        const tagLabels: string[] = [formatFitLabel(item.fit), formatOffset(item.offset)];
        if (item.kind === "playlist" && item.levelCount > 0) {
            tagLabels.push(I18n.t("ui.video_bg.library.level_count", item.levelCount));
        } else if (item.subtitle) {
            tagLabels.push(truncateText(item.fileName, 22));
        }

        const tagWidgets = tagLabels.map(label => this.buildTagPill(label));
        const tagCols = WidgetUtils.fullHeight(WidgetUtils.fullWidth(TagCols.new().main(Alignment.Center).children(tagWidgets)));
        const tagsMask = WidgetUtils.height(WidgetUtils.fullWidth(Mask.new().children([tagCols])), 42);

        const rightRows = WidgetUtils.fullHeight(
            WidgetUtils.fullWidth(Rows.new().main(Alignment.Start).cross(Alignment.Center).gap(6).children([topBar, centerRows, tagsMask]))
        );

        const cardInner = WidgetUtils.fullHeight(
            WidgetUtils.fullWidth(Cols.new().main(Alignment.Start).cross(Alignment.Center).gap(24).children([thumbWidget, rightRows]))
        );
        WidgetUtils.margin(cardInner, 20, 20, 20, 20);

        return WidgetUtils.height(
            WidgetUtils.fullWidth(
                Btn.new()
                    .type(BtnType.Normal)
                    .maskable(true)
                    .onClick(() => VideoBackgroundLibraryRoute.pushItemEditor(router, item.kind, item.key))
                    .children([cardInner])
            ),
            260
        );
    }

    private static buildTagPill(label: string): Widget {
        const bg = WidgetUtils.fullHeight(WidgetUtils.fullWidth(Bg.new().color(ThemeColors.buttonDisabled).maskable(true)));
        const txt = WidgetUtils.fullHeight(
            WidgetUtils.preferredWidth(
                TxtH.new().text(Dep.opImplicit(label)).color(ThemeColors.textNormal).fontSize(24).alignment(TextAnchor.MiddleCenter).maskable(true)
            )
        );
        WidgetUtils.margin(txt, 16, 0, 16, 0);
        return WidgetUtils.fullHeight(WidgetUtils.preferredWidth(Container.new().children([bg, txt])));
    }

    /** Screen 3: Quick editor opened when tapping an item card in the Library list */
    static pushItemEditor(router: Il2Cpp.Object, kind: "playlist" | "level", key: string): void {
        const snapshot = VideoBackgroundData.getLibraryItem(kind, key);
        const titleStr = snapshot?.title ?? key;
        Logger.debug(`[${this.tag}] Opening quick editor for ${kind} "${key}"`);

        this.pushCustomRoute(router, Assets.getAsset("Edit"), Dep.opImplicit(truncateText(titleStr, 36)), ({ route, trackTexture, addCleanup }) => {
            const current = VideoBackgroundData.getLibraryItem(kind, key);
            const currentPath = current?.filePath ?? VideoBackgroundData.getAssignedVideoPath(kind, key);

            const valueScoped = Ref.createScoped(currentPath ? Path.getFileNameFromPath(currentPath) : I18n.t("ui.video_bg.item.none"));
            const hasVideoScoped = Ref.createScoped(currentPath !== null);
            const fitScoped = Ref.createScoped(VideoBackgroundData.getVideoFit(kind, key));
            const offsetScoped = Ref.createScoped(VideoBackgroundData.getVideoOffset(kind, key));
            const valueRef = valueScoped.ref;
            const hasVideoRef = hasVideoScoped.ref;
            const fitRef = fitScoped.ref;
            const offsetRef = offsetScoped.ref;
            let deleting = false;
            let disposed = false;
            let isSyncing = false;

            const unhookFit = Ref.hookScoped(fitRef, () => {
                if (disposed || isSyncing || !hasVideoRef.value) return;
                const raw = fitRef.value.content ?? "contain";
                VideoBackgroundData.setVideoFit(kind, key, raw === "cover" ? "cover" : "contain");
            });

            const unhookOffset = Ref.hookScoped(offsetRef, () => {
                if (disposed || isSyncing || !hasVideoRef.value) return;
                VideoBackgroundData.setVideoOffset(kind, key, offsetRef.value);
            });

            addCleanup(() => {
                disposed = true;
                unhookFit();
                unhookOffset();
                valueScoped.dispose();
                hasVideoScoped.dispose();
                fitScoped.dispose();
                offsetScoped.dispose();
            });

            const headerThumb = current
                ? this.buildThumbnailWidget(current, 160, trackTexture, false)
                : WidgetUtils.height(
                      WidgetUtils.width(
                          Img.new()
                              .texture(Dep.opImplicit(Assets.getAsset(kind === "playlist" ? "Playlist" : "Level")))
                              .color(ThemeColors.textSoften),
                          160
                      ),
                      160
                  );

            const headerMetaChildren: Widget[] = [
                WidgetUtils.preferredHeight(
                    WidgetUtils.fullWidth(
                        TxtV.new()
                            .text(Dep.opImplicit(current?.title ?? key))
                            .color(ThemeColors.textNormal)
                            .fontSize(28)
                            .fontStyle(FontStyle.Bold)
                            .alignment(TextAnchor.MiddleLeft)
                    )
                )
            ];

            if (current?.subtitle) {
                headerMetaChildren.push(
                    WidgetUtils.preferredHeight(
                        WidgetUtils.fullWidth(
                            TxtV.new().text(Dep.opImplicit(current.subtitle)).color(ThemeColors.textNormal).fontSize(22).alignment(TextAnchor.MiddleLeft)
                        )
                    )
                );
            }

            headerMetaChildren.push(
                WidgetUtils.preferredHeight(
                    WidgetUtils.fullWidth(
                        TxtV.new()
                            .text(Dep.opImplicit(I18n.t("ui.video_bg.library.item_id", key)))
                            .color(ThemeColors.textSoften)
                            .fontSize(20)
                            .alignment(TextAnchor.MiddleLeft)
                    )
                ),
                WidgetUtils.preferredHeight(
                    WidgetUtils.fullWidth(
                        TxtV.new()
                            .text(Dep.opImplicit(I18n.t("ui.video_bg.library.item_server", formatServerLabel(current?.server ?? ""))))
                            .color(ThemeColors.textSoften)
                            .fontSize(20)
                            .alignment(TextAnchor.MiddleLeft)
                    )
                )
            );

            const headerMeta = WidgetUtils.fullHeight(
                WidgetUtils.fullWidth(Rows.new().main(Alignment.Center).cross(Alignment.Start).gap(6).children(headerMetaChildren))
            );

            // Explicit height required because Sonolus Cols does not implement GetPreferredHeight
            const headerRow = WidgetUtils.height(
                WidgetUtils.fullWidth(Cols.new().main(Alignment.Start).cross(Alignment.Center).gap(24).children([headerThumb, headerMeta])),
                176
            );

            const importBtn = ImgLblBtn.new()
                .title(I18n.tRef("ui.video_bg.item.import_button"))
                .icon(Dep.opImplicit(Assets.getAsset("Import")))
                .onClick(() => {
                    if (disposed) return;
                    FilePicker.pickFile(
                        (pickedPath: Il2Cpp.String) => {
                            if (disposed) return;
                            if (!pickedPath.isNull() && pickedPath.content) {
                                const saved = VideoBackgroundData.setAssignedVideo(kind, key, pickedPath.content);
                                if (disposed) return;
                                if (saved) {
                                    isSyncing = true;
                                    try {
                                        valueRef.value = Il2Cpp.string(Path.getFileNameFromPath(saved));
                                        hasVideoRef.value = true;
                                        const nextFit = VideoBackgroundData.getVideoFit(kind, key);
                                        if (fitRef.value.content !== nextFit) {
                                            fitRef.value = Il2Cpp.string(nextFit);
                                        }
                                        const nextOffset = VideoBackgroundData.getVideoOffset(kind, key);
                                        if (Math.abs(offsetRef.value - nextOffset) > 0.001) {
                                            offsetRef.value = nextOffset;
                                        }
                                    } finally {
                                        isSyncing = false;
                                    }
                                    PopupExtensions.showHelp(router, I18n.t("ui.video_bg.item.popup_success"));
                                } else {
                                    PopupExtensions.showError(router, I18n.t("ui.video_bg.item.popup_error"), [createOkBtn()]);
                                }
                            }
                        },
                        ["video"]
                    );
                })
                .validate();

            const descKey = kind === "playlist" ? "ui.video_bg.item.description_playlist" : "ui.video_bg.item.description";

            const videoField = BtnField.new()
                .title(I18n.tRef("ui.video_bg.item.title"))
                .description(Dep.opImplicit(I18n.t(descKey, key)))
                .value(valueRef)
                .btns([importBtn])
                .validate();

            const fitField = createFitSelectField(fitRef, hasVideoRef);
            const offsetField = createOffsetSliderField(offsetRef, hasVideoRef);

            const deleteBtn = ImgLblBtn.new()
                .title(I18n.tRef("ui.video_bg.library.delete_button"))
                .icon(Dep.opImplicit(Assets.getAsset("Delete")))
                .type(BtnType.Warning)
                .enabled(hasVideoRef)
                .onClick(() => {
                    if (disposed || deleting || !hasVideoRef.value) return;
                    deleting = true;
                    hasVideoRef.value = false;
                    valueRef.value = Il2Cpp.string(I18n.t("ui.video_bg.item.none"));
                    VideoBackgroundData.removeAssignedVideo(kind, key);
                    PopupExtensions.showHelp(router, I18n.t("ui.video_bg.item.popup_reset"));
                    try {
                        const routeId = route.method<Il2Cpp.ValueType>("get_Id", 0).invoke();
                        router.method<Il2Cpp.Object>("Remove", 1).invoke(routeId);
                    } catch (error) {
                        deleting = false;
                        Logger.debug(`[${VideoBackgroundLibraryRoute.tag}] Auto-back after delete failed: ${error}`);
                    }
                })
                .validate();

            const deleteRow = WidgetUtils.height(WidgetUtils.fullWidth(Cols.new().main(Alignment.End).cross(Alignment.Center).children([deleteBtn])), 80);

            const rows = WidgetUtils.preferredHeight(
                WidgetUtils.fullWidth(Rows.new().gap(24).children([headerRow, videoField, fitField, offsetField, deleteRow]))
            );
            WidgetUtils.margin(rows, 0, 20, 0, 20);
            return [rows];
        });
    }

    private static buildThumbnailWidget(item: VideoLibraryItem, size: number, trackTexture: (tex: Texture2D) => void, maskable: boolean): Widget {
        let tex: Texture2D | null = null;
        if (item.thumbnailPath) {
            tex = Texture2D.loadFromFile(item.thumbnailPath);
            if (tex) {
                trackTexture(tex);
            }
        }

        const img = Img.new().maskable(maskable);
        if (tex) {
            img.texture(Dep.opImplicit(tex));
        } else {
            img.texture(Dep.opImplicit(Assets.getAsset(item.kind === "playlist" ? "Playlist" : "Level"))).color(ThemeColors.textSoften);
        }
        return WidgetUtils.height(WidgetUtils.width(img, size), size);
    }
}
