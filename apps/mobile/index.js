import "react-native-url-polyfill/auto";
import { registerGlobals } from "@livekit/react-native";
import { AppRegistry } from "react-native";
import { name as appName } from "./app.json";
import { Root } from "./src/Root";

// WebRTC globals for livekit-client, before anything else touches the network.
registerGlobals();

AppRegistry.registerComponent(appName, () => Root);
