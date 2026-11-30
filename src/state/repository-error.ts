import { toast } from "sonner";
import { t } from "@/i18n";
import { errorCode, errorMessage } from "@/lib/native-error";

export const OPEN_SETTINGS_EVENT = "rebaseraven-open-settings";

export function reportError(error: unknown) {
  const message = errorMessage(error);
  const code = errorCode(error);
  if (code === "gitMissing" || code === "p4Missing") {
    toast.error(t(code === "p4Missing" ? "desktop.dependencies.p4Missing" : "desktop.dependencies.gitMissing"), {
      id: code === "p4Missing" ? "p4-missing" : "git-missing",
      action: {
        label: t("operations.settings"),
        onClick: () => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT)),
      },
    });
    return;
  }
  toast.error(message);
}
