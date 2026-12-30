import { toast } from "sonner";
import { t } from "@/i18n";
import { errorCode } from "@/lib/native-error";
import { p4Api } from "@/lib/p4";
import type { P4Account, P4Auth } from "@/types/p4";

export function canRemember({port, user}: P4Account) {
  const match = /^ssl(?:4|6|46|64)?:[^\s/@\\]+:(\d+)$/.exec(port);
  return !!match && Number(match[1]) > 0 && Number(match[1]) <= 65535 && /^\S+$/.test(user);
}

export async function rememberPassword({port, user, password, charset}: P4Auth) {
  try {
    if (!await p4Api.rememberLogin({port, user, password, charset})) {
      toast.warning(t("p4.credentials.saveFailed"));
    }
  } catch (error) {
    if (errorCode(error) === "p4LoginRequired") {
      throw Object.assign(new Error(t("p4.perforceRejectedThatPassword")), { cause: error });
    }
    throw error;
  }
}

// Connection forms accept an empty password to use an existing ticket.
// Retry only an explicit login request, never a transport or trust failure.
export async function withConnectionLogin<T>(
  auth: P4Auth,
  remember: boolean,
  request: (auth: P4Auth) => Promise<T>,
): Promise<T> {
  if (!canRemember(auth)) return request(auth);
  if (auth.password) {
    if (!remember) return request(auth);
    await rememberPassword(auth);
    return request({ ...auth, password: "" });
  }
  try {
    return await request(auth);
  } catch (error) {
    if (errorCode(error) !== "p4LoginRequired" || !await p4Api.trySavedLogin(auth)) throw error;
    return request(auth);
  }
}
