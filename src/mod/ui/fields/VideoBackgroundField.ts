import { FilePicker } from "../../../engine/native/FilePicker";
import { Path } from "../../../engine/native/Path";
import { System } from "../../../engine/System";
import { SectionsHook } from "../../../sonolus/routes/SectionsHook";
import { Assets } from "../../../sonolus/wrappers/Assets";
import { Dep } from "../../../sonolus/wrappers/reactivity/Dep";
import { Ref } from "../../../sonolus/wrappers/reactivity/Ref";
import { RouteSection } from "../../../sonolus/wrappers/routing/RouteSection";
import { BtnField } from "../../../sonolus/wrappers/ui/common/fields/BtnField";
import { SelectField } from "../../../sonolus/wrappers/ui/common/fields/SelectField";
import { SliderField } from "../../../sonolus/wrappers/ui/common/fields/SliderField";
import { ImgBtn } from "../../../sonolus/wrappers/ui/common/ImgBtn";
import { ImgLblBtn } from "../../../sonolus/wrappers/ui/common/ImgLblBtn";
import { Rows } from "../../../sonolus/wrappers/ui/common/Rows";
import { CustomSection } from "../../../sonolus/wrappers/ui/common/sections/CustomSection";
import { SectionBase } from "../../../sonolus/wrappers/ui/common/sections/SectionBase";
import { PopupExtensions } from "../../../sonolus/wrappers/ui/popup/PopupExtensions";
import { WidgetUtils } from "../../../sonolus/wrappers/ui/WidgetUtils";
import { type EffectiveVideoControlState, VideoBackgroundData, type VideoBgItemKind, type VideoItemMetadata } from "../../data/VideoBackgroundData";
import { I18n } from "../../i18n/I18n";
import { createOkBtn, createUndoBtn } from "../../utils/BtnHelpers";
import { VideoBackgroundLibraryRoute } from "../routes/VideoBackgroundLibraryRoute";

let librarySummaryRef: Ref<Il2Cpp.String> | null = null;
let summarySubscribed = false;
const routeSectionCleanups = new Map<string, () => void>();

/** Shared "Display Mode" selector used by both details routes and the video background quick editor */
export function createFitSelectField(fitRef: Ref<Il2Cpp.String>, enabled: Dep<boolean>): SelectField<Il2Cpp.String> {
    return SelectField.new<Il2Cpp.String>(System.String)
        .title(I18n.tRef("ui.video_bg.item.fit_title"))
        .description(I18n.tRef("ui.video_bg.item.fit_description"))
        .value(fitRef)
        .defaultValue(Il2Cpp.string("contain"))
        .options(
            new Map([
                [Il2Cpp.string("contain"), I18n.tRef("ui.video_bg.item.fit_options.contain")],
                [Il2Cpp.string("cover"), I18n.tRef("ui.video_bg.item.fit_options.cover")]
            ])
        )
        .enabled(enabled)
        .validate();
}

/** Shared "Start Offset" slider used by both details routes and the video background quick editor */
export function createOffsetSliderField(offsetRef: Ref<number>, enabled: Dep<boolean>): SliderField {
    return SliderField.new()
        .title(I18n.tRef("ui.video_bg.item.offset_title"))
        .description(I18n.tRef("ui.video_bg.item.offset_description"))
        .value(offsetRef)
        .defaultValue(Dep.opImplicit(0))
        .min(VideoBackgroundData.MIN_OFFSET)
        .max(VideoBackgroundData.MAX_OFFSET)
        .step(0.1)
        .second()
        .enabled(enabled)
        .validate();
}

function formatLibrarySummary(): string {
    return I18n.t("ui.video_bg.library.summary", VideoBackgroundData.getCategoryCount("playlist"), VideoBackgroundData.getCategoryCount("level"));
}

function getLibrarySummaryRef(): Ref<Il2Cpp.String> {
    if (!librarySummaryRef) {
        librarySummaryRef = Ref.create(formatLibrarySummary());
    } else {
        librarySummaryRef.value = Il2Cpp.string(formatLibrarySummary());
    }
    if (!summarySubscribed) {
        summarySubscribed = true;
        const refreshSummary = (): void => {
            if (librarySummaryRef) {
                librarySummaryRef.value = Il2Cpp.string(formatLibrarySummary());
            }
        };
        VideoBackgroundData.subscribe(change => {
            if (change === "inventory") refreshSummary();
        });
        I18n.tRef("ui.video_bg.library.title").hook(refreshSummary);
    }
    return librarySummaryRef;
}

/** Single Settings entry that opens the dedicated "Video Background" screen */
export function videoBgLibraryField(): BtnField {
    const refreshBtn = ImgLblBtn.new()
        .title(I18n.tRef("ui.video_bg.library.refresh_button"))
        .icon(Dep.opImplicit(Assets.getAsset("Refresh")))
        .onClick(() => {
            const count = VideoBackgroundData.refresh();
            PopupExtensions.showHelp(SectionsHook.router, I18n.t("ui.video_bg.library.popup_refreshed", count));
        })
        .validate();

    const openBtn = WidgetUtils.margin(
        ImgLblBtn.new()
            .title(I18n.tRef("ui.video_bg.library.open_button"))
            .icon(Dep.opImplicit(Assets.getAsset("Open")))
            .onClick(() => {
                VideoBackgroundLibraryRoute.pushHome(SectionsHook.router);
            })
            .validate(),
        20,
        0,
        0,
        0
    ) as ImgLblBtn;

    return BtnField.new()
        .title(I18n.tRef("ui.video_bg.library.title"))
        .description(I18n.tRef("ui.video_bg.library.description", Path.customBackgroundsPath))
        .value(getLibrarySummaryRef())
        .btns([refreshBtn, openBtn])
        .validate();
}

function displayControlVideo(state: EffectiveVideoControlState): string {
    if (!state.path) return I18n.t("ui.video_bg.item.none");
    const fileName = Path.getFileNameFromPath(state.path);
    return state.source === "playlist" ? I18n.t("ui.video_bg.item.from_playlist", fileName) : fileName;
}

/**
 * Builds an inline "Video Background" management section for Level, Playlist, or Background details routes,
 * with live 2-way synchronization between a Playlist and its child Levels.
 */
export function buildItemVideoBgSection(
    kind: VideoBgItemKind,
    itemName: string,
    getLatestMetadata: () => VideoItemMetadata,
    router: Il2Cpp.Object,
    route?: Il2Cpp.Object
): RouteSection {
    let activeState = VideoBackgroundData.resolveItemControlState(kind, itemName);
    let isSyncing = false;
    let disposed = false;

    const valueScoped = Ref.createScoped(displayControlVideo(activeState));
    const hasVideoScoped = Ref.createScoped(activeState.path !== null);
    const fitScoped = Ref.createScoped(activeState.fit);
    const offsetScoped = Ref.createScoped(activeState.offset);
    const valueRef = valueScoped.ref;
    const hasVideoRef = hasVideoScoped.ref;
    const fitRef = fitScoped.ref;
    const offsetRef = offsetScoped.ref;

    const syncFromStore = (): void => {
        if (disposed) return;
        const next = VideoBackgroundData.resolveItemControlState(kind, itemName);
        activeState = next;
        isSyncing = true;
        try {
            const nextLabel = displayControlVideo(next);
            if (valueRef.value.content !== nextLabel) {
                valueRef.value = Il2Cpp.string(nextLabel);
            }
            const nextHas = next.path !== null;
            if (hasVideoRef.value !== nextHas) {
                hasVideoRef.value = nextHas;
            }
            if (fitRef.value.content !== next.fit) {
                fitRef.value = Il2Cpp.string(next.fit);
            }
            if (Math.abs(offsetRef.value - next.offset) > 0.001) {
                offsetRef.value = next.offset;
            }
        } finally {
            isSyncing = false;
        }
    };

    const unhookFit = Ref.hookScoped(fitRef, () => {
        if (disposed || isSyncing || !activeState.path) return;
        const raw = fitRef.value.content ?? "contain";
        VideoBackgroundData.setVideoFit(activeState.ownerKind, activeState.ownerKey, raw === "cover" ? "cover" : "contain");
    });

    const unhookOffset = Ref.hookScoped(offsetRef, () => {
        if (disposed || isSyncing || !activeState.path) return;
        VideoBackgroundData.setVideoOffset(activeState.ownerKind, activeState.ownerKey, offsetRef.value);
    });

    const unsubscribe = VideoBackgroundData.subscribe(syncFromStore);
    const cleanup = (): void => {
        if (disposed) return;
        disposed = true;
        unsubscribe();
        unhookFit();
        unhookOffset();
        valueScoped.dispose();
        hasVideoScoped.dispose();
        fitScoped.dispose();
        offsetScoped.dispose();
    };

    const routeKey = route && !route.isNull() ? route.handle.toString() : null;
    if (routeKey) {
        const prevCleanup = routeSectionCleanups.get(routeKey);
        if (prevCleanup) {
            prevCleanup();
        } else {
            if (routeSectionCleanups.size >= 64) {
                const oldestKey = routeSectionCleanups.keys().next().value;
                if (oldestKey !== undefined) {
                    routeSectionCleanups.get(oldestKey)?.();
                    routeSectionCleanups.delete(oldestKey);
                }
            }
            try {
                const onUnmount = Il2Cpp.delegate(System.Action, () => {
                    routeSectionCleanups.get(routeKey)?.();
                    routeSectionCleanups.delete(routeKey);
                });
                route!.method<void>("OnUnmount", 1).overload("System.Action").invoke(onUnmount);
            } catch {
                // Best-effort cleanup
            }
        }
        routeSectionCleanups.set(routeKey, cleanup);
    }

    const importBtn = ImgLblBtn.new()
        .title(I18n.tRef("ui.video_bg.item.import_button"))
        .icon(Dep.opImplicit(Assets.getAsset("Import")))
        .onClick(() => {
            if (disposed) return;
            FilePicker.pickFile(
                (pickedPath: Il2Cpp.String) => {
                    if (disposed) return;
                    if (!pickedPath.isNull() && pickedPath.content) {
                        const metadata = getLatestMetadata();
                        const initialDefaults = activeState.source === "playlist" ? { fit: activeState.fit, offset: activeState.offset } : undefined;
                        const saved = VideoBackgroundData.setAssignedVideo(kind, itemName, pickedPath.content, metadata, initialDefaults);
                        if (disposed) return;
                        if (saved) {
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

    const undoBtn = WidgetUtils.margin(
        createUndoBtn()
            .enabled(hasVideoRef)
            .onClick(() => {
                if (disposed || !activeState.path) return;
                if (activeState.source === "playlist") {
                    VideoBackgroundData.removeAssignedVideo("playlist", activeState.ownerKey);
                } else {
                    VideoBackgroundData.removeAssignedVideo(kind, itemName);
                }
                PopupExtensions.showHelp(router, I18n.t("ui.video_bg.item.popup_reset"));
            })
            .validate(),
        20,
        0,
        0,
        0
    ) as ImgBtn;

    const descKey = kind === "playlist" ? "ui.video_bg.item.description_playlist" : "ui.video_bg.item.description";

    const field = BtnField.new()
        .title(I18n.tRef("ui.video_bg.item.title"))
        .description(Dep.opImplicit(I18n.t(descKey, itemName)))
        .value(valueRef)
        .btns([importBtn, undoBtn as ImgLblBtn])
        .validate();

    const fitField = createFitSelectField(fitRef, hasVideoRef);
    const offsetField = createOffsetSliderField(offsetRef, hasVideoRef);

    const title = SectionBase.createTitle(I18n.tRef("ui.video_bg.item.section_title"));
    const rows = Rows.new().gap(20).children([title, field, fitField, offsetField]);
    const section = CustomSection.new().content(rows).validate();
    const icon = Dep.opImplicit(Assets.getAsset("Watch"));

    return RouteSection.new(icon, section);
}
