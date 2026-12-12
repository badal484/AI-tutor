import { gate, type AuthClient, type AuthUser, type Me } from "@ai-tutor/core";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import {
  DefaultTheme,
  NavigationContainer,
  type InitialState,
  type LinkingOptions,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { View } from "react-native";
import { AuthContext, useAuth } from "./auth-context";
import { i18n } from "./i18n";
import type { RootParams, TabParams } from "./navigation";
import { Account } from "./screens/Account";
import { History } from "./screens/History";
import { Home } from "./screens/Home";
import { Live } from "./screens/Live";
import { Memory } from "./screens/Memory";
import { Plans } from "./screens/Plans";
import { Onboarding } from "./screens/Onboarding";
import { Practice } from "./screens/Practice";
import { Progress } from "./screens/Progress";
import { Report } from "./screens/Report";
import { SignIn } from "./screens/SignIn";
import { Welcome } from "./screens/Welcome";
import {
  ErrorNote,
  Loading,
  MeContext,
  registerPush,
  unregisterPush,
  ServicesContext,
  useApi,
  useServices,
  type Services,
} from "./state";
import { colors, Icon, Screen, type IconName } from "./ui";

const Stack = createNativeStackNavigator<RootParams>();
const theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, primary: colors.primary, background: colors.bg, card: colors.card },
};
const Tab = createBottomTabNavigator<TabParams>();

/** Deep links: aitutor://report/<id> opens a report; the sign-in callback is handled by the auth client. */
export const linking: LinkingOptions<RootParams> = {
  prefixes: ["aitutor://"],
  config: {
    screens: { Report: "report/:id", Memory: "memory", Tabs: { screens: { Practice: "practice" } } },
  },
};

/**
 * The learner app. `auth` and `services` are injected so tests run without Supabase, LiveKit or a phone.
 * `initialState` opens the app on a given screen, for the screen gallery; it turns deep links off.
 */
export function App({
  auth,
  services,
  initialState,
}: {
  auth: AuthClient;
  services: Services;
  initialState?: InitialState;
}) {
  return (
    <I18nextProvider i18n={i18n}>
      <AuthContext.Provider value={auth}>
        <ServicesContext.Provider value={services}>
          <SignedIn>
            <NavigationContainer {...(initialState ? { initialState } : { linking })} theme={theme}>
              <MeGate />
            </NavigationContainer>
          </SignedIn>
        </ServicesContext.Provider>
      </AuthContext.Provider>
    </I18nextProvider>
  );
}

function SignedIn({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void auth.user().then((u) => live && setUser(u));
    const off = auth.onChange((u) => live && setUser(u));
    return () => {
      live = false;
      off();
    };
  }, [auth]);
  if (user === undefined) return <Loading />;
  if (!user) return <SignIn />;
  // Keyed on the user, so signing in as someone else starts from a clean slate.
  return (
    <View key={user.id} style={{ flex: 1 }}>
      {children}
    </View>
  );
}

/** Loads the learner and shows the age check and consents, then onboarding, before anything else. */
function MeGate() {
  const { t } = useTranslation();
  const api = useApi();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const refresh = useCallback(async () => setMe(await api.me()), [api]);
  useEffect(() => {
    refresh().catch((e: Error) => setError(e));
  }, [refresh]);
  // With a daily reminder set and notifications allowed, keep the server's copy of this phone's token
  // current. Asking for permission happens only when the learner picks a reminder in Account.
  const { push } = useServices();
  const wantsReminder = me ? typeof me.reminder_hour === "number" : undefined;
  useEffect(() => {
    if (!push || wantsReminder === undefined) return;
    // No reminder: make sure this phone isn't still linked here, or to someone who used it before.
    if (!wantsReminder) {
      void unregisterPush(api, push);
      return;
    }
    let stop: (() => void) | undefined;
    let cancelled = false;
    void push.allowed().then((ok) => {
      if (!ok || cancelled) return;
      void registerPush(api, push).catch(() => undefined);
      stop = push.onToken((token) => void api.registerPushToken(token, push.platform).catch(() => undefined));
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api, push, wantsReminder]);
  if (error && !me)
    return (
      <Screen>
        <ErrorNote error={error} retry={() => void refresh().catch(setError)} />
      </Screen>
    );
  if (!me) return <Loading />;
  const step = gate(me);
  return (
    <MeContext.Provider value={{ me, refresh }}>
      <Stack.Navigator
        screenOptions={{
          contentStyle: { backgroundColor: colors.bg },
          headerShadowVisible: false,
          headerStyle: { backgroundColor: colors.bg },
          headerTintColor: colors.primary,
          headerTitleStyle: { fontWeight: "700", color: colors.text },
          headerBackButtonDisplayMode: "minimal",
        }}
      >
        {step === "welcome" ? (
          <Stack.Screen name="Welcome" component={Welcome} options={{ title: t("welcome.title") }} />
        ) : step === "onboarding" ? (
          <Stack.Screen name="Onboarding" component={Onboarding} options={{ title: t("onboarding.title") }} />
        ) : (
          <>
            <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
            <Stack.Screen
              name="Live"
              component={Live}
              options={{ title: t("app.name"), gestureEnabled: false, headerShown: false }}
            />
            <Stack.Screen name="Report" component={Report} options={{ title: t("report.title") }} />
            <Stack.Screen name="Memory" component={Memory} options={{ title: t("memory.title") }} />
            <Stack.Screen name="Plans" component={Plans} options={{ title: t("billing.title") }} />
          </>
        )}
      </Stack.Navigator>
    </MeContext.Provider>
  );
}

const TAB_ICON: Record<keyof TabParams, IconName> = {
  Home: "home",
  Practice: "mic",
  History: "clock",
  Progress: "trend",
  Account: "user",
};

function Tabs() {
  const { t } = useTranslation();
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.text,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontSize: 11, fontWeight: "700" },
        // No fixed height: the navigator adds the device's bottom inset itself, so the bar fits phones
        // with and without a home indicator.
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          paddingTop: 6,
        },
        tabBarIcon: ({ color, focused }) => (
          <Icon
            name={TAB_ICON[route.name]}
            size={24}
            color={focused ? colors.primary : color}
            strokeWidth={focused ? 2.2 : 1.8}
          />
        ),
      })}
    >
      <Tab.Screen name="Home" component={Home} options={{ title: t("nav.home") }} />
      <Tab.Screen name="Practice" component={Practice} options={{ title: t("nav.practice") }} />
      <Tab.Screen name="History" component={History} options={{ title: t("nav.history") }} />
      <Tab.Screen name="Progress" component={Progress} options={{ title: t("nav.progress") }} />
      <Tab.Screen name="Account" component={Account} options={{ title: t("nav.account") }} />
    </Tab.Navigator>
  );
}
