import { LearnerCoreApi } from "@ai-tutor/core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useMemo } from "react";
import { Linking, Platform, Share } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { App } from "./App";
import { SplashGate } from "./brand";
import { authFromConfig } from "./auth";
import { config } from "./config";
import { NativeLiveKitTransport } from "./livekit";
import { IapStore } from "./iap";
import { firebasePush } from "./push";
import type { Services } from "./state";

/** The real app: Supabase sign-in, the API from the build settings, LiveKit on native WebRTC. */
export function Root() {
  const auth = useMemo(() => authFromConfig(), []);
  const services = useMemo<Services>(
    () => ({
      api: new LearnerCoreApi({ token: () => auth.token(), base: config.apiUrl, device: Platform.OS }),
      live: () => new NativeLiveKitTransport(),
      openUrl: (url) => Linking.openURL(url),
      share: async (title, text) => {
        await Share.share({ title, message: text });
      },
      openSettings: () => Linking.openSettings(),
      store: { get: (k) => AsyncStorage.getItem(k), set: (k, v) => AsyncStorage.setItem(k, v) },
      purchases: new IapStore(),
      push: firebasePush(),
    }),
    [auth],
  );
  return (
    <SafeAreaProvider>
      <SplashGate>
        <App auth={auth} services={services} />
      </SplashGate>
    </SafeAreaProvider>
  );
}
