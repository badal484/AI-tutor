import { gate, type AuthClient, type AuthUser, type Me } from "@ai-tutor/core";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { NavigationContainer, type LinkingOptions } from "@react-navigation/native";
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
import { Onboarding } from "./screens/Onboarding";
import { Practice } from "./screens/Practice";
import { Progress } from "./screens/Progress";
import { Report } from "./screens/Report";
import { SignIn } from "./screens/SignIn";
import { Welcome } from "./screens/Welcome";
import { ErrorNote, Loading, MeContext, ServicesContext, useApi, type Services } from "./state";
import { colors, Screen } from "./ui";

const Stack = createNativeStackNavigator<RootParams>();
const Tab = createBottomTabNavigator<TabParams>();

/** Deep links: aitutor://report/<id> opens a report; the sign-in callback is handled by the auth client. */
export const linking: LinkingOptions<RootParams> = {
  prefixes: ["aitutor://"],
  config: {
    screens: { Report: "report/:id", Memory: "memory", Tabs: { screens: { Practice: "practice" } } },
  },
};

/** The learner app. `auth` and `services` are injected so tests run without Supabase, LiveKit or a phone. */
export function App({ auth, services }: { auth: AuthClient; services: Services }) {
  return (
    <I18nextProvider i18n={i18n}>
      <AuthContext.Provider value={auth}>
        <ServicesContext.Provider value={services}>
          <SignedIn>
            <NavigationContainer linking={linking}>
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
      <Stack.Navigator screenOptions={{ contentStyle: { backgroundColor: colors.bg } }}>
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
              options={{ title: t("app.name"), gestureEnabled: false, headerBackVisible: false }}
            />
            <Stack.Screen name="Report" component={Report} options={{ title: t("report.title") }} />
            <Stack.Screen name="Memory" component={Memory} options={{ title: t("memory.title") }} />
          </>
        )}
      </Stack.Navigator>
    </MeContext.Provider>
  );
}

function Tabs() {
  const { t } = useTranslation();
  return (
    <Tab.Navigator screenOptions={{ tabBarActiveTintColor: colors.primary, tabBarIcon: () => null }}>
      <Tab.Screen name="Home" component={Home} options={{ title: t("nav.home") }} />
      <Tab.Screen name="Practice" component={Practice} options={{ title: t("nav.practice") }} />
      <Tab.Screen name="History" component={History} options={{ title: t("nav.history") }} />
      <Tab.Screen name="Progress" component={Progress} options={{ title: t("nav.progress") }} />
      <Tab.Screen name="Account" component={Account} options={{ title: t("nav.account") }} />
    </Tab.Navigator>
  );
}
