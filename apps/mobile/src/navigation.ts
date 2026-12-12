import type { Mode, StartedSession } from "@ai-tutor/core";
import type { BottomTabScreenProps } from "@react-navigation/bottom-tabs";
import type { CompositeScreenProps, NavigatorScreenParams } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

export type TabParams = {
  Home: undefined;
  Practice: { mode?: Mode } | undefined;
  History: undefined;
  Progress: undefined;
  Account: undefined;
};

export type RootParams = {
  Welcome: undefined;
  Onboarding: undefined;
  Tabs: NavigatorScreenParams<TabParams> | undefined;
  Live: { started: StartedSession };
  Report: { id: string };
  Memory: undefined;
  Plans: undefined;
};

export type RootProps<K extends keyof RootParams> = NativeStackScreenProps<RootParams, K>;
export type TabProps<K extends keyof TabParams> = CompositeScreenProps<
  BottomTabScreenProps<TabParams, K>,
  NativeStackScreenProps<RootParams>
>;
