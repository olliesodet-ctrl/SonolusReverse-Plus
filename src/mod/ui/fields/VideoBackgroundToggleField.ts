import { ToggleField } from "../../../sonolus/wrappers/ui/common/fields/ToggleField";
import { Config } from "../../data/Config";
import { I18n } from "../../i18n/I18n";

/** Global on/off switch for the Video Background feature */
export function videoBgToggleField(): ToggleField {
    const valueRef = Config.getRef("videoBackground");

    // prettier-ignore
    return ToggleField.new()
        .title(I18n.tRef("ui.video_bg.toggle.title"))
        .description(I18n.tRef("ui.video_bg.toggle.description"))
        .value(valueRef)
        .validate();
}
