import { getApps } from "@react-native-firebase/app";
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  hasPermission,
  onTokenRefresh,
  requestPermission,
} from "@react-native-firebase/messaging";
import { PermissionsAndroid, Platform } from "react-native";
import type { PushService } from "./state";

const granted = (s: number) => s === AuthorizationStatus.AUTHORIZED || s === AuthorizationStatus.PROVISIONAL;
/** Android 13 and later ask before an app may show notifications; older versions allow them by default. */
const androidAsks = () => Platform.OS === "android" && Number(Platform.Version) >= 33;

/**
 * Firebase Cloud Messaging, or undefined when the build has no Firebase project
 * (no google-services.json or GoogleService-Info.plist), so the app still runs without it.
 */
export function firebasePush(): PushService | undefined {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return undefined;
  try {
    if (getApps().length === 0) return undefined;
  } catch {
    return undefined;
  }
  const m = getMessaging();
  const platform = Platform.OS;
  return {
    platform,
    allowed: async () =>
      androidAsks()
        ? PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        : granted(await hasPermission(m)),
    ask: async () =>
      androidAsks()
        ? (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) ===
          PermissionsAndroid.RESULTS.GRANTED
        : granted(await requestPermission(m)),
    token: async () => {
      try {
        return (await getToken(m)) || null;
      } catch {
        return null;
      }
    },
    onToken: (listener) => onTokenRefresh(m, listener),
  };
}
